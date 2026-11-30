import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { binding } from "../scripts/sqlite.ts";
import { ParticipantCipher } from "../worker/crypto.ts";
import { CourseStore } from "../worker/store.ts";
import { Auth } from "../worker/auth.ts";
import { courseApi } from "../worker/api.ts";
import type { Course } from "../shared/course.ts";
function setup() {
  const local = new DatabaseSync(":memory:");
  for (const name of [
    "0000_courses",
    "0001_participant_links",
    "0002_accounts",
  ])
    local.exec(
      readFileSync(
        new URL("../drizzle/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  const db = binding(local),
    cipher = new ParticipantCipher(btoa("k".repeat(32)));
  return {
    local,
    db,
    cipher,
    store: new CourseStore(db, cipher),
    auth: new Auth(db, cipher, btoa("h".repeat(32))),
  };
}
const course: Course = {
  course: "Security course",
  stage: 0,
  date: "2027-01-23T19:00",
  instructions: "Pay provider",
  duration: 120,
  people: [
    {
      name: "Secret Nurse",
      email: "private@example.test",
      learnerId: "secret-identity",
      paid: true,
      evaluated: true,
      issued: false,
      minutes: 100,
      response: { feedback: "Confidential comment" },
    },
  ],
};
test("field encryption hides each participant field, binds ciphertext to its context and upgrades old records", async () => {
  const { local, db, cipher, store } = setup();
  await store.write("owner", "sample", 0, course);
  const read = () =>
    local.prepare("SELECT payload FROM courses").get()!.payload as string;
  const payload = read();
  for (const value of [
    "Secret Nurse",
    "private@example.test",
    "secret-identity",
    "Confidential comment",
  ])
    assert.ok(!payload.includes(value));
  assert.deepEqual((await store.read("owner", "sample"))?.course, course);
  await assert.rejects(() => cipher.decrypt(payload, "other-owner", "sample"));
  const changed = JSON.parse(payload);
  changed.people[0].fields.name.data = "AAAA";
  await assert.rejects(() =>
    cipher.decrypt(JSON.stringify(changed), "owner", "sample"),
  );
  const swapped = JSON.parse(payload);
  swapped.people[0].fields.email = swapped.people[0].fields.name;
  await assert.rejects(() =>
    cipher.decrypt(JSON.stringify(swapped), "owner", "sample"),
  );
  await assert.rejects(() =>
    new ParticipantCipher(btoa("z".repeat(32))).decrypt(
      payload,
      "owner",
      "sample",
    ),
  );
  local.prepare("UPDATE courses SET payload=?").run(JSON.stringify(course));
  assert.equal(await store.migrateAll(), 1);
  assert.ok(!read().includes("Secret Nurse"));
  assert.equal((await store.read("owner", "sample"))?.revision, 1);
  assert.equal(await store.migrateAll(), 0);
  const old = (await store.read("owner", "sample"))!;
  const writes = await Promise.all([
    store.write("owner", "sample", old.revision, course),
    store.write("owner", "sample", old.revision, course),
  ]);
  assert.equal(writes.filter(Boolean).length, 1);
  local.close();
});
test("registration, password hashing, login, session expiry, logout, CSRF and throttling", async () => {
  const { local, auth } = setup();
  const base = "https://pilot.test";
  const call = (
    path: string,
    body?: unknown,
    cookie = "",
    origin = base,
    platform = false,
  ) =>
    auth.handle(
      new Request(base + "/api/auth/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Cookie: cookie,
          ...(platform
            ? {
                "oai-authenticated-user-id": "existing-owner",
                "oai-authenticated-user-email": "nurse@example.test",
              }
            : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  assert.equal((await call("me")).status, 200);
  assert.equal(await (await call("me")).json(), null);
  const signup = {
    email: "Nurse@example.test",
    password: "a very strong unique password",
  };
  assert.equal(
    (await call("register", signup, "", "https://evil.test")).status,
    403,
  );
  const registration = await call("register", signup, "", base, true);
  assert.equal(registration.status, 200);
  assert.equal((await registration.json()).id, "existing-owner");
  const cookie = registration.headers.get("Set-Cookie")!;
  assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(
    (await (await call("me", undefined, cookie)).json()).email,
    "nurse@example.test",
  );
  const row = local.prepare("SELECT * FROM accounts").get()!;
  assert.notEqual(row.password_hash, signup.password);
  assert.ok(!JSON.stringify(row).includes("nurse@example.test"));
  assert.equal((await call("register", signup)).status, 409);
  assert.equal(
    (await call("login", { ...signup, password: "wrong" })).status,
    401,
  );
  assert.equal((await call("login", signup)).status, 200);
  assert.equal((await call("logout", {}, cookie)).status, 200);
  assert.equal(await (await call("me", undefined, cookie)).json(), null);
  const login = await call("login", signup);
  local.prepare("UPDATE sessions SET expires=0").run();
  assert.equal(
    await (
      await call("me", undefined, login.headers.get("Set-Cookie")!)
    ).json(),
    null,
  );
  let res: Response | undefined;
  for (let i = 0; i < 11; i++)
    res = await call("login", { ...signup, password: "wrong" });
  assert.equal(res!.status, 429);
  local.close();
});
test("unverified email accounts cannot claim imported participant records", async () => {
  const { local, store, db } = setup();
  await store.write("owner", "sample", 0, {
    ...course,
    people: [{ ...course.people[0], learnerId: undefined }],
  });
  const token = crypto.randomUUID();
  await db
    .prepare("INSERT INTO participant_links VALUES (?,?,?)")
    .bind(token, "owner", "sample")
    .run();
  const req = (method: string, body?: unknown) =>
    new Request("https://pilot.test/api/join/" + token, {
      method,
      headers: {
        Origin: "https://pilot.test",
        "Content-Type": "application/json",
        "oai-authenticated-user-id": "unverified-user",
        "oai-authenticated-user-email": "private@example.test",
        "cne-email-verified": "false",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal(
    (await (await courseApi(req("GET"), store)).json()).person,
    null,
  );
  assert.equal(
    (
      await courseApi(
        req("POST", {
          action: "register",
          name: "Impostor",
          category: "Registered nurse",
        }),
        store,
      )
    ).status,
    403,
  );
  local.close();
});
