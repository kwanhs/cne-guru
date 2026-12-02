import { enterClassroom, type ClassroomConfig } from "./classroom.ts";
import { validPlayer } from "../shared/stream.ts";
import type { Course, LearnerView, Participant } from "../shared/course.ts";
import type { CourseStore } from "./store.ts";
import type { CourseDatabase } from "./database.ts";

type CourseConfig = ClassroomConfig & { QUESTIONS_DB?: CourseDatabase };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const courseKey =
  /^(?:sample|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const string = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length <= max;
const emailFormat = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validCourse(c: unknown): c is Course {
  if (
    !record(c) ||
    !string(c.course, 160) ||
    !c.course.trim() ||
    typeof c.stage !== "number" ||
    !Number.isInteger(c.stage) ||
    c.stage < 0 ||
    c.stage > 3
  )
    return false;
  if (
    typeof c.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(c.date) ||
    !Number.isFinite(Date.parse(c.date + "+08:00"))
  )
    return false;
  if (
    !string(c.instructions, 4000) ||
    typeof c.duration !== "number" ||
    !Number.isInteger(c.duration) ||
    c.duration < 1 ||
    c.duration > 1440
  )
    return false;
  if (
    c.zoom &&
    (!string(c.zoom, 2048) ||
      !/^https:\/\/(?:[\w-]+\.)*(?:zoom\.us|zoom\.com|zoomgov\.com)(?::443)?(?:[/?#]|$)/i.test(
        c.zoom,
      ))
  )
    return false;
  if (
    c.streamPlayer !== undefined &&
    c.streamPlayer !== "" &&
    !validPlayer(c.streamPlayer)
  )
    return false;
  if (!Array.isArray(c.people) || c.people.length > 2000) return false;
  const emails = new Set();
  return c.people.every((p: unknown) => {
    if (
      !record(p) ||
      !string(p.name, 160) ||
      !p.name.trim() ||
      !string(p.email, 254) ||
      !emailFormat.test(p.email)
    )
      return false;
    const key = p.email.toLowerCase();
    if (emails.has(key)) return false;
    emails.add(key);
    return (
      typeof p.paid === "boolean" &&
      typeof p.evaluated === "boolean" &&
      typeof p.issued === "boolean" &&
      (p.minutes === null ||
        (typeof p.minutes === "number" &&
          Number.isInteger(p.minutes) &&
          p.minutes >= 0 &&
          p.minutes <= 10080))
    );
  });
}

export async function courseApi(
  request: Request,
  store: CourseStore,
  config: CourseConfig = {},
): Promise<Response> {
  const db = store.db;
  const url = new URL(request.url);
  const owner = request.headers.get("oai-authenticated-user-id");
  if (!owner)
    return json({ error: "Sign in to open your course workspace." }, 401);
  if (
    url.pathname.startsWith("/api/my-questions/") &&
    request.method === "GET"
  ) {
    const link = await db
      .prepare("SELECT owner_id,course_id FROM participant_links WHERE token=?")
      .bind(url.pathname.slice("/api/my-questions/".length))
      .first<{ owner_id: string; course_id: string }>();
    if (!link) return json([], 404);
    if (!config.QUESTIONS_DB)
      return json({ error: "Question storage unavailable." }, 503);
    const { results } = await config.QUESTIONS_DB.prepare(
      "SELECT body AS question, answered, reply FROM classroom_questions WHERE owner=? AND course=? AND asker=? ORDER BY created DESC",
    )
      .bind(link.owner_id, link.course_id, owner)
      .all();
    return json(results);
  }
  if (url.pathname.startsWith("/api/classroom/")) {
    if (request.method !== "POST" || !originWrite(request))
      return json({ error: "Use the course workspace." }, 403);
    const id = url.pathname.slice("/api/classroom/".length);
    const row = courseKey.test(id) ? await store.read(owner, id) : null;
    if (!row || row.course.stage !== 1)
      return json({ error: "Open a live course first." }, 403);
    const raw = await request.text();
    if (raw.length > 65536)
      return json({ error: "Submission is too long." }, 413);
    let signal;
    try {
      signal = JSON.parse(raw);
    } catch {
      return json({ error: "Invalid request." }, 400);
    }
    return enterClassroom(db, config, owner, id, owner, true, signal);
  }
  if (url.pathname.startsWith("/api/questions/"))
    return providerQuestions(
      request,
      store,
      owner,
      url.pathname.slice("/api/questions/".length),
      config.QUESTIONS_DB,
    );
  if (url.pathname.startsWith("/api/links/"))
    return participantLink(
      request,
      db,
      owner,
      url.pathname.slice("/api/links/".length),
    );
  if (url.pathname.startsWith("/api/join/"))
    return learnerApi(
      request,
      store,
      owner,
      url.pathname.slice("/api/join/".length),
      config,
    );
  const id = url.pathname.slice("/api/courses/".length);
  if (url.pathname === "/api/courses" && request.method === "GET") {
    const { results } = await db
      .prepare(
        "SELECT course_id AS id, title FROM courses WHERE owner_id = ? ORDER BY title, course_id",
      )
      .bind(owner)
      .all<{ id: string; title: string }>();
    return json(results);
  }
  if (!url.pathname.startsWith("/api/courses/") || !courseKey.test(id))
    return json({ error: "Course not found." }, 404);
  if (request.method === "GET") {
    const row = await store.read(owner, id);
    return row ? json(row) : json({ error: "Course not found." }, 404);
  }
  if (request.method !== "PUT")
    return json({ error: "Unsupported method." }, 405);
  if (
    request.headers.get("Origin") !== url.origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  )
    return json({ error: "Use the course workspace to save changes." }, 403);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 1800000)
    return json(
      { error: "Course exceeds the storage limit. Shorten the latest import." },
      413,
    );
  let edit: unknown;
  try {
    edit = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid course data." }, 400);
  }
  if (
    !record(edit) ||
    typeof edit.revision !== "number" ||
    !Number.isSafeInteger(edit.revision) ||
    edit.revision < 0 ||
    !validCourse(edit.course)
  )
    return json(
      { error: "Check the course and participant details, then try again." },
      422,
    );
  const written = await store.write(owner, id, edit.revision, edit.course);
  return written
    ? json({ revision: edit.revision + 1 })
    : json(
        {
          error:
            "This course changed in another tab. Reload the latest version before applying your edit.",
        },
        409,
      );
}

function originWrite(request: Request) {
  return (
    request.headers.get("Origin") === new URL(request.url).origin &&
    request.headers.get("Content-Type")?.startsWith("application/json")
  );
}
async function participantLink(
  request: Request,
  db: CourseDatabase,
  owner: string,
  id: string,
) {
  if (request.method !== "POST" || !originWrite(request))
    return json({ error: "Open the link from the provider workspace." }, 403);
  if (!courseKey.test(id)) return json({ error: "Course not found." }, 404);
  await db
    .prepare(
      `INSERT INTO participant_links (token,owner_id,course_id)
    SELECT ?,owner_id,course_id FROM courses WHERE owner_id=? AND course_id=?
    ON CONFLICT(owner_id,course_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), owner, id)
    .run();
  const link = await db
    .prepare(
      "SELECT token FROM participant_links WHERE owner_id=? AND course_id=?",
    )
    .bind(owner, id)
    .first<{ token: string }>();
  return link
    ? json({ path: "/join/" + link.token })
    : json({ error: "Save the course before creating its link." }, 404);
}
function learnerRecord(
  people: Participant[],
  subject: string,
  email: string,
  verified = true,
) {
  return people.findIndex(
    (p) =>
      p.learnerId === subject ||
      (verified && !p.learnerId && p.email.toLowerCase() === email),
  );
}
function learnerView(
  c: Course,
  p: Participant | undefined,
  email: string,
): LearnerView {
  return {
    course: c.course,
    date: c.date,
    duration: c.duration,
    stage: c.stage,
    instructions: c.stage === 0 ? c.instructions : "",
    zoom: c.stage === 1 && p ? c.zoom : "",
    streamPlayer: c.stage === 1 && p ? c.streamPlayer : undefined,
    email,
    person: p
      ? {
          name: p.name,
          email: p.email,
          paid: p.paid,
          evaluated: p.evaluated,
          issued: p.issued,
        }
      : null,
  };
}
async function learnerApi(
  request: Request,
  store: CourseStore,
  subject: string,
  token: string,
  config: CourseConfig,
) {
  if (
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
      token,
    )
  )
    return json({ error: "This course link is unavailable." }, 404);
  const email = (request.headers.get("oai-authenticated-user-email") || "")
    .trim()
    .toLowerCase();
  if (!emailFormat.test(email) || email.length > 254)
    return json(
      { error: "Sign in with the email address used for this course." },
      401,
    );
  const link = await store.db
    .prepare("SELECT owner_id,course_id FROM participant_links WHERE token=?")
    .bind(token)
    .first<{ owner_id: string; course_id: string }>();
  if (!link) return json({ error: "This course link is unavailable." }, 404);
  const verified = request.headers.get("cne-email-verified") !== "false";
  const load = () => store.read(link.owner_id, link.course_id);
  const row = await load();
  if (!row) return json({ error: "This course link is unavailable." }, 404);
  const course = row.course,
    index = learnerRecord(course.people, subject, email, verified),
    person = course.people[index];
  if (request.method === "GET") return json(learnerView(course, person, email));
  if (request.method !== "POST" || !originWrite(request))
    return json(
      { error: "Use the participant form to submit your details." },
      403,
    );
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 65536)
    return json({ error: "Submission is too long." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {}
  if (record(body) && body.action === "classroom") {
    if (!person || course.stage !== 1)
      return json(
        {
          error:
            "The classroom is available to enrolled participants during the live session.",
        },
        403,
      );
    return enterClassroom(
      store.db,
      config,
      link.owner_id,
      link.course_id,
      subject,
      false,
      body,
    );
  }
  if (new TextEncoder().encode(raw).length > 8000)
    return json({ error: "Submission is too long." }, 413);
  const conflict = () =>
    json(
      {
        error:
          "Course details changed. Refresh the course and check the current stage.",
      },
      409,
    );
  if (record(body) && body.action === "ask") {
    if (!person)
      return json(
        { error: "Register for this course to ask a question." },
        403,
      );
    if (course.stage !== 1) return conflict();
    const question =
      typeof body.question === "string" ? body.question.trim() : "";
    if (
      !question ||
      question.length > 600 ||
      typeof body.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(body.id)
    )
      return json({ error: "Enter a question of up to 600 characters." }, 422);
    const questions = config.QUESTIONS_DB;
    if (!questions)
      return json({ error: "Question storage unavailable." }, 503);
    const result = await questions
      .prepare(
        `INSERT INTO classroom_questions(id,owner,course,body,created,asker)
      SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM classroom_questions WHERE owner=? AND course=?) < 500
      ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        body.id,
        link.owner_id,
        link.course_id,
        question,
        Date.now(),
        subject,
        link.owner_id,
        link.course_id,
      )
      .run();
    if (!result.meta.changes) {
      const existing = await questions
        .prepare(
          "SELECT id FROM classroom_questions WHERE id=? AND owner=? AND course=? AND asker=? AND body=?",
        )
        .bind(body.id, link.owner_id, link.course_id, subject, question)
        .first();
      if (!existing)
        return json(
          {
            error:
              "The course changed or the question queue is full. Refresh the course before retrying.",
          },
          409,
        );
    }
    return json({ received: true });
  }
  if (record(body) && body.action === "register") {
    if (person) return json(learnerView(course, person, email));
    if (course.stage !== 0) return conflict();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (
      !name ||
      name.length > 160 ||
      typeof body.category !== "string" ||
      !["Registered nurse", "Enrolled nurse", "Other"].includes(body.category)
    )
      return json(
        { error: "Enter your certificate name and professional category." },
        422,
      );
    const participant: Participant = {
      name,
      email,
      learnerId: subject,
      category: body.category,
      paid: false,
      minutes: null,
      evaluated: false,
      issued: false,
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await load();
      if (!latest) return conflict();
      if (learnerRecord(latest.course.people, subject, email, verified) >= 0)
        break;
      if (latest.course.stage !== 0 || latest.course.people.length >= 2000)
        return conflict();
      if (latest.course.people.some((p) => p.email.toLowerCase() === email))
        return json(
          {
            error:
              "Verify your email through the provider before accessing an existing registration.",
          },
          403,
        );
      latest.course.people.push(participant);
      if (
        new TextEncoder().encode(JSON.stringify(latest.course)).length > 1800000
      )
        return conflict();
      if (
        await store.write(
          link.owner_id,
          link.course_id,
          latest.revision,
          latest.course,
        )
      )
        break;
    }
  } else if (record(body) && body.action === "evaluate") {
    if (!person)
      return json(
        { error: "Your signed-in account is not on this roster." },
        403,
      );
    if (course.stage !== 2) return conflict();
    if (person.evaluated) return json(learnerView(course, person, email));
    const answer: Record<string, string> = {};
    for (let i = 0; i < 4; i++) {
      const rating = body["q" + i];
      if (
        typeof rating !== "string" ||
        !["1", "2", "3", "4", "5"].includes(rating)
      )
        return json({ error: "Answer all four evaluation questions." }, 422);
      answer["q" + i] = rating;
    }
    const feedback = body.feedback ?? "";
    if (!string(feedback, 1000))
      return json(
        { error: "Shorten your written feedback to 1,000 characters." },
        422,
      );
    answer.feedback = feedback;
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await load();
      if (!latest || latest.course.stage !== 2) return conflict();
      const current =
        latest.course.people[
          learnerRecord(latest.course.people, subject, email, verified)
        ];
      if (!current)
        return json({ error: "Your account is outside this roster." }, 403);
      if (current.evaluated) break;
      current.response = answer;
      current.evaluated = true;
      current.learnerId = subject;
      if (
        await store.write(
          link.owner_id,
          link.course_id,
          latest.revision,
          latest.course,
        )
      )
        break;
    }
  } else return json({ error: "Unknown participant action." }, 400);
  const latest = await load();
  if (!latest) return conflict();
  const current: Course = latest.course,
    self =
      current.people[learnerRecord(current.people, subject, email, verified)];
  if (!self || (body.action === "evaluate" && !self.evaluated))
    return conflict();
  return json(learnerView(current, self, email));
}

async function providerQuestions(
  request: Request,
  store: CourseStore,
  owner: string,
  course: string,
  questions?: CourseDatabase,
) {
  if (!courseKey.test(course)) return json({ error: "Course not found." }, 404);
  const db = store.db;
  if (request.method === "GET") {
    if (!questions)
      return json({ error: "Question storage unavailable." }, 503);
    type Row = {
      id: string;
      body: string;
      answered: number;
      created: number;
      reply?: string;
      legacy?: number;
    };
    const [current, earlier] = await Promise.all([
      questions
        .prepare(
          "SELECT id,body,answered,created,reply FROM classroom_questions WHERE owner=? AND course=? ORDER BY created,id",
        )
        .bind(owner, course)
        .all<Row>(),
      db
        .prepare(
          "SELECT id,body,answered,created,1 AS legacy FROM live_questions WHERE owner=? AND course=? ORDER BY created,id",
        )
        .bind(owner, course)
        .all<Row>(),
    ]);
    const results = [...earlier.results, ...current.results].sort(
      (a, b) => a.answered - b.answered || a.created - b.created,
    );
    return json(
      results.map((row) => ({
        id: row.id,
        answered: Boolean(row.answered),
        question: row.body,
        ...(row.legacy && { liveOnly: true }),
        ...(row.reply && { reply: row.reply }),
      })),
    );
  }
  if (request.method !== "POST" || !originWrite(request))
    return json({ error: "Use the provider workspace." }, 403);
  const body = await request.json().catch(() => null);
  if (!record(body) || !string(body.id, 36))
    return json({ error: "Choose a question." }, 422);
  const reply = typeof body.reply === "string" ? body.reply.trim() : "";
  if ("reply" in body && (!reply || reply.length > 1200))
    return json({ error: "Enter a reply of up to 1,200 characters." }, 422);
  if (!questions) return json({ error: "Question storage unavailable." }, 503);
  const result = await questions
    .prepare(
      "UPDATE classroom_questions SET answered=1,reply=? WHERE owner=? AND course=? AND id=? AND (answered=0 OR reply IS ?)",
    )
    .bind(reply || null, owner, course, body.id, reply || null)
    .run();
  if (!result.meta.changes && !reply) {
    const old = await db
      .prepare(
        "UPDATE live_questions SET answered=1 WHERE owner=? AND course=? AND id=?",
      )
      .bind(owner, course, body.id)
      .run();
    if (old.meta.changes) return json({ answered: true });
  }
  return result.meta.changes
    ? json({ answered: true })
    : json({ error: "Question not found." }, 404);
}
