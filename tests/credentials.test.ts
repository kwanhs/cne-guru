import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { binding } from "../scripts/sqlite.ts";
import { Auth } from "../worker/auth.ts";
import { ParticipantCipher } from "../worker/crypto.ts";
import { createProfile, getProfile } from "../worker/credentials.ts";
test("registration numbers belong to one account and a conflicting claim saves no partial profile", async () => {
  const local = new DatabaseSync(":memory:");
  local.exec(
    readFileSync(new URL("../db/credentials.sql", import.meta.url), "utf8"),
  );
  const db = binding(local),
    secret = btoa("a".repeat(32)),
    auth = new Auth(db, new ParticipantCipher(secret), secret);
  const create = (id: string, numbers: string) =>
    createProfile(
      new Request("https://app.test/api/auth/profile", {
        method: "POST",
        headers: {
          Origin: "https://app.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Full Name", numbers }),
      }),
      db,
      auth,
      id,
    );
  assert.equal((await create("a", "RN-123,rn123")).status, 422);
  assert.equal((await create("a", "RN-123, EN456")).status, 200);
  assert.equal((await create("b", "NEW777, rn123")).status, 409);
  assert.equal(await getProfile(db, auth, "b"), null);
  assert.equal((await create("c", "NEW777")).status, 200);
  assert.deepEqual((await getProfile(db, auth, "a"))?.numbers, [
    "RN-123",
    "EN456",
  ]);
  assert.doesNotMatch(
    JSON.stringify(local.prepare("SELECT * FROM registration_claims").all()),
    /RN-123|EN456|Full Name/,
  );
  local.close();
});
