import type { CourseStore } from "./store.ts";
import type { Identity } from "./auth.ts";
import type { Profile } from "./credentials.ts";
import { digest } from "./crypto.ts";
import { invitePath } from "./invitations.ts";
import type { CourseDatabase } from "./database.ts";

const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const write = (r: Request) =>
  r.method === "POST" &&
  r.headers.get("Origin") === new URL(r.url).origin &&
  r.headers.get("Content-Type")?.startsWith("application/json");

export async function enrolmentLink(
  request: Request,
  store: CourseStore,
  owner: string,
  id: string,
) {
  if (!write(request))
    return reply({ error: "Use the course workspace." }, 403);
  await store.db
    .prepare(
      `INSERT INTO participant_links(token,owner_id,course_id) SELECT ?,owner_id,course_id FROM courses WHERE owner_id=? AND course_id=? ON CONFLICT(owner_id,course_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), owner, id)
    .run();
  const link = await store.db
    .prepare(
      "SELECT token FROM participant_links WHERE owner_id=? AND course_id=?",
    )
    .bind(owner, id)
    .first<{ token: string }>();
  return link
    ? reply({ path: "/enrol/" + link.token })
    : reply({ error: "Save the course first." }, 404);
}
export async function registrationDetails(store: CourseStore, token: string, directory?: CourseDatabase) {
  const details = await store.db
    .prepare(
      `SELECT c.owner_id AS owner, c.title, json_extract(c.payload,'$.date') AS date,
    json_extract(c.payload,'$.duration') AS duration, json_extract(c.payload,'$.description') AS description,
    json_extract(c.payload,'$.providerName') AS provider, json_extract(c.payload,'$.courseCode') AS code,
    COALESCE(json_extract(c.payload,'$.creditHours'), json_extract(c.payload,'$.duration')/60.0) AS credits,
    json_extract(c.payload,'$.stage') AS stage FROM participant_links l
    JOIN courses c ON c.owner_id=l.owner_id AND c.course_id=l.course_id WHERE l.token=?`,
    )
    .bind(token)
    .first<{ stage: number; owner: string; provider: string | null }>();
  if (!details) return reply({ error: "Registration link unavailable." }, 404);
  const { stage, owner, ...fields } = details;
  if (stage !== 3 && directory) {
    const org = await directory.prepare("SELECT name FROM organisations WHERE id=?")
      .bind(owner)
      .first<{ name: string }>();
    if (org) fields.provider = org.name;
  }
  return reply({ ...fields, open: stage === 0 });
}
export async function enrol(
  request: Request,
  store: CourseStore,
  user: Identity,
  profile: Profile,
  token: string,
) {
  const link = await store.db
    .prepare("SELECT owner_id,course_id FROM participant_links WHERE token=?")
    .bind(token)
    .first<{ owner_id: string; course_id: string }>();
  if (!link) return reply({ error: "Enrolment link unavailable." }, 404);
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await store.read(link.owner_id, link.course_id);
    if (!row) return reply({ error: "Course unavailable." }, 404);
    const c = row.course;
    if (!write(request))
      return reply({ error: "Use the enrolment form." }, 403);
    const personal = () => invitePath(store, { ...link, email: user.email });
    if (
      c.people.some(
        (p) => p.learnerId === user.id && p.email.toLowerCase() === user.email,
      )
    )
      return reply({ path: await personal() });
    if (c.stage !== 0) return reply({ error: "Enrolment has closed." }, 409);
    if (c.people.some((p) => p.email.toLowerCase() === user.email))
      return reply(
        {
          error:
            "You are already on the roster. Ask the organiser for your individual webinar link to connect this account.",
        },
        409,
      );
    if (c.people.length >= 2000)
      return reply({ error: "The course roster is full." }, 409);
    c.people.push({
      ...profile,
      email: user.email,
      learnerId: user.id,
      minutes: null,
      paid: false,
      issued: false,
      evaluated: false,
    });
    if (await store.write(link.owner_id, link.course_id, row.revision, c))
      return reply({ path: await personal() });
  }
  return reply({ error: "The roster changed. Please try again." }, 409);
}

export async function myCourses(
  request: Request,
  store: CourseStore,
  user: Identity,
) {
  const url = new URL(request.url);
  const { results } = await store.db
    .prepare(
      `SELECT owner_id,course_id,title,json_extract(payload,'$.stage') AS stage,json_extract(payload,'$.date') AS date,json_type(payload,'$.enrolmentKeys') IS NULL AS legacy
    FROM courses WHERE (owner_id,course_id)>(?,?) AND (json_type(payload,'$.enrolmentKeys') IS NULL OR EXISTS(SELECT 1 FROM json_each(courses.payload,'$.enrolmentKeys') WHERE value=?))
    ORDER BY owner_id,course_id LIMIT 8`,
    )
    .bind(
      url.searchParams.get("afterOwner") || "",
      url.searchParams.get("afterCourse") || "",
      await digest(user.id),
    )
    .all<{
      owner_id: string;
      course_id: string;
      title: string;
      stage: number;
      date: string;
      legacy: number;
    }>();
  const items = [];
  for (const row of results) {
    if (row.legacy) {
      const old = await store.read(row.owner_id, row.course_id);
      if (
        !old?.course.people.some(
          (p) =>
            p.learnerId === user.id && p.email.toLowerCase() === user.email,
        )
      )
        continue;
    }
    items.push({
      title: row.title,
      date: row.date,
      stage: row.stage,
      path: await invitePath(store, {
        owner_id: row.owner_id,
        course_id: row.course_id,
        email: user.email,
      }),
    });
  }
  const last = results.at(-1);
  return reply({
    items,
    next:
      results.length === 8 && last
        ? { afterOwner: last.owner_id, afterCourse: last.course_id }
        : null,
  });
}
