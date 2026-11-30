const courseKey =
  /^(?:sample|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const json = (value, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const string = (v, max) => typeof v === "string" && v.length <= max;
const emailFormat = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validCourse(c) {
  if (
    !c ||
    !string(c.course, 160) ||
    !c.course.trim() ||
    !Number.isInteger(c.stage) ||
    c.stage < 0 ||
    c.stage > 3
  )
    return false;
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(c.date) ||
    !Number.isFinite(Date.parse(c.date + "+08:00"))
  )
    return false;
  if (
    !string(c.instructions, 4000) ||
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
  if (!Array.isArray(c.people) || c.people.length > 2000) return false;
  const emails = new Set();
  return c.people.every((p) => {
    if (
      !p ||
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
        (Number.isInteger(p.minutes) && p.minutes >= 0 && p.minutes <= 10080))
    );
  });
}

export async function courseApi(request, db) {
  const url = new URL(request.url);
  const owner = request.headers.get("oai-authenticated-user-id");
  if (!owner)
    return json({ error: "Sign in to open your course workspace." }, 401);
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
      db,
      owner,
      url.pathname.slice("/api/join/".length),
    );
  const id = url.pathname.slice("/api/courses/".length);
  if (url.pathname === "/api/courses" && request.method === "GET") {
    const { results } = await db
      .prepare(
        "SELECT course_id AS id, title FROM courses WHERE owner_id = ? ORDER BY title, course_id",
      )
      .bind(owner)
      .all();
    return json(results);
  }
  if (!url.pathname.startsWith("/api/courses/") || !courseKey.test(id))
    return json({ error: "Course not found." }, 404);
  if (request.method === "GET") {
    const row = await db
      .prepare(
        "SELECT revision, payload FROM courses WHERE owner_id = ? AND course_id = ?",
      )
      .bind(owner, id)
      .first();
    return row
      ? json({ revision: row.revision, course: JSON.parse(row.payload) })
      : json({ error: "Course not found." }, 404);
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
  let edit;
  try {
    edit = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid course data." }, 400);
  }
  if (
    !edit ||
    !Number.isSafeInteger(edit.revision) ||
    edit.revision < 0 ||
    !validCourse(edit.course)
  )
    return json(
      { error: "Check the course and participant details, then try again." },
      422,
    );
  const payload = JSON.stringify(edit.course);
  const write =
    edit.revision === 0
      ? db
          .prepare(
            "INSERT INTO courses (owner_id, course_id, title, revision, payload) VALUES (?, ?, ?, 1, ?) ON CONFLICT DO NOTHING",
          )
          .bind(owner, id, edit.course.course, payload)
      : db
          .prepare(
            "UPDATE courses SET title = ?, payload = ?, revision = revision + 1 WHERE owner_id = ? AND course_id = ? AND revision = ?",
          )
          .bind(edit.course.course, payload, owner, id, edit.revision);
  const result = await write.run();
  return result.meta.changes === 1
    ? json({ revision: edit.revision + 1 })
    : json(
        {
          error:
            "This course changed in another tab. Reload the latest version before applying your edit.",
        },
        409,
      );
}

function originWrite(request) {
  return (
    request.headers.get("Origin") === new URL(request.url).origin &&
    request.headers.get("Content-Type")?.startsWith("application/json")
  );
}
async function participantLink(request, db, owner, id) {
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
    .first();
  return link
    ? json({ path: "/join/" + link.token })
    : json({ error: "Save the course before creating its link." }, 404);
}
function learnerRecord(people, subject, email) {
  return people.findIndex(
    (p) =>
      p.learnerId === subject ||
      (!p.learnerId && p.email.toLowerCase() === email),
  );
}
function learnerView(c, p, email) {
  return {
    course: c.course,
    date: c.date,
    duration: c.duration,
    stage: c.stage,
    instructions: c.stage === 0 ? c.instructions : "",
    zoom: c.stage === 1 && p ? c.zoom : "",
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
async function learnerApi(request, db, subject, token) {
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
  const load = () =>
    db
      .prepare(
        `SELECT c.owner_id,c.course_id,c.payload FROM courses c JOIN participant_links l ON c.owner_id=l.owner_id AND c.course_id=l.course_id WHERE l.token=?`,
      )
      .bind(token)
      .first();
  const row = await load();
  if (!row) return json({ error: "This course link is unavailable." }, 404);
  const course = JSON.parse(row.payload),
    index = learnerRecord(course.people, subject, email),
    person = course.people[index];
  if (request.method === "GET") return json(learnerView(course, person, email));
  if (request.method !== "POST" || !originWrite(request))
    return json(
      { error: "Use the participant form to submit your details." },
      403,
    );
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 8000)
    return json({ error: "Submission is too long." }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {}
  const conflict = () =>
    json(
      {
        error:
          "Course details changed. Refresh the course and check the current stage.",
      },
      409,
    );
  if (body?.action === "register") {
    if (person) return json(learnerView(course, person, email));
    if (course.stage !== 0) return conflict();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (
      !name ||
      name.length > 160 ||
      !["Registered nurse", "Enrolled nurse", "Other"].includes(body.category)
    )
      return json(
        { error: "Enter your certificate name and professional category." },
        422,
      );
    const record = {
      name,
      email,
      learnerId: subject,
      category: body.category,
      paid: false,
      minutes: null,
      evaluated: false,
      issued: false,
    };
    // A single guarded write handles retries and simultaneous enrolments against the latest roster.
    await db
      .prepare(
        `UPDATE courses SET payload=json_insert(payload,'$.people[#]',json(?)), revision=revision+1
      WHERE owner_id=? AND course_id=? AND json_extract(payload,'$.stage')=0 AND json_array_length(payload,'$.people')<2000
      AND length(CAST(payload AS BLOB)) + ? < 1800000
      AND NOT EXISTS (SELECT 1 FROM json_each(payload,'$.people') WHERE lower(json_extract(value,'$.email'))=? OR json_extract(value,'$.learnerId')=?)`,
      )
      .bind(
        JSON.stringify(record),
        row.owner_id,
        row.course_id,
        new TextEncoder().encode(JSON.stringify(record)).length + 2,
        email,
        subject,
      )
      .run();
  } else if (body?.action === "evaluate") {
    if (!person)
      return json(
        { error: "Your signed-in account is not on this roster." },
        403,
      );
    if (course.stage !== 2) return conflict();
    if (person.evaluated) return json(learnerView(course, person, email));
    const answer = {};
    for (let i = 0; i < 4; i++) {
      const rating = body["q" + i];
      if (!["1", "2", "3", "4", "5"].includes(rating))
        return json({ error: "Answer all four evaluation questions." }, 422);
      answer["q" + i] = rating;
    }
    if (!string(body.feedback ?? "", 1000))
      return json(
        { error: "Shorten your written feedback to 1,000 characters." },
        422,
      );
    answer.feedback = body.feedback ?? "";
    const path = `$.people[${index}]`,
      serialized = JSON.stringify(answer);
    await db
      .prepare(
        `UPDATE courses SET payload=json_set(payload,?,json(?),?,json('true'),?,?),revision=revision+1
      WHERE owner_id=? AND course_id=? AND json_extract(payload,'$.stage')=2 AND json_extract(payload,?)=0
      AND (json_extract(payload,?)=? OR (json_extract(payload,?) IS NULL AND lower(json_extract(payload,?))=?))
      AND length(CAST(payload AS BLOB)) + ? < 1800000`,
      )
      .bind(
        path + ".response",
        serialized,
        path + ".evaluated",
        path + ".learnerId",
        subject,
        row.owner_id,
        row.course_id,
        path + ".evaluated",
        path + ".learnerId",
        subject,
        path + ".learnerId",
        path + ".email",
        email,
        new TextEncoder().encode(serialized + subject).length + 70,
      )
      .run();
  } else return json({ error: "Unknown participant action." }, 400);
  const latest = await load();
  const current = JSON.parse(latest.payload),
    self = current.people[learnerRecord(current.people, subject, email)];
  if (!self || (body.action === "evaluate" && !self.evaluated))
    return conflict();
  return json(learnerView(current, self, email));
}
