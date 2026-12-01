import type { CourseDatabase } from "./database.ts";

export interface ClassroomConfig {
  SFU_APP_ID?: string;
  SFU_APP_SECRET?: string;
}

interface Signal {
  step?: string;
  sdp?: string;
  audio?: string;
  video?: string;
  session?: string;
  ticket?: string;
}

const reply = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

// Bind follow-up negotiations to the authenticated user, course, role and session.
async function ticket(secret: string, scope: string[]) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(JSON.stringify(scope)),
  );
  return Array.from(new Uint8Array(signature), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export async function enterClassroom(
  db: CourseDatabase,
  config: ClassroomConfig,
  owner: string,
  course: string,
  subject: string,
  presenter: boolean,
  input: Signal,
) {
  const secret = config.SFU_APP_SECRET;
  if (!secret || !config.SFU_APP_ID)
    return reply({ error: "The SFU is awaiting configuration." }, 503);
  const invalid = () => reply({ error: "Invalid classroom negotiation." }, 400);
  if (!input || typeof input !== "object") return invalid();
  const base =
    "https://rtc.live.cloudflare.com/v1/apps/" +
    encodeURIComponent(config.SFU_APP_ID);
  const scope = [
    config.SFU_APP_ID,
    owner,
    course,
    subject,
    presenter ? "presenter" : "viewer",
  ];
  async function call(path: string, method: string, body?: unknown) {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: "Bearer " + secret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("SFU request failed");
    const data = await response.json();
    if (
      data.errorCode ||
      data.tracks?.some((t: { errorCode?: string }) => t.errorCode)
    )
      throw Error("SFU negotiation failed");
    return data;
  }
  const validSdp =
    typeof input.sdp === "string" &&
    input.sdp.length < 60000 &&
    input.sdp.startsWith("v=0");
  try {
    if (input.step === "answer" || input.step === "end") {
      const id = input.session;
      if (
        !id ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        input.ticket !== (await ticket(secret, [...scope, id]))
      )
        return reply({ error: "Invalid session." }, 403);
      if (input.step === "answer" && !presenter && validSdp)
        await call("/sessions/" + id + "/renegotiate", "PUT", {
          sessionDescription: { type: "answer", sdp: input.sdp },
        });
      else if (input.step === "end" && presenter)
        await db
          .prepare(
            "DELETE FROM classrooms WHERE owner=? AND course=? AND meeting=?",
          )
          .bind(owner, course, "sfu:" + id)
          .run();
      else return invalid();
      return reply({ ok: true });
    }
    let tracks;
    if (
      presenter &&
      input.step === "publish" &&
      validSdp &&
      typeof input.audio === "string" &&
      typeof input.video === "string" &&
      /^\d{1,5}$/.test(input.audio) &&
      /^\d{1,5}$/.test(input.video) &&
      input.audio !== input.video
    ) {
      tracks = [
        { location: "local", mid: input.audio, trackName: "audio" },
        { location: "local", mid: input.video, trackName: "video" },
      ];
    } else if (!presenter && input.step === "watch") {
      const row = await db
        .prepare("SELECT meeting FROM classrooms WHERE owner=? AND course=?")
        .bind(owner, course)
        .first<{ meeting: string }>();
      if (!row?.meeting?.startsWith("sfu:"))
        return reply({ error: "Waiting for the presenter to go live." }, 409);
      tracks = ["audio", "video"].map((trackName) => ({
        location: "remote",
        sessionId: row.meeting.slice(4),
        trackName,
      }));
    } else return invalid();

    const { sessionId } = await call("/sessions/new", "POST");
    if (
      typeof sessionId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)
    )
      throw Error("Invalid SFU session");
    const result = await call(
      "/sessions/" + sessionId + "/tracks/new",
      "POST",
      {
        tracks,
        ...(presenter && {
          sessionDescription: { type: "offer", sdp: input.sdp },
        }),
      },
    );
    if (
      result.sessionDescription?.type !== (presenter ? "answer" : "offer") ||
      !result.sessionDescription.sdp
    )
      throw Error("Missing SFU description");
    if (presenter)
      await db
        .prepare(
          `INSERT INTO classrooms(owner,course,meeting,lease,started) VALUES(?,?,?,'sfu',?)
        ON CONFLICT(owner,course) DO UPDATE SET meeting=excluded.meeting,lease=excluded.lease,started=excluded.started`,
        )
        .bind(owner, course, "sfu:" + sessionId, Date.now())
        .run();
    return reply({
      session: sessionId,
      ticket: await ticket(secret, [...scope, sessionId]),
      description: result.sessionDescription,
    });
  } catch {
    return reply(
      { error: "The live connection is unavailable. Please reconnect." },
      503,
    );
  }
}
