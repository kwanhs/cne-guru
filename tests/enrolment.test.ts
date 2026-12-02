import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { binding } from "../scripts/sqlite.ts";
import { CourseStore } from "../worker/store.ts";
import { ParticipantCipher } from "../worker/crypto.ts";
import {
  enrol,
  enrolmentLink,
  registrationDetails,
  myCourses,
} from "../worker/enrolment.ts";

test("enrolment is idempotent, dashboard supports older rosters and removal ends access", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const tag of ["0000_courses", "0001_participant_links"])
    sqlite.exec(
      readFileSync(
        new URL("../drizzle/" + tag + ".sql", import.meta.url),
        "utf8",
      ),
    );
  const store = new CourseStore(
    binding(sqlite),
    new ParticipantCipher(btoa("x".repeat(32))),
  );
  const user = {
      id: "account_test",
      email: "me@example.test",
      verified: false,
    },
    profile = { name: "Test", numbers: ["RN001"] };
  const write = new Request("https://test.local", {
      method: "POST",
      headers: {
        Origin: "https://test.local",
        "Content-Type": "application/json",
      },
    }),
    read = new Request("https://test.local");
  await store.write("org", "sample", 0, {
    course: "Test course",
    date: "2027-01-01T09:00",
    duration: 60,
    stage: 0,
    instructions: "Private payment details",
    zoom: "https://zoom.us/j/123",
    description: "Clinical teaching",
    people: [],
  });
  const { path } = await (
    await enrolmentLink(write, store, "org", "sample")
  ).json();
  const publicPage = await (
    await registrationDetails(store, path.slice(7))
  ).json();
  assert.deepEqual(publicPage, {
    title: "Test course",
    description: "Clinical teaching",
    date: "2027-01-01T09:00",
    duration: 60,
    provider: null,
    code: null,
    credits: 1,
    open: true,
  });
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await enrol(write, store, user, profile, path.slice(7))).status,
      200,
    );
  const list = async (identity = user) =>
    (await (await myCourses(read, store, identity)).json()).items;
  assert.equal((await list()).length, 1);
  assert.equal((await list({ ...user, id: "other" })).length, 0);
  sqlite.exec(
    "UPDATE courses SET payload=json_remove(payload,'$.enrolmentKeys')",
  );
  assert.equal((await list()).length, 1);
  const saved = (await store.read("org", "sample"))!;
  assert.equal(saved.course.people.length, 1);
  saved.course.people = [];
  saved.course.stage = 1;
  await store.write("org", "sample", saved.revision, saved.course);
  assert.equal((await list()).length, 0);
  assert.equal(
    (await enrol(write, store, user, profile, path.slice(7))).status,
    409,
  );
});
