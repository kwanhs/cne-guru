import { invitePath, readInvitation } from "./invitations.ts";
import type { Profile } from "./credentials.ts";
import { enterClassroom, type ClassroomConfig } from "./classroom.ts";
import type { Course, CourseDetails, LearnerView, Participant } from "../shared/course.ts";
import type { Organisation } from "../shared/organisation.ts";
import type { CourseStore } from "./store.ts";
import type { CourseDatabase } from "./database.ts";

type CourseConfig = ClassroomConfig & {
  QUESTIONS_DB?: CourseDatabase;
  organisation?: Organisation;
  profile?: Profile;
};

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
    (c.description !== undefined && !string(c.description, 4000)) ||
    (c.courseCode !== undefined && !string(c.courseCode, 160)) ||
    (c.creditHours !== undefined &&
      (typeof c.creditHours !== "number" ||
        !Number.isFinite(c.creditHours) ||
        c.creditHours < 0 ||
        c.creditHours > c.duration / 60))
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

function providerDetails(org?: Organisation, prior?: CourseDetails) {
  return {
    providerCode: (org?.providerCode ?? prior?.providerCode) || undefined,
    providerName: org?.name ?? prior?.providerName,
    officer: (org?.officer ?? prior?.officer) || undefined,
    position: (org?.position ?? prior?.position) || undefined,
  };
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
    const link = await readInvitation(
      store,
      url.pathname.slice("/api/my-questions/".length),
    );
    if (
      !link ||
      link.email !==
        request.headers.get("oai-authenticated-user-email")?.toLowerCase()
    )
      return json(
        { error: "This invitation belongs to another account." },
        403,
      );
    const roster = await store.read(link.owner_id, link.course_id);
    if (
      !roster?.course.people.some(
        (p) => p.email.toLowerCase() === link.email && p.learnerId === owner,
      )
    )
      return json({ error: "Enrolment required." }, 403);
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
      store,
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
    if (row && config.organisation && !row.course.issueDate)
      Object.assign(row.course, providerDetails(config.organisation, row.course));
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
  const stale = () => json({
    error: "This course changed in another tab. Reload the latest version before applying your edit.",
  }, 409);
  const previous = await store.readDetails(owner, id);
  if ((previous?.revision ?? 0) !== edit.revision) return stale();
  const c = edit.course;
  const details = providerDetails(
    c.stage === 3 && previous?.course.issueDate ? undefined : config.organisation,
    previous?.course,
  );
  Object.assign(c, details);
  c.streamPlayer = previous?.course.streamPlayer;
  const requestedCode = (c.courseCode ?? previous?.course.courseCode)?.trim();
  const autoProvider = !requestedCode && c.providerCode;
  if (
    c.stage === 3 &&
    (!c.providerName?.trim() || !c.officer?.trim() || !c.position?.trim())
  )
    return json(
      {
        error: "Complete the delegated officer details in Organisation settings before releasing certificates.",
      },
      422,
    );
  if (c.stage === 3 && !requestedCode && !autoProvider)
    return json({ error: "Enter a course code in Course setup or add a provider code in Organisation settings." }, 422);
  if (c.stage === 3) {
    c.issueDate =
      previous?.course.issueDate ||
      new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    for (const person of c.people) person.issued = true;
  } else delete c.issueDate;
  for (let attempt = 0; attempt < 5; attempt++) {
    c.courseCode = autoProvider
      ? await store.nextCourseCode(autoProvider, c.date.slice(0, 4))
      : requestedCode || undefined;
    if (autoProvider && !c.courseCode)
      return json({ error: "No course serial is available for this provider and year. Enter a course code manually." }, 409);
    if (await store.write(owner, id, edit.revision, c))
      return json({
        ...details,
        revision: edit.revision + 1,
        courseCode: c.courseCode,
        issueDate: c.issueDate,
      });
    if (!c.courseCode || !(await store.courseCodeInUse(c.courseCode, owner, id)))
      return stale();
    if (!autoProvider)
      return json({ error: "That course code is already in use. Enter a different one or leave it blank to generate one." }, 409);
  }
  return json({ error: "Course codes were assigned at the same time. Try saving again." }, 409);
}

function originWrite(request: Request) {
  return (
    request.headers.get("Origin") === new URL(request.url).origin &&
    request.headers.get("Content-Type")?.startsWith("application/json")
  );
}
async function participantLink(
  request: Request,
  store: CourseStore,
  owner: string,
  id: string,
) {
  if (request.method !== "POST" || !originWrite(request))
    return json({ error: "Open the link from the provider workspace." }, 403);
  if (!courseKey.test(id)) return json({ error: "Course not found." }, 404);
  const row = await store.read(owner, id);
  if (!row) return json({ error: "Course not found." }, 404);
  const input = await request.json().catch(() => null);
  const email =
    typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!row.course.people.some((p) => p.email.toLowerCase() === email))
    return json({ error: "Choose an enrolled participant." }, 422);
  return json({
    path: await invitePath(store, { owner_id: owner, course_id: id, email }),
  });
}
function learnerView(
  c: Course,
  p: Participant | undefined,
  email: string,
): LearnerView {
  return {
    providerCode: c.providerCode,
    courseCode: c.courseCode,
    providerName: c.providerName,
    officer: c.officer,
    position: c.position,
    creditHours: c.creditHours,
    issueDate: c.issueDate,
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
          numbers: p.numbers,
          issued: c.stage === 3,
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
  const email = (request.headers.get("oai-authenticated-user-email") || "")
    .trim()
    .toLowerCase();
  if (!emailFormat.test(email) || email.length > 254)
    return json(
      { error: "Sign in with the email address used for this course." },
      401,
    );
  const link = await readInvitation(store, token);
  if (!link)
    return json(
      { error: "Ask the organiser for your individual webinar link." },
      403,
    );
  if (link.email !== email)
    return json({ error: "Sign in with the email on this invitation." }, 403);
  const load = () => store.read(link.owner_id, link.course_id);
  const row = await load();
  const member = (c: Course) =>
    c.people.find(
      (p) =>
        p.email.toLowerCase() === email &&
        (!p.learnerId || p.learnerId === subject),
    );
  if (!row || !member(row.course))
    return json({ error: "Your account is outside this roster." }, 403);
  const course = row.course;
  const person = member(course)!;
  const complete = person.learnerId === subject && !!person.numbers?.length;
  if (request.method === "GET")
    return json(learnerView(course, complete ? person : undefined, email));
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
  if (!complete && (!record(body) || body.action !== "register"))
    return json({ error: "Confirm your participant profile first." }, 403);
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
    const profile = config.profile;
    if (!profile)
      return json({ error: "Complete your professional profile." }, 422);
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await load();
      const current = latest && member(latest.course);
      if (!latest || !current)
        return json({ error: "Your account is outside this roster." }, 403);
      if (current.learnerId === subject && current.numbers?.length)
        return json(learnerView(latest.course, current, email));
      Object.assign(current, {
        name: profile.name,
        numbers: profile.numbers,
        learnerId: subject,
      });
      if (
        await store.write(
          link.owner_id,
          link.course_id,
          latest.revision,
          latest.course,
        )
      )
        return json(learnerView(latest.course, current, email));
    }
    return conflict();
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
      const current = member(latest.course);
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
    self = member(current);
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
