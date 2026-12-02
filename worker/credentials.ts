import type { Auth } from "./auth.ts";
import type { CourseDatabase } from "./database.ts";

export interface Profile {
  name: string;
  numbers: string[];
}
export async function getProfile(
  db: CourseDatabase,
  auth: Auth,
  id: string,
): Promise<Profile | null> {
  const row = await db
    .prepare("SELECT profile FROM registration_claims WHERE key=?")
    .bind("profile:" + id)
    .first<{ profile: string }>();
  if (!row) return null;
  const fields = JSON.parse(row.profile);
  return {
    name: (await auth.cipher.open(
      fields.name,
      "professional-profile:name:" + id,
    )) as string,
    numbers: (await auth.cipher.open(
      fields.numbers,
      "professional-profile:numbers:" + id,
    )) as string[],
  };
}
export async function createProfile(
  request: Request,
  db: CourseDatabase,
  auth: Auth,
  id: string,
) {
  const reply = (value: unknown, status = 200) =>
    Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
  if (
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(request.url).origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return reply({ error: "Submit the profile form from this site." }, 403);
  const raw = await request.text();
  if (raw.length > 4096) return reply({ error: "Profile is too long." }, 413);
  let fields;
  try {
    fields = JSON.parse(raw);
  } catch {
    return reply({ error: "Invalid profile." }, 422);
  }

  const name = typeof fields?.name === "string" ? fields.name.trim() : "";
  const numbers =
    typeof fields?.numbers === "string"
      ? (fields.numbers
          .split(/[,\n]/)
          .map((v: string) => v.normalize("NFKC").trim().toUpperCase())
          .filter(Boolean) as string[])
      : [];
  if (
    !name ||
    name.length > 160 ||
    !numbers.length ||
    numbers.length > 30 ||
    numbers.some((n) => n.length > 64 || !/^[A-Z0-9][A-Z0-9 /-]*$/.test(n))
  )
    return reply(
      {
        error:
          "Enter your full name and valid registration or enrolment numbers, one per line.",
      },
      422,
    );
  const keys = await Promise.all(
    numbers.map((n) =>
      auth.lookup("professional-number:" + n.replace(/[\s-]/g, "")),
    ),
  );
  if (new Set(keys).size !== keys.length)
    return reply({ error: "Each registration number must be unique." }, 422);
  const profile = JSON.stringify({
    name: await auth.cipher.seal(name, "professional-profile:name:" + id),
    numbers: await auth.cipher.seal(
      numbers,
      "professional-profile:numbers:" + id,
    ),
  });
  // A single insert claims every number and the profile atomically.
  try {
    await db
      .prepare(
        "INSERT INTO registration_claims(key,account,profile) VALUES " +
          Array(keys.length + 1)
            .fill("(?,?,?)")
            .join(","),
      )
      .bind("profile:" + id, id, profile, ...keys.flatMap((k) => [k, id, null]))
      .run();
  } catch (error) {
    if (!/unique|constraint/i.test(String(error))) throw error;
    const existing = await getProfile(db, auth, id);
    if (
      !existing ||
      existing.name !== name ||
      JSON.stringify(existing.numbers) !== JSON.stringify(numbers)
    )
      return reply(
        { error: "A profile or registration number is already registered." },
        409,
      );
  }
  return reply({ ok: true });
}
