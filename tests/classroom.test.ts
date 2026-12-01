import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { binding } from "../scripts/sqlite.ts";
import { enterClassroom } from "../worker/classroom.ts";

test("SFU subscriptions use the course publisher and only their owner can answer", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    readFileSync(
      new URL("../drizzle/0004_classrooms.sql", import.meta.url),
      "utf8",
    ),
  );
  const db = binding(sqlite);
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer secret",
    );
    if (url.endsWith("/sessions/new"))
      return Response.json({ sessionId: "s" + ++count });
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/renegotiate")) {
      assert.equal(init.method, "PUT");
      return Response.json({});
    }
    const publishing = body.tracks[0].location === "local";
    if (!publishing)
      assert.deepEqual(
        body.tracks,
        ["audio", "video"].map((trackName) => ({
          location: "remote",
          sessionId: "s1",
          trackName,
        })),
      );
    return Response.json({
      sessionDescription: { type: publishing ? "answer" : "offer", sdp: "v=0" },
    });
  });
  const enter = (
    subject: string,
    input: Parameters<typeof enterClassroom>[6],
    course = "course",
  ) =>
    enterClassroom(
      db,
      { SFU_APP_SECRET: "secret", SFU_APP_ID: "app" },
      "owner",
      course,
      subject,
      subject === "owner",
      input,
    );
  const publish = { step: "publish", sdp: "v=0", audio: "0", video: "1" };
  assert.equal((await enter("viewer", publish)).status, 400);
  assert.equal((await enter("viewer", { step: "watch" })).status, 409);
  const host = await (await enter("owner", publish)).json();
  assert.equal((await enter("viewer", { step: "watch" }, "other")).status, 409);
  const viewer = await (await enter("viewer", { step: "watch" })).json();
  const answer = { ...viewer, step: "answer", sdp: "v=0" };
  assert.equal((await enter("other", answer)).status, 403);
  assert.equal((await enter("viewer", answer)).status, 200);
  assert.equal((await enter("owner", { ...host, step: "end" })).status, 200);
  assert.equal((await enter("viewer", { step: "watch" })).status, 409);
});
