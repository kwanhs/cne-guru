import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { binding } from "../scripts/sqlite.ts";
import type { Course } from "../shared/course.ts";
import type { Organisation } from "../shared/organisation.ts";
import { courseApi } from "../worker/api.ts";
import { ParticipantCipher } from "../worker/crypto.ts";
import { enrolmentLink, registrationDetails } from "../worker/enrolment.ts";
import { organisationSettings } from "../worker/organisations.ts";
import { CourseStore } from "../worker/store.ts";

test("organisation settings supply course details and saved course codes are unique across organisations", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new DatabaseSync(":memory:");
  t.after(() => { sqlite.close(); directory.close(); });
  const sql = (name: string) => readFileSync(new URL("../" + name, import.meta.url), "utf8");
  for (const tag of ["0000_courses", "0001_participant_links"])
    sqlite.exec(sql(`drizzle/${tag}.sql`));
  sqlite.prepare("INSERT INTO courses (owner_id,course_id,title,revision,payload) VALUES (?,?,?,?,?)")
    .run("legacy", "sample", "Legacy course", 1, JSON.stringify({ courseCode: "081-2027-99999" }));
  sqlite.exec(sql("drizzle/0005_unique_course_codes.sql"));
  directory.exec("CREATE TABLE organisations (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  directory.exec("INSERT INTO organisations (id,name) VALUES ('owner','Test provider')");
  directory.exec(sql("db/migrations/organisation-cne-settings.sql"));

  const store = new CourseStore(binding(sqlite), new ParticipantCipher(btoa("x".repeat(32))));
  const origin = "https://test.local";
  const request = (path: string, method: string, body?: object, owner = "owner") =>
    new Request(origin + path, {
      method,
      headers: { Origin: origin, "Content-Type": "application/json", "oai-authenticated-user-id": owner },
      body: body && JSON.stringify(body),
    });
  let org: Organisation = { id: "owner", name: "Test provider", providerCode: null, officer: null, position: null };
  const settings = (fields: object) => organisationSettings(
    request("/api/organisation", "POST", fields), binding(directory), org,
  );
  assert.equal((await settings({ name: org.name, providerCode: "80" })).status, 422);
  org = await (await settings({ name: org.name, providerCode: "080", officer: "Test Officer", position: "Director" })).json();
  assert.equal(org.providerCode, "080");

  const draft: Course = {
    course: "Course", date: "2027-01-01T09:00", duration: 60, instructions: "", stage: 0, people: [],
  };
  const put = (id: string, revision: number, fields: Partial<Course> = {}, owner = org) => courseApi(
    request(`/api/courses/${id}`, "PUT", { revision, course: { ...draft, ...fields } }, owner.id),
    store, { organisation: owner },
  );
  const created = await put("sample", 0, {
    providerName: "Another provider", providerCode: "999", officer: "Another officer",
    streamPlayer: "https://customer-abc.cloudflarestream.com/" + "f".repeat(32) + "/iframe",
  });
  assert.equal(created.status, 200);
  const saved = (await store.read("owner", "sample"))!;
  assert.equal(saved.course.courseCode, "080-2027-00001");
  assert.equal(saved.course.providerName, org.name);
  assert.equal(saved.course.officer, org.officer);
  assert.equal(saved.course.streamPlayer, undefined);

  const { path } = await (await enrolmentLink(request("/link", "POST"), store, "owner", "sample")).json();
  org = await (await settings({ name: "Updated provider", officer: "Current Officer" })).json();
  const publicDetails = await (await registrationDetails(store, path.slice(7), binding(directory))).json();
  assert.equal(publicDetails.provider, org.name);
  assert.equal((await put("sample", 1, { courseCode: "  Custom-01  " })).status, 200);
  const other = { ...org, id: "other" };
  const duplicate = await put("sample", 0, { courseCode: "custom-01" }, other);
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).error, /already in use/);
  assert.equal(await store.read("other", "sample"), null);

  const concurrent = await Promise.all(
    ["sample", crypto.randomUUID()].map((id) => put(id, 0, {}, other)),
  );
  assert.ok(concurrent.every((response) => response.status === 200));
  const codes = await Promise.all(concurrent.map(async (response) => (await response.json()).courseCode));
  assert.deepEqual(codes.sort(), ["080-2027-00001", "080-2027-00002"]);
  assert.equal((await put("sample", 2, { courseCode: codes[0] })).status, 409);
  assert.equal((await store.read("owner", "sample"))!.course.courseCode, "Custom-01");
  assert.equal((await put("sample", 2, { stage: 3, courseCode: "" })).status, 200);
  const issued = (await store.read("owner", "sample"))!.course;
  assert.equal(issued.courseCode, "080-2027-00003");
  assert.equal(issued.providerName, "Updated provider");
  assert.equal(issued.officer, "Current Officer");
  assert.equal((await put("sample", 3, { stage: 3 }, { ...org, name: "Later name" })).status, 200);
  assert.equal((await store.read("owner", "sample"))!.course.providerName, "Updated provider");
  const afterLegacy = await put(crypto.randomUUID(), 0, {}, { ...org, providerCode: "081" });
  assert.equal((await afterLegacy.json()).courseCode, "081-2027-00001");
});
