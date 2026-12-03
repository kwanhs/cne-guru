import type { CourseDatabase } from "./database.ts";
import { digest, randomToken } from "./crypto.ts";
import type { Auth } from "./auth.ts";

export async function workspaceAccess(
  request: Request,
  auth: Auth,
  directory: CourseDatabase,
) {
  const path = new URL(request.url).pathname;
  if (
    path !== "/api/workspace-auth/access" &&
    path !== "/api/workspace-auth/invitations" &&
    path !== "/api/workspace-auth/organisations"
  )
    return auth.handle(request);
  const reply = (data: unknown, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  const identity = await auth.identity(request);
  if (!identity) return reply({ error: "Workspace sign-in required." }, 401);
  const account = await auth.db
    .prepare("SELECT role FROM accounts WHERE id=?")
    .bind(identity.id)
    .first<{ role: string }>();
  if (path.endsWith("/access") && request.method === "GET")
    return reply({ role: account?.role });
  if (account?.role !== "superadmin")
    return reply({ error: "Superadmin access required." }, 403);
  if (path.endsWith("/organisations") && request.method === "GET") {
    return reply(
      (
        await directory
          .prepare("SELECT id,name FROM organisations ORDER BY name,id")
          .bind()
          .all()
      ).results,
    );
  }
  if (
    (path !== "/api/workspace-auth/invitations" &&
      !path.endsWith("/organisations")) ||
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(request.url).origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return reply({ error: "Use the workspace invitation form." }, 403);
  const fields = await request.json().catch(() => null);
  if (path.endsWith("/organisations")) {
    const name = typeof fields?.name === "string" ? fields.name.trim() : "";
    if (!name || name.length > 160)
      return reply({ error: "Enter an organisation name." }, 422);
    const id = crypto.randomUUID();
    await directory
      .prepare("INSERT INTO organisations(id,name) VALUES (?,?)")
      .bind(id, name)
      .run();
    return reply({ id, name });
  }
  const email =
    typeof fields?.email === "string" ? fields.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return reply({ error: "Enter a valid email address." }, 422);
  if (
    await auth.db
      .prepare("SELECT id FROM accounts WHERE email_hash=?")
      .bind(await auth.lookup(email))
      .first()
  )
    return reply(
      { error: "A workspace account already exists for this email." },
      409,
    );
  const org =
    typeof fields.organisation === "string" ? fields.organisation : "";
  if (
    !(await directory
      .prepare("SELECT id FROM organisations WHERE id=?")
      .bind(org)
      .first())
  )
    return reply({ error: "Select an organisation." }, 422);
  const key = await auth.lookup(email);
  await directory
    .prepare("INSERT OR IGNORE INTO organisation_members VALUES (?,?)")
    .bind(key, org)
    .run();
  const assigned = await directory
    .prepare(
      "SELECT organisation_id FROM organisation_members WHERE email_hash=?",
    )
    .bind(key)
    .first<{ organisation_id: string }>();
  if (assigned?.organisation_id !== org)
    return reply(
      { error: "This administrator already belongs to another organisation." },
      409,
    );
  const token = randomToken();
  await auth.db
    .prepare(
      "INSERT INTO workspace_invitations(hash,role,expires) VALUES (?,'workspace',?)",
    )
    .bind(await digest(token + "\n" + email), Date.now() + 86400000)
    .run();
  return reply({ path: "/workspace/login#invite=" + token });
}
