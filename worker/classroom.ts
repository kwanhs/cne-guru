import type { CourseDatabase } from "./database.ts";

export interface ClassroomConfig {
  RTK_API_TOKEN?: string;
  RTK_ACCOUNT_ID?: string;
  RTK_APP_ID?: string;
}

export async function enterClassroom(
  db: CourseDatabase,
  config: ClassroomConfig,
  owner: string,
  course: string,
  subject: string,
  presenter: boolean,
) {
  const reply = (value: unknown, status = 200) =>
    Response.json(value, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  if (!config.RTK_API_TOKEN || !config.RTK_ACCOUNT_ID || !config.RTK_APP_ID)
    return reply(
      { error: "The browser classroom is awaiting Cloudflare configuration." },
      503,
    );
  const base = `https://api.cloudflare.com/client/v4/accounts/${config.RTK_ACCOUNT_ID}/realtime/kit/${config.RTK_APP_ID}/meetings`;
  async function post(path: string, body: unknown) {
    const res = await fetch(base + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.RTK_API_TOKEN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error("RealtimeKit request failed");
    const json = await res.json();
    return json.data ?? json.result;
  }
  const read = () =>
    db
      .prepare("SELECT meeting FROM classrooms WHERE owner=? AND course=?")
      .bind(owner, course)
      .first<{ meeting: string }>();
  try {
    let room = await read();
    if (!room?.meeting && presenter) {
      // Reserve creation before calling Cloudflare. A later request can reclaim an expired lease.
      const lease = crypto.randomUUID();
      const claim = await db
        .prepare(
          `INSERT INTO classrooms(owner,course,lease,started) VALUES(?,?,?,?)
        ON CONFLICT(owner,course) DO UPDATE SET lease=excluded.lease,started=excluded.started
        WHERE classrooms.meeting IS NULL AND classrooms.started < ?`,
        )
        .bind(owner, course, lease, Date.now(), Date.now() - 30000)
        .run();
      if (claim.meta.changes) {
        const meeting = await post("", { title: "CNE classroom" });
        if (typeof meeting.id !== "string") throw Error("Missing meeting ID");
        await db
          .prepare(
            "UPDATE classrooms SET meeting=? WHERE owner=? AND course=? AND lease=?",
          )
          .bind(meeting.id, owner, course, lease)
          .run();
      }
      room = await read();
    }
    if (!room?.meeting)
      return reply(
        {
          error:
            "The classroom is opening. Try again after the presenter opens it.",
        },
        409,
      );
    const participant = await post(
      "/" + encodeURIComponent(room.meeting) + "/participants",
      {
        name: presenter ? "Presenter" : "Participant",
        custom_participant_id: subject,
        preset_name: presenter ? "webinar_presenter" : "webinar_viewer",
        token: { expires_on: new Date(Date.now() + 5 * 60000).toISOString() },
      },
    );
    if (typeof participant.token !== "string")
      throw Error("Missing participant token");
    return reply({ token: participant.token });
  } catch {
    return reply(
      { error: "Cloudflare could not open the classroom. Please try again." },
      503,
    );
  }
}
