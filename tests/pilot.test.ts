import { ParticipantCipher } from '../worker/crypto.ts';
import { CourseStore } from '../worker/store.ts';
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { binding } from "../scripts/sqlite.ts";
import { courseApi } from "../worker/api.ts";
import { parseCsv, readReport, reconcile } from "../app/report.ts";
const roster = [{ email: "alex@example.test" }, { email: "sam@example.test" }];
const header =
  "Name (original name),User Email,Join Time,Leave Time,Duration (Minutes)\r\n";

test("Zoom CSV metadata, quoted cells, reconnects, overlap, and a manual roster match", () => {
  const rows = readReport(
    "\uFEFFMeeting report\r\n" +
      header +
      '"Chan, Alex", ALEX@example.test ,1/23/2027 7:00:00 PM,1/23/2027 7:50:00 PM,50\r\nAlex,alex@example.test,1/23/2027 7:45:00 PM,1/23/2027 8:15:00 PM,30\r\nS. Lee,,,,60',
    roster,
  );
  let result = reconcile(rows);
  assert.equal(result.matched[0].minutes, 75);
  assert.equal(result.pending.length, 1);
  assert.equal(rows[0].name, "Chan, Alex");
  rows[2].target = roster[1].email;
  result = reconcile(rows);
  assert.equal(result.pending.length, 0);
  assert.equal(result.matched[1].minutes, 60);
});
test("duration-only reconnects and invalid values require an explicit decision; excluded rows do not apply", () => {
  const rows = readReport(
    header +
      "Alex,alex@example.test,,,45\nAlex,alex@example.test,,,45\nUnknown,,,,bogus",
    roster,
  );
  rows[2].skip = true;
  let result = reconcile(rows);
  assert.ok(result.matched[0].issue);
  assert.equal(result.skipped.length, 1);
  const manual = new Map([["alex@example.test", 47]]);
  result = reconcile(rows, manual);
  assert.equal(result.matched[0].minutes, 47);
  assert.equal(result.matched[0].manual, true);
  const invalid = readReport(
    header + "Alex,alex@example.test,bad,bad,50",
    roster,
  );
  assert.ok(reconcile(invalid).matched[0].issue);
  assert.throws(() => readReport("name,email\nA,b", roster));
  assert.throws(() => parseCsv('name,"unterminated'));
  assert.deepEqual(parseCsv('a,"b\n""c"""'), [["a", 'b\n"c"']]);
});
test("1,000 people and three Zoom entries each reconcile without double counting", () => {
  const people = Array.from({ length: 1000 }, (_, i) => ({
    email: `p${i}@example.test`,
  }));
  const lines = people.flatMap((p) =>
    [0, 1, 2].map(
      () => `A,${p.email},2027-01-23 19:00:00,2027-01-23 19:30:00,30`,
    ),
  );
  const result = reconcile(readReport(header + lines.join("\n"), people));
  assert.equal(result.matched.length, 1000);
  assert.ok(result.matched.every((m) => m.minutes === 30));
});
test("storage persists the full course, isolates owners and rejects stale and cross-origin writes", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(
      new URL("../drizzle/0000_courses.sql", import.meta.url),
      "utf8",
    ),
  );
  const env = new CourseStore(binding(db),new ParticipantCipher(btoa("x".repeat(32))));
  const course = {
    course: "January trial",
    stage: 2,
    date: "2027-01-23T19:00",
    duration: 120,
    instructions: "Pay provider",
    zoom: "",
    people: [
      {
        name: "Alex",
        email: "alex@example.test",
        paid: true,
        minutes: 75,
        evaluated: true,
        issued: false,
        response: { q0: "4" },
      },
    ],
  };
  const path = "https://site.test/api/courses/sample";
  const req = (who: string, data?: unknown, origin = "https://site.test") =>
    new Request(path, {
      method: data ? "PUT" : "GET",
      headers: {
        "oai-authenticated-user-id": who,
        Origin: origin,
        "Content-Type": "application/json",
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  assert.equal((await courseApi(req("", null), env)).status, 401);
  assert.equal(
    (await courseApi(req("nurse", { revision: 0, course }), env)).status,
    200,
  );
  assert.deepEqual(await (await courseApi(req("nurse"), env)).json(), {
    revision: 1,
    course,
  });
  assert.equal((await courseApi(req("other"), env)).status, 404);
  assert.equal(
    (await courseApi(req("nurse", { revision: 0, course }), env)).status,
    409,
  );
  assert.equal(
    (
      await courseApi(
        req("nurse", { revision: 1, course }, "https://other.test"),
        env,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await courseApi(
        req("nurse", { revision: 1, course: { ...course, stage: 4 } }),
        env,
      )
    ).status,
    422,
  );
  const writes = await Promise.all(
    [1, 2].map(() => courseApi(req("nurse", { revision: 1, course }), env)),
  );
  assert.deepEqual(writes.map((x) => x.status).sort(), [200, 409]);
  db.close();
});
