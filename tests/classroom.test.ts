import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { binding } from "../scripts/sqlite.ts";
import { enterClassroom } from "../worker/classroom.ts";

test("concurrent presenters create one classroom and viewers receive a viewer token", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    readFileSync(
      new URL("../drizzle/0004_classrooms.sql", import.meta.url),
      "utf8",
    ),
  );
  const db = binding(sqlite);
  const config = {
    RTK_API_TOKEN: "test",
    RTK_ACCOUNT_ID: "account",
    RTK_APP_ID: "app",
  };
  let meetingCount = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/meetings")) {
      meetingCount++;
      return Response.json({ data: { id: "meeting-one" } });
    }
    assert.ok(url.endsWith("/meeting-one/participants"));
    return Response.json({
      data: { token: JSON.parse(String(init.body)).preset_name },
    });
  });
  const enter = (host: boolean, course = "sample") =>
    enterClassroom(
      db,
      config,
      "owner",
      course,
      host ? "owner" : "learner",
      host,
    );
  assert.equal((await enter(false)).status, 409);
  const opening = await Promise.all([enter(true), enter(true)]);
  assert.ok(opening.some((r) => r.status === 200));
  assert.equal((await (await enter(true)).json()).token, "webinar_presenter");
  assert.equal((await (await enter(false)).json()).token, "webinar_viewer");
  assert.equal((await enter(false, "other")).status, 409);
  assert.equal(meetingCount, 1);
});
