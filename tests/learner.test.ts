import { ParticipantCipher } from "../worker/crypto.ts";
import { CourseStore } from "../worker/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { binding } from "../scripts/sqlite.ts";
import { courseApi } from "../worker/api.ts";

test("provider issues roster-bound invitations; learners see and change only their own stage-appropriate record", async () => {
  const local = new DatabaseSync(":memory:");
  for (const name of [
    "0000_courses",
    "0001_participant_links",
    "0003_live_questions",
    "0005_unique_course_codes",
  ])
    local.exec(
      readFileSync(
        new URL("../drizzle/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  const questions = new DatabaseSync(":memory:");
  questions.exec(
    readFileSync(
      new URL("../db/classroom-questions.sql", import.meta.url),
      "utf8",
    ),
  );
  const db = new CourseStore(
      binding(local),
      new ParticipantCipher(btoa("x".repeat(32))),
    ),
    base = "https://pilot.test";
  const call = (
    path: string,
    user: string,
    email: string,
    method = "GET",
    body?: unknown,
    origin = base,
  ) =>
    courseApi(
      new Request(base + path, {
        method,
        headers: {
          "oai-authenticated-user-id": user,
          "oai-authenticated-user-email": email,
          Origin: origin,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      db,
      {
        QUESTIONS_DB: binding(questions),
        organisation: user === "owner" ? {
          id: "owner", name: "Test provider", providerCode: "010",
          officer: "Test Officer", position: "Director",
        } : undefined,
        profile: { name: "Alice Nurse", numbers: ["RN-123", "EN-456"] },
      },
    );
  const provider = (path: string, method?: string, body?: unknown) =>
    call(path, "owner", "owner@example.test", method, body);
  const cp = "/api/courses/sample",
    lp = "/api/links/sample";
  const course = {
    course: "Trial",
    stage: 0,
    date: "2027-01-23T19:00",
    duration: 120,
    instructions: "Pay provider",
    zoom: "https://zoom.us/j/123",
    streamPlayer:
      "https://customer-abc.cloudflarestream.com/" + "f".repeat(32) + "/iframe",
    creditHours: 1.5,
    people: [
      {
        name: "Alice",
        email: "alice@example.test",
        paid: false,
        minutes: null,
        evaluated: false,
        issued: false,
      },
    ],
  };
  assert.equal((await provider(lp, "POST", {})).status, 404);
  // Playback remains available for courses configured before the setup field was removed.
  await db.write("owner", "sample", 0, course);
  assert.equal(
    (await provider(cp, "PUT", { revision: 1, course })).status,
    200,
  );
  const url = (
      await (await provider(lp, "POST", { email: "alice@example.test" })).json()
    ).path,
    api = "/api" + url;
  assert.equal(
    (await provider(lp, "POST", { email: "outsider@example.test" })).status,
    422,
  );
  assert.equal(
    (await call(lp, "outsider", "alice@example.test", "POST", {})).status,
    404,
  );
  assert.equal((await call(api, "", "")).status, 401);
  assert.equal((await call(api, "learner", "")).status, 401);
  const alice = (
    action?: string,
    body: Record<string, unknown> = {},
    origin?: string,
  ) =>
    call(
      api,
      "u1",
      "alice@example.test",
      action ? "POST" : "GET",
      action ? { action, ...body } : undefined,
      origin,
    );
  const intake = {
    name: "Alice Nurse",
    category: "Registered nurse",
    email: "victim@example.test",
    paid: true,
    issued: true,
  };
  assert.equal(
    (await alice("register", intake, "https://different.test")).status,
    403,
  );
  const both = await Promise.all([
    alice("register", intake),
    alice("register", intake),
  ]);
  for (const res of both) {
    const v = await res.json();
    assert.equal(v.person.email, "alice@example.test");
    assert.equal(v.person.paid, false);
    assert.equal(v.person.issued, false);
    assert.equal(v.zoom, "");
  }
  const get = async () => await (await provider(cp)).json();
  let state = await get();
  assert.equal(state.course.people.length, 1);
  assert.equal(state.revision, 3);
  const other = await (await call(api, "u2", "other@example.test")).json();
  assert.equal(other.person, undefined);
  assert.doesNotMatch(
    JSON.stringify(other),
    /Alice Nurse|alice@example|123|owner_id|people/,
  );
  const advance = async (stage: number) => {
    const current = await get();
    current.course.stage = stage;
    const res = await provider(cp, "PUT", current);
    assert.equal(res.status, 200);
  };
  const id = crypto.randomUUID();
  const question = { id, question: "How is the assessment scored?" };
  assert.equal((await alice("ask", question)).status, 409);
  await advance(1);
  assert.equal((await (await alice()).json()).zoom, course.zoom);
  assert.equal(
    (await (await call(api, "u2", "other@example.test")).json()).zoom,
    undefined,
  );
  assert.equal(
    (
      await call(api, "u2", "other@example.test", "POST", {
        action: "register",
        ...intake,
      })
    ).status,
    403,
  );
  assert.equal(
    (await (await alice()).json()).streamPlayer,
    course.streamPlayer,
  );
  assert.equal(
    (await (await call(api, "u2", "other@example.test")).json()).streamPlayer,
    undefined,
  );
  assert.equal(
    (
      await call(api, "u2", "other@example.test", "POST", {
        action: "ask",
        ...question,
      })
    ).status,
    403,
  );
  assert.equal(
    (await alice("ask", question, "https://elsewhere.test")).status,
    403,
  );
  assert.equal(
    (await alice("ask", { ...question, question: "  " })).status,
    422,
  );
  assert.equal((await alice("ask", question)).status, 200);
  assert.equal((await alice("ask", question)).status, 200);
  const queue = "/api/questions/sample";
  assert.deepEqual(await (await provider(queue)).json(), [
    { id, question: question.question, answered: false },
  ]);
  assert.deepEqual(
    await (await call(queue, "u1", "alice@example.test")).json(),
    [],
  );
  assert.equal(
    (await call(queue, "u1", "alice@example.test", "POST", { id })).status,
    404,
  );
  assert.equal((await provider(queue, "POST", { id })).status, 200);
  assert.equal((await (await provider(queue)).json())[0].answered, true);
  const writtenId = crypto.randomUUID();
  await alice("ask", { ...question, id: writtenId });
  assert.equal(
    (await provider(queue, "POST", { id: writtenId, reply: "  " })).status,
    422,
  );
  assert.equal(
    (
      await provider(queue, "POST", {
        id: writtenId,
        reply: "A score of four.",
      })
    ).status,
    200,
  );
  const mine = api.replace("/join/", "/my-questions/");
  const answers = await (await call(mine, "u1", "alice@example.test")).json();
  assert.ok(
    answers.some((q: { reply: string }) => q.reply === "A score of four."),
  );
  assert.equal((await call(mine, "u2", "other@example.test")).status, 403);
  const response = {
    q0: "4",
    q1: "5",
    q2: "3",
    q3: "4",
    feedback: "More examples.",
  };
  assert.equal((await alice("evaluate", response)).status, 409);
  await advance(2);
  assert.equal((await alice("ask", question)).status, 409);
  assert.equal((await (await alice()).json()).streamPlayer, undefined);
  assert.equal(
    (
      await call(api, "u2", "other@example.test", "POST", {
        action: "evaluate",
        ...response,
        email: "alice@example.test",
      })
    ).status,
    403,
  );
  assert.equal((await alice("evaluate", { ...response, q1: "7" })).status, 422);
  assert.equal((await alice("evaluate", response)).status, 200);
  assert.equal((await alice("evaluate", { ...response, q0: "1" })).status, 200);
  state = await get();
  assert.deepEqual(state.course.people[0].response, response);
  assert.equal(state.course.people[0].evaluated, true);
  const rosterPerson = {
    name: "Imported Nurse",
    email: "import@example.test",
    paid: true,
    evaluated: false,
    issued: false,
    minutes: null,
  };
  state.course.people.push(rosterPerson);
  await provider(cp, "PUT", state);
  assert.equal((await call(api, "u3", "import@example.test")).status, 403);
  const own = await (
    await provider(lp, "POST", { email: rosterPerson.email })
  ).json();
  assert.notEqual(own.path, url);
  await advance(3);
  const released = await (await alice()).json();
  assert.equal(released.person.issued, true);
  assert.deepEqual(released.person.numbers, ["RN-123", "EN-456"]);
  assert.equal(released.courseCode, "010-2027-00001");
  assert.equal(released.creditHours, 1.5);
  assert.ok(released.issueDate);
  assert.equal((await alice("evaluate", response)).status, 409);
  assert.equal((await call(api, "u4", "alice@example.test")).status, 403);
  assert.equal((await call(cp, "u1", "alice@example.test")).status, 404);
  local.close();
});
