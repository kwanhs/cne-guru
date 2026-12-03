import type { CourseDatabase } from "./database.ts";
import type { Auth, Identity } from "./auth.ts";
import type { Organisation } from "../shared/organisation.ts";

export async function organisation(
  db: CourseDatabase,
  auth: Auth,
  identity: Identity,
) {
  const hash = await auth.lookup(identity.email);
  const find = () =>
    db
      .prepare(
        `SELECT o.id,o.name,o.provider_code AS providerCode,o.officer,o.position
         FROM organisation_members m JOIN organisations o ON o.id=m.organisation_id WHERE m.email_hash=?`,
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
  const text = (value: unknown) => typeof value === "string" ? value.trim() : null;
  const name = text(body?.name);
  if (!name || name.length > 160)
    return json(
      { error: "Enter an organisation name of up to 160 characters." },
      422,
    );
  const providerCode = text(body.providerCode);
  if (
    body.providerCode !== undefined &&
    (providerCode === null || (providerCode && !/^\d{3}$/.test(providerCode)))
  )
    return json({ error: "Enter a three-digit provider code or leave it blank." }, 422);
  const officer = text(body.officer);
  const position = text(body.position);
  if (
    (body.officer !== undefined && officer === null) ||
    (body.position !== undefined && position === null) ||
    (officer?.length ?? 0) > 160 ||
    (position?.length ?? 0) > 160
  )
    return json({ error: "Enter a delegated officer name and title of up to 160 characters each." }, 422);
  const saved = await db
    .prepare(
      `UPDATE organisations SET name=?,provider_code=COALESCE(?,provider_code),
       officer=COALESCE(?,officer),position=COALESCE(?,position) WHERE id=?
       RETURNING id,name,provider_code AS providerCode,officer,position`,
    )
    .bind(name, providerCode, officer, position, org.id)
    .first<Organisation>();
  return json(saved);
}
