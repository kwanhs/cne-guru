import { digest, randomToken } from "./crypto.ts";
import type { Auth } from "./auth.ts";

export async function workspaceAccess(request: Request, auth: Auth) {
  const path = new URL(request.url).pathname;
  if (
    path !== "/api/workspace-auth/access" &&
    path !== "/api/workspace-auth/invitations"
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
  if (
    path !== "/api/workspace-auth/invitations" ||
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(request.url).origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return reply({ error: "Use the workspace invitation form." }, 403);
  const fields = await request.json().catch(() => null);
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
  const token = randomToken();
  await auth.db
    .prepare(
      "INSERT INTO workspace_invitations(hash,role,expires) VALUES (?,'workspace',?)",
    )
    .bind(await digest(token + "\n" + email), Date.now() + 86400000)
    .run();
  return reply({ path: "/workspace/login#invite=" + token });
}
