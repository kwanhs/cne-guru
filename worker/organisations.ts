import type { CourseDatabase } from "./database.ts";
import type { Auth, Identity } from "./auth.ts";
export interface Organisation {
  id: string;
  name: string;
}
export async function organisation(
  db: CourseDatabase,
  auth: Auth,
  identity: Identity,
) {
  const hash = await auth.lookup(identity.email);
  const find = () =>
    db
      .prepare(
        "SELECT o.id,o.name FROM organisation_members m JOIN organisations o ON o.id=m.organisation_id WHERE m.email_hash=?",
      )
      .bind(hash)
      .first<Organisation>();
  const assigned = await find();
  if (assigned) return assigned;
  // Pre-organisation accounts retain the original course ownership key.
  await db
    .prepare("INSERT OR IGNORE INTO organisations(id,name) VALUES (?,?)")
    .bind(identity.id, "Course organisation")
    .run();
  await db
    .prepare("INSERT OR IGNORE INTO organisation_members VALUES (?,?)")
    .bind(hash, identity.id)
    .run();
  return (await find())!;
}
export async function organisationSettings(
  request: Request,
  db: CourseDatabase,
  org: Organisation,
) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (request.method === "GET") return json(org);
  if (
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(request.url).origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return json({ error: "Use organisation settings." }, 403);
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 160)
    return json(
      { error: "Enter an organisation name of up to 160 characters." },
      422,
    );
  await db
    .prepare("UPDATE organisations SET name=? WHERE id=?")
    .bind(name, org.id)
    .run();
  return json({ ...org, name });
}
