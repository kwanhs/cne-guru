import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { binding } from "../scripts/sqlite.ts";
import { ParticipantCipher, digest, randomToken } from "../worker/crypto.ts";
import { Auth } from "../worker/auth.ts";
import { workspaceAccess } from "../worker/workspace-access.ts";
test("separate credentials and sessions; only a superadmin can provision workspace access", async () => {
  const memory = (file: string) => {
    const db = new DatabaseSync(":memory:");
    db.exec(readFileSync(new URL(file, import.meta.url), "utf8"));
    return binding(db);
  };
  const people = memory("../drizzle/0002_accounts.sql"),
    staff = memory("../db/workspace-access.sql"),
    secret = btoa("x".repeat(32)),
    cipher = new ParticipantCipher(secret);
  const learner = new Auth(people, cipher, secret),
    workspace = new Auth(staff, cipher, secret, { learnerDb: people });
  const directory = memory("../db/organisations.sql");
  const origin = "https://pilot.test",
    email = "nurse@example.test",
    password = "a long test password";
  const req = (path: string, body?: object, cookie = "") =>
    new Request(origin + path, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const act = (action: string, data?: object, cookie = "") =>
    workspaceAccess(
      req("/api/workspace-auth/" + action, data, cookie),
      workspace,
      directory,
    );
  const session = (r: Response) => r.headers.get("Set-Cookie")!.split(";")[0];
  const signup = await learner.handle(
      req("/api/auth/register", { email, password }),
    ),
    learnerCookie = session(signup);
  assert.equal(
    await workspace.identity(req("/", undefined, learnerCookie)),
    null,
  );
  assert.equal((await act("login", { email, password })).status, 401);
  assert.equal(
    (await act("register", { email, password, role: "superadmin" })).status,
    404,
  );
  assert.equal(
    (await act("invitations", { email }, learnerCookie)).status,
    401,
  );
  const invite = randomToken(),
    adminEmail = "owner@example.test";
  await staff
    .prepare("INSERT INTO workspace_invitations VALUES (?,'superadmin',?)")
    .bind(await digest(invite + "\n" + adminEmail), Date.now() + 10000)
    .run();
  const admin = session(
    await act("activate", { email: adminEmail, password, invite }),
  );
  const org = await (
    await act("organisations", { name: "Test organisation" }, admin)
  ).json();
  const invited = await (
    await act(
      "invitations",
      { email, role: "superadmin", organisation: org.id },
      admin,
    )
  ).json();
  const token = invited.path.split("=")[1];
  assert.equal(
    (
      await act("activate", {
        email: "other@example.test",
        password,
        invite: token,
      })
    ).status,
    403,
  );
  const activated = await act("activate", {
    email,
    password: "separate workspace password",
    invite: token,
  });
  assert.equal(activated.status, 200);
  const cookie = session(activated);
  assert.equal((await activated.json()).id, (await signup.json()).id);
  assert.equal(await learner.identity(req("/", undefined, cookie)), null);
  assert.equal(
    (await (await act("access", undefined, cookie)).json()).role,
    "workspace",
  );
  assert.equal(
    (await act("invitations", { email: "x@example.test" }, cookie)).status,
    403,
  );
  assert.equal((await act("login", { email, password })).status, 401);
});
