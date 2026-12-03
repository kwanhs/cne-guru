import { validPlayer } from "../shared/stream.ts";
import { requireAccount, workspacePage, workspaceAccounts } from "./auth.ts";
import type {
  Course,
  LearnerView,
  Participant,
  ParticipantStatus,
  SavedCourse,
} from "../shared/course.ts";
import type { Organisation } from "../shared/organisation.ts";
import { parseCsv, readReport, reconcile, type ReportRow } from "./report.ts";
const learnerToken = location.pathname.startsWith("/join/")
  ? location.pathname.slice("/join/".length)
  : "";
function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing course workspace element ${selector}`);
  return el;
}
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const formValues = (form: FormData): Record<string, string> =>
  Object.fromEntries(Array.from(form, ([key, value]) => [key, String(value)]));
interface ReportPreview {
  file: string;
  rows: ReportRow[];
  overrides: Map<string, number>;
}
type DialogAction = (fields: FormData) => boolean | Promise<boolean>;

const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }) as Record<string, string>
      )[c],
  );
const normalize = (value: unknown) =>
  String(value || "")
    .trim()
    .toLowerCase();
const emailOK = (v: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254;
const steps = [
  {
    title: "Enrolment",
    tools: ["setup", "participants"],
    participant: "register",
    next: "Close enrolment & start session",
  },
  {
    title: "Live session",
    tools: ["setup", "participants"],
    participant: "live",
    next: "End session & open evaluation",
  },
  {
    title: "Attendance & evaluation",
    tools: ["attendance", "evaluations", "setup", "participants"],
    participant: "evaluation",
    next: "Close review & prepare certificates",
  },
  {
    title: "Certificates",
    tools: ["certificates", "setup", "participants"],
    participant: "certificate",
  },
];
const names: Record<string, string> = {
  overview: "Overview",
  setup: "Course setup",
  participants: "Participants",
  attendance: "Attendance",
  evaluations: "Evaluations",
  certificates: "Certificates",
};
const questions = [
  "The course met its stated learning objectives.",
  "The content was relevant to my practice.",
  "The presentation was clear.",
  "Overall, I was satisfied with the course.",
];
const newPerson = (name: string, email: string, paid = false): Participant => ({
  name,
  email,
  paid,
  minutes: null,
  evaluated: false,
  issued: false,
});
const sampleTitle = "Clinical Update: Wound Care";
function initialCourse(title = sampleTitle, sample = false): Course {
  const date = sample
    ? "2027-01-23T19:00"
    : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
  return {
    course: title,
    date,
    duration: 120,
    stage: 0,
    zoom: "",
    instructions:
      "Pay the course provider directly. They will confirm payment on your registration.",
    people: sample
      ? [
          newPerson("Alex Chan", "alex@example.test", true),
          newPerson("Jamie Wong", "jamie@example.test"),
          newPerson("Sam Lee", "sam@example.test", true),
        ]
      : [],
    report: null,
  };
}
let course: Course,
  courseId: string,
  rev = 0,
  catalog: { id: string; title: string }[] = [],
  page = "overview",
  viewer = "",
  working = false,
  report: ReportPreview | null = null,
  reportError = "",
  courseEpoch = 0,
  modalAction: DialogAction;
let rosterFilter = "",
  rosterPage = 0,
  reportPage = 0,
  matchPage = 0,
  reviewPage = 0;
const size = 30,
  fileDemo = location.protocol === "file:";
const button = (text: string, act: string, cls = "", extra = "") =>
  `<button type="button" data-act="${act}" class="${cls}" ${extra}>${esc(text)}</button>`;
const pageButton = (p: string) =>
  button(names[p], "go", page === p ? "active" : "", `data-page="${p}"`);
const table = (
  heads: string[],
  rows: string[],
  empty = "No participants yet.",
) =>
  rows.length
    ? `<div class="tablewrap"><table><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : `<p class="empty">${esc(empty)}</p>`;
const personCell = (p: ParticipantStatus) =>
  `<span class="rowname">${esc(p.name)}</span><span class="sub">${esc(p.email)}</span>`;
const summary = (items: [string | number, string][]) =>
  `<div class="summarygrid">${items.map(([n, s]) => `<div><b>${n}</b><span>${s}</span></div>`).join("")}</div>`;
function pager(count: number, at: number, key: string) {
  return count <= size
    ? ""
    : `<div class="pagebar">${button("Previous", "paginate", "", `data-key="${key}" data-to="${at - 1}" ${at === 0 ? "disabled" : ""}`)}<span>${at * size + 1}–${Math.min(count, (at + 1) * size)} of ${count}</span>${button("Next", "paginate", "", `data-key="${key}" data-to="${at + 1}" ${(at + 1) * size >= count ? "disabled" : ""}`)}</div>`;
}
function dateLabel() {
  return (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Hong_Kong",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(course.date + "+08:00")) + " HKT"
  );
}
let toastTimer: number | undefined;
function toast(message: string) {
  $("#toast").textContent = message;
  $("#toast").style.display = "block";
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(
    () => ($("#toast").style.display = "none"),
    4500,
  );
}
function setBusy(on: boolean) {
  working = on;
  for (const el of [
    $("#main"),
    $("aside"),
    $(".headerinfo"),
    $<HTMLFormElement>("#dialogform"),
  ])
    el.inert = on;
  $("#main").setAttribute("aria-busy", String(on));
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...options, cache: "no-store" });
  let value;
  try {
    value = await res.json();
  } catch {
    throw Error(
      "The workspace could not reach course storage. Reload to reconnect.",
    );
  }
  if (!res.ok) {
    if (res.status === 401) {
      location.reload();
    }
    throw Object.assign(
      new Error(value?.error || "The course could not be saved."),
      { status: res.status },
    );
  }
  return value;
}
let offlineSaved: SavedCourse | null = null;
type SavedDetails = Pick<
  Course,
  "providerCode" | "providerName" | "officer" | "position" | "courseCode" | "issueDate"
> & { revision: number };
async function getCourse(id: string): Promise<SavedCourse | null> {
  if (fileDemo) return offlineSaved;
  try {
    return await request<SavedCourse>("/api/courses/" + id);
  } catch (e) {
    if (e instanceof Error && "status" in e && e.status === 404) return null;
    throw e;
  }
}
async function putCourse(
  id: string,
  revision: number,
  data: Course,
): Promise<SavedDetails> {
  if (!fileDemo)
    return request("/api/courses/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, course: data }),
    });
  const prior = await getCourse(id);
  if ((prior?.revision || 0) !== revision)
    throw Error("Course changed. Reload the latest version.");
  const saved = { revision: revision + 1, course: data };
  offlineSaved = saved;
  return { ...data, revision: saved.revision };
}
function fail(message: string) {
  $("#main").innerHTML =
    `<section class="fail"><h1>Course workspace unavailable</h1><p>${esc(message)}</p>${button("Reload workspace", "reload")}</section>`;
  $("#main").setAttribute("aria-busy", "false");
}
async function loadCourse(id: string, hash = "overview") {
  const epoch = ++courseEpoch;
  setBusy(true);
  try {
    const saved = await getCourse(id);
    if (epoch !== courseEpoch) return;
    if (!saved && id !== "sample")
      throw Error("This course could not be found in your workspace.");

    courseId = id;
    course = saved?.course || initialCourse(sampleTitle, true);
    rev = saved?.revision || 0;
    report = null;
    reportError = "";
    viewer = course.people[0]?.email || "";
    rosterFilter = "";
    rosterPage = matchPage = reviewPage = reportPage = 0;

    go(hash, false);
  } catch (e) {
    fail(errorMessage(e));
  } finally {
    if (epoch === courseEpoch) setBusy(false);
  }
}
async function save(
  change: (course: Course) => void,
  message?: string,
  after?: () => void,
) {
  if (working) return false;
  setBusy(true);
  $("#courseStatus").textContent = "Saving…";
  const next = structuredClone(course);
  const base = rev;
  let ok = false;
  try {
    change(next);
    if (next.stage === 3)
      for (const person of next.people) person.issued = true;
    const result = await putCourse(courseId, base, next);
    next.courseCode = result.courseCode;
    next.issueDate = result.issueDate;
    next.providerCode = result.providerCode;
    next.providerName = result.providerName;
    next.officer = result.officer;
    next.position = result.position;
    course = next;
    rev = result.revision;
    ok = true;
  } catch (e) {
    // If a reply was lost, verify the stored edit before allowing a retry.
    try {
      const latest = await getCourse(courseId);
      const edits = ({
        providerCode, providerName, officer, position, issueDate, streamPlayer, courseCode, ...fields
      }: Course) => fields;
      if (
        latest &&
        latest.revision === base + 1 &&
        (!next.courseCode || latest.course.courseCode === next.courseCode) &&
        JSON.stringify(edits(latest.course)) === JSON.stringify(edits(next))
      ) {
        course = latest.course;
        rev = latest.revision;
        ok = true;
      }
    } catch {}
    if (!ok) {
      $("#courseStatus").textContent = "Changes unsaved";
      const alert = document.querySelector<HTMLElement>("#saveError");
      if (alert) {
        alert.hidden = false;
        alert.innerHTML = `${esc(errorMessage(e))} ${button("Reload saved course", "reload", "linklike")}`;
      }
      toast(errorMessage(e));
    }
  } finally {
    setBusy(false);
  }
  if (ok) {
    const item = catalog.find((k) => k.id === courseId);
    if (item) item.title = course.course;

    if (after) after();
    else render();
    if (message) toast(message);
  }
  return ok;
}
function go(target: string, setUrl = true) {
  const stage = steps[course.stage];
  page =
    target === "certificate" && course.stage === 3
      ? target
      : stage.tools.includes(target)
        ? target
        : "overview";
  const url = new URL(location.href);
  url.searchParams.set("course", courseId);
  url.hash = page;
  if (!fileDemo && location.href !== url.href) {
    if (setUrl) history.pushState({}, "", url);
    else history.replaceState({}, "", url);
  }
  render();
  window.scrollTo(0, 0);
}
function timeline() {
  return `<ol class="timeline" aria-label="Course progress">${steps
    .map((s, i) => {
      const status =
        i < course.stage
          ? "Complete"
          : i === course.stage
            ? "Current"
            : "Upcoming";
      return `<li class="${status.toLowerCase()}" ${i === course.stage ? 'aria-current="step"' : ""}><small>${status}</small>${s.title}</li>`;
    })
    .join("")}</ol>`;
}
function render() {
  const tabs = [
    "overview",
    "setup",
    "participants",
    "attendance",
    "evaluations",
    "certificates",
  ].filter((p) => p === "overview" || steps[course.stage].tools.includes(p));
  $("#courseStatus").textContent = fileDemo
    ? "Offline copy · this browser"
    : rev
      ? "Saved to workspace"
      : courseId === "sample"
        ? "Sample course"
        : "";
  const titles: Record<string, string> = {
    register: "Course registration",
    live: "Join the live session",
    evaluation: "Course evaluation",
    certificate: "Your course certificate",
  };
  const header = `<header class="head"><div>${page !== "overview" ? `<div class="context">${esc(course.course)}</div>` : ""}<h1>${esc(page === "overview" ? course.course : names[page] || titles[page])}</h1><p class="metadata muted">${esc(dateLabel())} · ${course.duration} minutes</p></div></header>`;
  const sections: Record<string, () => string> = {
    overview,
    setup,
    participants,
    attendance,
    evaluations,
    certificates,
    certificate: participantScreen,
  };
  $("#main").innerHTML =
    header +
    '<div id="saveError" class="message" role="alert" hidden></div>' +
    timeline() +
    `<nav class="course-tabs" aria-label="Course sections">${tabs.map(pageButton).join("")}</nav>` +
    sections[page]() +
    `<footer>${courseId === "sample" ? "Sample course. " : ""}${fileDemo ? "Offline changes last for this visit. " : ""}${fileDemo ? "Participant links require the hosted workspace. " : ""}Email delivery is pending.</footer>`;
  void refreshQuestions();
  void refreshMyQuestions();
}
let myQuestionsVersion = 0;
async function refreshMyQuestions() {
  const panel = document.querySelector<HTMLElement>("#myQuestions");
  if (!learnerToken || !panel || panel.dataset.complete || document.hidden)
    return;
  const version = ++myQuestionsVersion;
  try {
    const items = await request<
      { question: string; answered: number; reply: string | null }[]
    >("/api/my-questions/" + encodeURIComponent(learnerToken));
    if (!panel.isConnected || version !== myQuestionsVersion) return;
    const html = items
      .map(
        (q) =>
          `<article class="live-question"><p>${esc(q.question)}</p><p>${q.reply ? "Presenter: " + esc(q.reply) : q.answered ? "Answered live" : "Awaiting answer"}</p></article>`,
      )
      .join("");
    if (panel.dataset.rendered !== html) {
      panel.innerHTML = html;
      panel.dataset.rendered = html;
    }
    if (items.every((q) => q.answered)) panel.dataset.complete = "1";
  } catch {
    if (panel.isConnected && !panel.dataset.rendered)
      panel.textContent = "Could not load your questions. Retrying…";
  }
}
window.setInterval(refreshMyQuestions, 5000);
let queueVersion = 0;
async function refreshQuestions() {
  const panel = document.querySelector<HTMLElement>("#liveQueue");
  if (!panel || document.hidden) return;
  const version = ++queueVersion;
  try {
    const items = await request<
      { id: string; question: string; answered: boolean; reply?: string }[]
    >("/api/questions/" + courseId);
    if (!panel.isConnected || version !== queueVersion) return;
    const html = items.length
      ? items
          .map(
            (q) =>
              `<article class="live-question"><p>${esc(q.question)}</p>${q.answered ? `<small>${q.reply ? "Replied: " + esc(q.reply) : "Answered live"}</small>` : button("Mark answered live", "answered", "", `data-id="${esc(q.id)}"`)} </article>`,
          )
          .join("")
      : "<p>No questions yet.</p>";
    if (panel.dataset.rendered !== html) {
      panel.innerHTML = html;
      panel.dataset.rendered = html;
    }
  } catch (error) {
    if (panel.isConnected && version === queueVersion) {
      panel.textContent = errorMessage(error);
      delete panel.dataset.rendered;
    }
  }
}
window.setInterval(refreshQuestions, 5000);
function overview() {
  const s = course.stage,
    stage = steps[s],
    n = course.people.length,
    paid = course.people.filter((p) => p.paid).length,
    ev = course.people.filter((p) => p.evaluated).length,
    recorded = course.people.filter((p) => p.minutes !== null).length,
    issued = n;
  const subtitles = [
    "Set up joining and payment details, then review the course roster.",
    "Preview the broadcast and review incoming questions.",
    "Review the Zoom report while participants complete the course evaluation.",
    "Certificates are released to the enrolled roster.",
  ];
  let h = `<section class="stagework"><h2>${stage.title}</h2><p class="muted">${subtitles[s]}</p>${summary(
    s < 2
      ? [
          [n, "Enrolled"],
          [paid, "Paid"],
          [n - paid, "Awaiting payment"],
        ]
      : [
          [n, "Enrolled"],
          [recorded, "Attendance recorded"],
          s === 3
            ? [issued, "Certificates released"]
            : [ev, "Evaluations received"],
        ],
  )}<div class="actions">${s === 0 && !fileDemo ? button("Create registration link", "enrolmentLink") : ""}</div></section>`;
  if (!s)
    h += `<section class="section"><h2>Enrolment roster</h2>${table(
      ["Participant", "Payment"],
      course.people
        .slice(0, 8)
        .map(
          (p) =>
            `<tr><td>${personCell(p)}</td><td>${p.paid ? "Paid" : "Awaiting payment"}</td></tr>`,
        ),
    )}</section>`;
  if (s === 1 && !fileDemo)
    h +=
      `<a class="button" href="/classroom#course=${encodeURIComponent(courseId)}" target="_blank" rel="noopener">Open presenter classroom</a>` +
      '<section class="section"><h2>Participant questions</h2><div id="liveQueue" aria-live="polite">Loading questions…</div></section>';
  if (stage.next)
    h += `<div class="next">${button(stage.next, "advance", "primary")}</div>`;
  return h;
}
document.addEventListener("input", (event) => {
  const el = event.target;
  if (
    el instanceof HTMLInputElement &&
    el.name === "duration" &&
    el.form?.id === "setup"
  ) {
    const hours = el.form.elements.namedItem("creditHours") as HTMLInputElement;
    hours.placeholder = String(Number((el.valueAsNumber / 60).toFixed(4)));
  }
});
function setup() {
  const codeHint = fileDemo
    ? "Enter a course code."
    : course.providerCode
      ? "Leave blank to generate a code on save."
      : 'To generate a course code, add a provider code in <a href="/workspace/settings">Organisation settings</a>.';
  return `<form id="setup" class="formcard">
    <h2>Course details</h2>
    <label>Course title<input name="course" maxlength="160" value="${esc(course.course)}" required></label>
    <label>Course code<input name="courseCode" maxlength="160" value="${esc(course.courseCode)}" aria-describedby="courseCodeHint"></label>
    <p class="small" id="courseCodeHint">${codeHint}</p>
    <label>Course description for the registration page<textarea maxlength="4000" name="description">${esc(course.description)}</textarea></label>
    <label>Start date and time (Hong Kong)<input type="datetime-local" name="date" value="${esc(course.date)}" required></label>
    <label>Duration in minutes<input type="number" name="duration" min="1" max="1440" value="${course.duration}" required></label>
    <label>Creditable CNE hours<input type="number" step="any" min="0" name="creditHours" placeholder="${Number((course.duration / 60).toFixed(4))}" value="${course.creditHours ?? ""}"></label>
    <p class="small">Leave blank to use the full duration. Enter teaching hours to exclude breaks. One hour earns one point.</p>
    <label>Zoom meeting link<input type="url" name="zoom" value="${esc(course.zoom)}" placeholder="https://…zoom.us/j/…"></label>
    <label>Payment instructions<textarea name="instructions" maxlength="4000">${esc(course.instructions)}</textarea></label>
    <button class="primary">Save changes</button>
  </form>`;
}
const upload = (label: string, kind: string) =>
  `<label class="upload">${label}<input class="fileinput" type="file" accept=".csv,text/csv" data-file="${kind}"></label>`;
function rosterRows() {
  const filtered = course.people.filter((p) =>
    normalize(p.name + " " + p.email).includes(normalize(rosterFilter)),
  );
  const rows = filtered.slice(rosterPage * size, (rosterPage + 1) * size);
  return (
    table(
      ["Participant", "Payment", "Individual webinar link"],
      rows.map(
        (p) =>
          `<tr><td>${personCell(p)}</td><td>${button(p.paid ? "Paid" : "Awaiting payment", "paid", "", `data-email="${esc(p.email)}" aria-label="Change payment status for ${esc(p.name)}"`)}</td><td>${!fileDemo ? button("Get webinar link", "participantLink", "", `data-email="${esc(p.email)}"`) : ""}</td></tr>`,
      ),
      "No participants match this search.",
    ) + pager(filtered.length, rosterPage, "roster")
  );
}
function participants() {
  return `<div class="bar"><h2>Course roster <span class="count">${course.people.length}</span></h2><div class="actions">${button("Add participant", "add")}${upload("Import roster CSV", "people")}${button("Export roster", "rosterExport")}</div></div><p class="muted small">Import name and email columns. Select a payment status to update it.</p><label>Search participants<input id="search" value="${esc(rosterFilter)}" placeholder="Name or email"></label><div id="rosterRows">${rosterRows()}</div>`;
}
function attendance() {
  const people = course.people,
    recorded = people.filter((p) => p.minutes !== null).length;
  const latest = course.report
    ? `<p class="small">Last import <b>${esc(course.report.file)}</b> · ${course.report.matched} roster records updated · ${course.report.skipped} report rows excluded · ${esc(new Date(course.report.at).toLocaleString("en-GB", { timeZone: "Asia/Hong_Kong" }))} HKT</p>`
    : "";
  const rows = people
    .slice(reviewPage * size, (reviewPage + 1) * size)
    .map(
      (p) =>
        `<tr><td>${personCell(p)}</td><td>${p.minutes === null ? "Unrecorded" : p.minutes + " min"}<span class="sub">${esc(p.attendanceSource || "")}</span></td><td>${button("Edit minutes", "minutes", "", `data-email="${esc(p.email)}"`)}</td></tr>`,
    );
  return `<section class="section"><div class="bar"><h2>Zoom attendance report</h2><div class="actions">${upload("Choose Zoom CSV", "zoom")}${button("Try a sample report", "sampleReport")}</div></div><p class="muted">Match emails against the roster. Review missing emails and overlapping or repeated connections before saving minutes.</p>${reportError ? `<p class="message" role="alert">${esc(reportError)}</p>` : ""}${latest}${report ? reportView(report) : ""}</section><section class="section"><div class="bar"><h2>Roster attendance</h2>${button("Export attendance", "attendanceExport")}</div>${summary(
    [
      [people.length, "Enrolled"],
      [recorded, "Attendance recorded"],
      [people.length - recorded, "Unrecorded"],
    ],
  )}${table(["Participant", "Attendance", "Review"], rows)}${pager(people.length, reviewPage, "review")}</section>`;
}
function reportView(report: ReportPreview) {
  const { matched, pending, skipped } = reconcile(
      report.rows,
      report.overrides,
    ),
    needs = matched.filter((m) => m.issue);
  reportPage = Math.min(
    reportPage,
    Math.max(0, Math.ceil(pending.length / size) - 1),
  );
  matchPage = Math.min(
    matchPage,
    Math.max(0, Math.ceil(matched.length / size) - 1),
  );
  const options = `<datalist id="rosterEmails">${course.people.map((p) => `<option value="${esc(p.email)}">${esc(p.name)}</option>`).join("")}</datalist>`;
  const pendingRows = pending
    .slice(reportPage * size, (reportPage + 1) * size)
    .map(
      (r) =>
        `<tr><td><b>${esc(r.name || "Unnamed attendee")}</b><span class="sub">${esc(r.email || "No email supplied")} · Entry ${r.row}</span></td><td>${esc(r.issue || rowEvidence(r))}</td><td><form data-assign="${r.row}" class="group"><input name="email" list="rosterEmails" aria-label="Roster email for entry ${r.row}" placeholder="Choose roster email" required><button>Match</button>${button("Exclude", "exclude", "linklike", `data-row="${r.row}"`)}</form></td></tr>`,
    );
  const roster = new Map(course.people.map((p) => [p.email, p]));
  const matchedRows = matched
    .slice(matchPage * size, (matchPage + 1) * size)
    .map(
      (m) =>
        `<tr><td>${personCell(roster.get(m.email)!)}</td><td>${m.issue ? `<span class="message">Needs review</span><span class="sub">${esc(m.issue)}</span>` : `${m.minutes} min<span class="sub">${m.manual ? "Provider adjustment" : m.rows.length > 1 ? "Combined connection time" : "From report"}</span>`}${button("Review minutes", "override", "linklike", `data-email="${esc(m.email)}"`)}</td><td><details><summary>${m.rows.length} ${m.rows.length === 1 ? "entry" : "entries"}</summary><ul class="reviewsource">${m.rows.map((r) => `<li>${esc(r.name || r.email)} · ${esc(rowEvidence(r))} ${button("Unmatch", "unmatch", "linklike", `data-row="${r.row}"`)}</li>`).join("")}</ul></details></td></tr>`,
    );
  const ready = matched.length && !pending.length && !needs.length;
  return `<div class="card"><div class="bar"><h3>Review import · ${esc(report.file)}</h3>${button("Discard preview", "discard", "linklike")}</div>${summary(
    [
      [report.rows.length, "Report entries"],
      [matched.length, "Participants matched"],
      [pending.length + needs.length, "Items to review"],
    ],
  )}${options}${pending.length ? `<h3>Match or exclude attendees</h3><p class="small muted">Enter a roster email to assign a row. Exclude hosts or attendees who are outside this course.</p>${table(["Zoom attendee", "Reported attendance", "Roster match"], pendingRows)}${pager(pending.length, reportPage, "pending")}` : ""}<h3>Matched participants</h3>${table(["Participant", "Proposed minutes", "Zoom entries"], matchedRows, "No report entries are matched yet.")}${pager(matched.length, matchPage, "matched")}<p class="small">${skipped.length} entries excluded. ${skipped.length ? button("Restore excluded entries", "restore", "linklike") : ""}</p><p class="small muted">Applying the report replaces minutes for the matched participants. Other roster records keep their saved values. Timed reconnects count once during overlapping periods. Repeated duration-only entries need a provider decision.</p>${button("Apply attendance to roster", "apply", "primary", ready ? "" : "disabled")}</div>`;
}
function rowEvidence(r: ReportRow) {
  if (r.start || r.end)
    return `${r.start || "?"} – ${r.end || "?"}${r.minutes === null ? "" : ` (${r.minutes} min reported)`}`;
  return r.minutes === null
    ? "No usable duration"
    : `${r.minutes} min reported`;
}
function evaluations() {
  const ev = course.people.filter((p) => p.evaluated).length,
    n = course.people.length;
  return `${summary([
    [ev, "Responses"],
    [n - ev, "Awaiting response"],
    [n ? Math.round((ev / n) * 100) + "%" : "0%", "Completion"],
  ])}<div class="bar"><h2>Evaluation completion</h2><div class="actions">${button("Export completion status", "evalExport")}</div></div><p class="muted small">The pilot provider still needs to confirm the questions and anonymity arrangements. Responses are linked to the participant record.</p>${table(
    ["Participant", "Evaluation"],
    course.people
      .slice(reviewPage * size, (reviewPage + 1) * size)
      .map(
        (p) =>
          `<tr><td>${personCell(p)}</td><td>${p.evaluated ? "Completed" : "Awaiting response"}</td></tr>`,
      ),
  )}${pager(n, reviewPage, "review")}`;
}
function certificates() {
  return `<div class="notice">Certificates are pre-approved for every enrolled participant. The participant’s professional profile supplies their printed name and registration numbers.</div><h2>Participant certificates</h2>${table(
    ["Participant", "Attendance", "Evaluation", "Certificate"],
    course.people
      .slice(reviewPage * size, (reviewPage + 1) * size)
      .map(
        (p) =>
          `<tr><td>${personCell(p)}</td><td>${p.minutes === null ? "Unrecorded" : `${p.minutes} min`}</td><td>${p.evaluated ? "Completed" : "Pending"}</td><td>${button("View certificate", "showCopy", "", `data-email="${esc(p.email)}"`)}</td></tr>`,
      ),
  )}${pager(course.people.length, reviewPage, "review")}`;
}
function participantScreen() {
  const who = course.people.find((p) => p.email === viewer);
  if (learnerToken && who && page === "register")
    return `<section class="formcard"><h2>You're registered</h2><p>${esc(who.name)} · ${esc(who.email)}</p><p>Payment status · ${who.paid ? "Paid" : "Awaiting payment"}</p><div class="notice">${esc(course.instructions)}</div></section>`;
  if (learnerToken && !who && page !== "register")
    return `<p>Enrolment has closed. If you registered, open this link with the account that uses your registered email address.</p>`;
  if (page === "register")
    return `<form id="registration" class="formcard"><h2>Register for this course</h2><label>Full name for your certificate<input required maxlength="160" name="name" autocomplete="name"></label><label>Email address<input type="email" required maxlength="254" name="email" autocomplete="email" ${learnerToken ? `readonly value="${esc(viewer)}"` : ""}></label><label>Professional category<select name="category"><option>Registered nurse</option><option>Enrolled nurse</option><option>Other</option></select></label><div class="notice">${esc(course.instructions)}</div><button class="primary">Register</button></form>`;
  if (page === "live")
    return `<div class="public"><h2>The teaching session is live</h2>${learnerToken ? button("Join classroom", "classroom") : ""}${validPlayer(course.streamPlayer) ? `<iframe class="stream-player" src="${esc(course.streamPlayer)}" title="Live course broadcast" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe>` : ""}${course.zoom ? `<a class="button" href="${esc(course.zoom)}" target="_blank" rel="noopener noreferrer">Join on Zoom</a>` : course.streamPlayer ? "" : ""}<p class="muted">The evaluation opens when the provider ends the session.</p></div>${learnerToken ? `<form id="liveQuestion" class="formcard"><label>Ask the presenter a question<textarea name="question" required maxlength="600"></textarea></label><button class="primary">Send question</button><p role="status"></p></form><section id="myQuestions" aria-label="Your questions and replies" aria-live="polite"></section>` : ""}`;
  if (!who)
    return `<p class="empty">This course has no participant records to preview.</p>`;
  if (page === "evaluation")
    return who.evaluated
      ? `<div class="card"><h2>Thank you for your feedback</h2><p>The evaluation for ${esc(who.name)} has been recorded.</p></div>`
      : `<form id="evaluationForm" class="formcard"><h2>How was the course?</h2><p class="muted small">Draft questions · 1 strongly disagree, 5 strongly agree. Responses are linked to your registration.</p>${questions.map((q, i) => `<fieldset style="border:0;padding:12px 0"><legend>${q}</legend><div class="ratings">${[1, 2, 3, 4, 5].map((v) => `<label>${v}<input type="radio" name="q${i}" value="${v}" required></label>`).join("")}</div></fieldset>`).join("")}<label>What could be improved? (optional)<textarea name="feedback" maxlength="1000"></textarea></label><button class="primary">Submit feedback</button></form>`;
  if (!who.numbers?.length || !course.issueDate || !course.courseCode)
    return "<p>The certificate will be available once the participant profile and course certificate details are complete.</p>";
  const from = new Date(course.date + "+08:00"),
    to = new Date(from.getTime() + course.duration * 60000);
  const format = (date: Date, opts: Intl.DateTimeFormatOptions) =>
    date.toLocaleString("en-GB", { ...opts, timeZone: "Asia/Hong_Kong" });
  const day = (d: Date) =>
    format(d, { day: "2-digit", month: "short", year: "numeric" });
  const time = (d: Date) =>
    format(d, { hour: "2-digit", minute: "2-digit", hour12: false });
  const hours = Number((course.creditHours ?? course.duration / 60).toFixed(4));
  return `<div class="public"><section class="certificate annex"><h2 class="cert-title">Certificate of Attendance</h2><p>This is to certify that</p><strong class="name">${esc(who.name)}</strong><p>NCHK registration / enrolment number(s) · ${esc(who.numbers.join(", "))}</p><p>has attended</p><h3>${esc(course.course)}</h3><p>Course code · ${esc(course.courseCode)}</p><p>organised by</p><h3>${esc(course.providerName)}</h3><p>held on</p><p>${day(from)} · ${time(from)} to ${day(from) !== day(to) ? day(to) + " " : ""}${time(to)} HKT</p><div class="cert-sign"><div>${esc(course.officer)}<br>${esc(course.position)}<br>${esc(course.providerName)}</div><div>CNE · ${hours} points / ${hours} hours<br>Date of issue · ${day(new Date(course.issueDate + "T12:00:00+08:00"))}</div></div></section><p>${button("Print certificate", "print")}</p></div>`;
}
function dialog(
  title: string,
  body: string,
  action: string,
  callback: DialogAction,
) {
  $("#dialogtitle").textContent = title;
  $("#dialogbody").innerHTML = body;
  $("#dialogaction").textContent = action;
  modalAction = callback;
  delete $<HTMLFormElement>("#dialogform").dataset.courseId;
  $<HTMLDialogElement>("#dialog").showModal();
}
function exportCsv(filename: string, rows: unknown[][]) {
  const cell = (v: unknown) => {
    let s = String(v ?? "");
    if (/^\s*[=+@-]|^[\r\n\t]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const url = URL.createObjectURL(
    new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function openReport(text: string, file: string) {
  try {
    const rows = readReport(text, course.people);
    report = { file, rows, overrides: new Map() };
    reportError = "";
    reportPage = matchPage = 0;
  } catch (e) {
    report = null;
    reportError = errorMessage(e);
  }
  render();
}
function reviewMinutes(email: string, preview: boolean) {
  const p = course.people.find((p) => p.email === email);
  if (!p) return;
  const draft = preview ? report : null;
  const m = draft
    ? reconcile(draft.rows, draft.overrides).matched.find(
        (m) => m.email === email,
      )
    : null;
  dialog(
    "Review attendance minutes",
    `<p>${personCell(p)}</p>${m ? `<ul>${m.rows.map((r) => `<li>${esc(rowEvidence(r))}</li>`).join("")}</ul>` : ""}<label>Reviewed minutes<input name="minutes" type="number" step="1" min="0" max="10080" value="${m?.minutes ?? (preview ? "" : (p.minutes ?? ""))}" required></label>`,
    preview ? "Use reviewed minutes" : "Save minutes",
    async (f) => {
      const value = Number(f.get("minutes"));
      if (draft) {
        draft.overrides.set(email, value);
        render();
        return true;
      }
      return save((c) => {
        const row = c.people.find((x) => x.email === email)!;
        row.minutes = value;
        row.attendanceSource = "Provider adjustment";
      }, "Attendance saved.");
    },
  );
}
async function importRoster(text: string) {
  const rows = parseCsv(text),
    header = (rows.shift() || []).map(normalize),
    ni = header.indexOf("name"),
    ei = header.indexOf("email");
  if (ni < 0 || ei < 0)
    throw Error("Include name and email columns in the roster CSV.");
  const seen = new Set(course.people.map((p) => normalize(p.email))),
    people: Participant[] = [];
  let invalid = 0,
    duplicates = 0;
  for (const r of rows) {
    const name = (r[ni] || "").trim(),
      email = normalize(r[ei]);
    if (!name || name.length > 160 || !emailOK(email)) {
      invalid++;
      continue;
    }
    if (seen.has(email)) {
      duplicates++;
      continue;
    }
    seen.add(email);
    people.push(newPerson(name, email));
  }
  if (course.people.length + people.length > 2000)
    throw Error("This course supports up to 2,000 roster records.");
  dialog(
    "Review roster import",
    `<p>${people.length} new participants · ${duplicates} duplicates · ${invalid} invalid rows.</p><p>New participants start as awaiting payment.</p>`,
    people.length ? "Import participants" : "Close",
    () =>
      people.length
        ? save((c) => c.people.push(...people), "Roster import saved.")
        : true,
  );
}
async function handleAction(el: HTMLElement) {
  const act = el.dataset.act,
    email = el.dataset.email ?? "",
    p = course?.people.find((p) => p.email === email);
  if (act === "reload") {
    location.reload();
    return;
  }
  if (working || !course) return;
  if (act === "classroom") {
    const frame = document.createElement("iframe");
    frame.title = "CNE live classroom";
    frame.allow = "camera; microphone; display-capture; fullscreen; autoplay";
    frame.className = "classroom-frame";
    frame.src =
      "/classroom#" +
      new URLSearchParams(
        learnerToken ? { join: learnerToken } : { course: courseId },
      );
    el.replaceWith(frame);
    return;
  }
  if (learnerToken && act !== "print") return;
  switch (act) {
    case "answered":
      try {
        await request("/api/questions/" + courseId, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: el.dataset.id }),
        });
        await refreshQuestions();
      } catch (error) {
        toast(errorMessage(error));
      }
      break;
    case "enrolmentLink":
    case "participantLink": {
      const enrolment = act === "enrolmentLink";
      if (!rev && !(await save(() => {}))) break;
      setBusy(true);
      try {
        const { path } = await request<{ path: string }>(
          (enrolment ? "/api/enrolment-links/" : "/api/links/") + courseId,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          },
        );
        const url = new URL(path, location.origin).href;
        dialog(
          enrolment ? "Course registration link" : "Individual webinar link",
          `<p>${enrolment ? "Share this link so learners can enrol while registration is open." : "Send this webinar link only to " + esc(email) + ". They must sign in with that address."}</p><label>${enrolment ? "Registration link" : "Webinar link"}<input id="participantURL" value="${esc(url)}" readonly></label>`,
          "Copy link",
          async () => {
            try {
              await navigator.clipboard.writeText(url);
              toast("Course link copied.");
              return true;
            } catch {
              $<HTMLInputElement>("#participantURL").select();
              toast("Copy the selected course link.");
              return false;
            }
          },
        );
      } catch (e) {
        toast(errorMessage(e));
      } finally {
        setBusy(false);
      }
      break;
    }
    case "go":
      reviewPage = 0;
      go(el.dataset.page ?? "overview");
      break;

    case "advance": {
      const stage = steps[course.stage];
      if (!stage.next) break;
      dialog(
        stage.next,
        `<p>This moves the course to <b>${steps[course.stage + 1].title}</b>. The current stage closes.</p>${report ? "<p>Your pending attendance import has not been applied.</p>" : ""}`,
        "Confirm stage change",
        () =>
          save(
            (c) => c.stage++,
            "Course stage saved.",
            () => {
              report = null;
              reviewPage = 0;
              go("overview");
            },
          ),
      );
      break;
    }
    case "add":
      dialog(
        "Add participant",
        '<label>Full name for certificate<input name="name" maxlength="160" required></label><label>Email address<input name="email" type="email" maxlength="254" required></label>',
        "Add to roster",
        (f) => addPerson(f, false),
      );
      break;
    case "paid":
      await save((c) => {
        const person = c.people.find((p) => p.email === email)!;
        person.paid = !person.paid;
      }, "Payment status saved.");
      break;
    case "rosterExport":
      exportCsv("participants.csv", [
        ["name", "email", "payment"],
        ...course.people.map((p) => [
          p.name,
          p.email,
          p.paid ? "Paid" : "Awaiting payment",
        ]),
      ]);
      break;
    case "attendanceExport":
      exportCsv("attendance.csv", [
        ["name", "email", "minutes attended", "source"],
        ...course.people.map((p) => [
          p.name,
          p.email,
          p.minutes,
          p.attendanceSource,
        ]),
      ]);
      break;
    case "evalExport":
      exportCsv("evaluation-status.csv", [
        ["name", "email", "evaluation completed"],
        ...course.people.map((p) => [p.name, p.email, p.evaluated]),
      ]);
      break;
    case "sampleReport":
      openReport(
        "Name (original name),User Email,Join Time,Leave Time,Duration (Minutes)\nAlex Chan,alex@example.test,2027-01-23 19:00:00,2027-01-23 19:50:00,50\nAlex Chan,alex@example.test,2027-01-23 19:45:00,2027-01-23 20:00:00,15\nJamie Wong,jamie@example.test,,,90\nS. Lee,,,,75",
        "Sample Zoom report",
      );
      break;
    case "discard":
      report = null;
      reportError = "";
      render();
      break;
    case "exclude":
    case "unmatch": {
      if (!report) break;
      const r = report.rows[Number(el.dataset.row) - 1];
      report.overrides.delete(r.target);
      r.target = "";
      r.skip = act === "exclude";
      render();
      break;
    }
    case "restore":
      report?.rows.forEach((r) => {
        r.skip = false;
      });
      render();
      break;
    case "minutes":
    case "override":
      reviewMinutes(email, act === "override");
      break;
    case "apply": {
      if (!report) break;
      const filename = report.file;
      const { matched, pending, skipped } = reconcile(
        report.rows,
        report.overrides,
      );
      if (pending.length || !matched.length || matched.some((m) => m.issue))
        break;
      dialog(
        "Apply attendance report",
        `<p>Save attendance for ${matched.length} participants from <b>${esc(report.file)}</b>? ${skipped.length} report entries will be excluded.</p>`,
        "Apply report",
        () =>
          save(
            (c) => {
              const byEmail = new Map(matched.map((m) => [m.email, m]));
              for (const p of c.people) {
                const m = byEmail.get(p.email);
                if (m) {
                  p.minutes = m.minutes;
                  p.attendanceSource =
                    (m.manual ? "Reviewed Zoom minutes" : "Zoom report") +
                    ` · ${m.rows.length} ${m.rows.length === 1 ? "entry" : "entries"}`;
                }
              }
              c.report = {
                file: filename,
                at: new Date().toISOString(),
                matched: matched.length,
                skipped: skipped.length,
              };
            },
            "Attendance saved.",
            () => {
              report = null;
              render();
            },
          ),
      );
      break;
    }
    case "showCopy":
      viewer = email;
      go("certificate");
      break;
    case "print":
      window.print();
      break;
    case "paginate": {
      const n = Number(el.dataset.to);
      switch (el.dataset.key) {
        case "roster":
          rosterPage = n;
          break;
        case "pending":
          reportPage = n;
          break;
        case "matched":
          matchPage = n;
          break;
        case "review":
          reviewPage = n;
          break;
      }
      render();
      break;
    }
  }
}
function addPerson(f: FormData, participant: boolean) {
  const name = String(f.get("name")).trim(),
    email = normalize(f.get("email"));
  if (!name || !emailOK(email)) {
    toast("Enter a certificate name and valid email address.");
    return false;
  }
  if (course.people.some((p) => normalize(p.email) === email)) {
    toast("This email is already registered.");
    return false;
  }
  if (course.people.length >= 2000) {
    toast("This roster is full.");
    return false;
  }
  return save(
    (c) => {
      const p = newPerson(name, email);
      if (participant) p.category = String(f.get("category"));
      c.people.push(p);
    },
    participant
      ? "Registration received. The provider will check your payment."
      : "Participant added.",
    () => {
      if (participant) viewer = email;
      render();
      if (participant)
        $("#registration").innerHTML =
          `<h2>Registration received</h2><p>${esc(name)} has been added to the course roster. The provider will check your payment.</p><p>${esc(course.instructions)}</p>`;
    },
  );
}
$("#main").addEventListener("click", (e) => {
  const button =
    e.target instanceof Element
      ? e.target.closest<HTMLElement>("[data-act]")
      : null;
  if (button) handleAction(button);
});
$("#main").addEventListener("input", (e) => {
  if (e.target instanceof HTMLInputElement && e.target.id === "search") {
    rosterFilter = e.target.value;
    rosterPage = 0;
    $("#rosterRows").innerHTML = rosterRows();
  }
});
$("#main").addEventListener("change", async (e) => {
  if (e.target instanceof HTMLSelectElement && e.target.id === "viewer") {
    viewer = e.target.value;
    render();
    return;
  }
  if (!(e.target instanceof HTMLInputElement)) return;
  const input = e.target;
  const kind = input.dataset.file,
    file = input.files?.[0];
  if (!kind || !file) return;
  const epoch = courseEpoch;
  try {
    if (file.size > 8 * 1024 * 1024)
      throw Error("Choose a CSV smaller than 8 MB.");
    const data = await file.text();
    if (epoch !== courseEpoch) return;
    if (kind === "zoom") openReport(data, file.name);
    else await importRoster(data);
  } catch (err) {
    if (kind === "zoom") {
      reportError = errorMessage(err);
      render();
    } else toast(errorMessage(err));
  } finally {
    input.value = "";
  }
});
$("#main").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (working) return;
  const form = e.target;
  if (!(form instanceof HTMLFormElement)) return;
  const f = new FormData(form);
  if (learnerToken) {
    if (form.id === "liveQuestion") {
      const question = String(f.get("question") || "").trim();
      const status = form.querySelector("p")!;
      if (!question) {
        status.textContent = "Enter a question first.";
        return;
      }
      const submit = form.querySelector("button")!;
      if (submit.disabled) return;
      submit.disabled = true;
      if (form.dataset.previous !== question)
        form.dataset.id = crypto.randomUUID();
      form.dataset.previous = question;
      try {
        await request("/api/join/" + encodeURIComponent(learnerToken), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "ask",
            id: form.dataset.id,
            question,
          }),
        });
        if (form.querySelector("textarea")!.value.trim() === question)
          form.reset();
        delete form.dataset.previous;
        const panel = document.querySelector<HTMLElement>("#myQuestions");
        if (panel) delete panel.dataset.complete;
        void refreshMyQuestions();
        status.textContent = "Your question was sent to the presenter.";
      } catch (error) {
        status.textContent = errorMessage(error);
      } finally {
        submit.disabled = false;
      }
      return;
    }
    if (form.id !== "registration" && form.id !== "evaluationForm") return;
    await loadLearner({
      ...formValues(f),
      action: form.id === "registration" ? "register" : "evaluate",
    });
    return;
  }
  if (form.dataset.assign && report) {
    const r = report.rows[Number(form.dataset.assign) - 1],
      p = course.people.find(
        (x) => normalize(x.email) === normalize(f.get("email")),
      );
    if (!p) return toast("Choose an email from this course roster.");
    r.target = p.email;
    report.overrides.delete(p.email);
    render();
    return;
  }
  if (form.id === "setup") {
    const title = String(f.get("course")).trim(),
      zoom = String(f.get("zoom")).trim();
    if (Number(f.get("creditHours")) > Number(f.get("duration")) / 60)
      return toast("Creditable hours cannot exceed the course duration.");
    if (!title) return toast("Enter a course title.");
    if (zoom) {
      try {
        const u = new URL(zoom);
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          u.port ||
          !/(^|\.)(zoom\.us|zoom\.com|zoomgov\.com)$/i.test(u.hostname)
        )
          throw Error();
      } catch {
        return toast("Enter an HTTPS meeting link on a Zoom domain.");
      }
    }
    await save(
      (c) =>
        Object.assign(c, {
          course: title,
          description: String(f.get("description") || "").trim(),
          courseCode: String(f.get("courseCode")).trim(),
          creditHours: f.get("creditHours")
            ? Number(f.get("creditHours"))
            : undefined,
          date: String(f.get("date")),
          duration: Number(f.get("duration")),
          instructions: String(f.get("instructions")),
          zoom,
        }),
      "Course details saved.",
    );
  } else if (form.id === "registration") await addPerson(f, true);
  else if (form.id === "evaluationForm")
    await save((c) => {
      const p = c.people.find((p) => p.email === viewer)!;
      p.evaluated = true;
      p.response = formValues(f);
    }, "Evaluation saved.");
});
$<HTMLFormElement>("#dialogform").onsubmit = async (e) => {
  e.preventDefault();
  if (working) return;
  const ok = await modalAction(new FormData($<HTMLFormElement>("#dialogform")));
  if (ok && $<HTMLDialogElement>("#dialog").open)
    $<HTMLDialogElement>("#dialog").close();
};
$("#cancel").onclick = () => $<HTMLDialogElement>("#dialog").close();
function createCourse() {
  return dialog(
    "Create a course",
    '<label>Course title<input name="title" maxlength="160" required autofocus></label><p class="muted small">The course starts in enrolment with an empty roster.</p>',
    "Create course",
    async (f) => {
      const title = String(f.get("title")).trim();
      if (!title) {
        toast("Enter a course title.");
        return false;
      }
      const id = ($<HTMLFormElement>("#dialogform").dataset.courseId ||=
          crypto.randomUUID()),
        data = initialCourse(title);
      setBusy(true);
      try {
        try {
          await putCourse(id, 0, data);
        } catch (e) {
          const existing = await getCourse(id);
          if (!existing || existing.course.course !== title) throw e;
        }
        catalog.push({ id, title });
        await loadCourse(id, "setup");
        return true;
      } catch (e) {
        toast(errorMessage(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
  );
}
window.addEventListener("popstate", () => {
  if (working || learnerToken) return;
  const url = new URL(location.href),
    id = url.searchParams.get("course") || "sample";
  if (id !== courseId) loadCourse(id, location.hash.slice(1));
  else if (course) go(location.hash.slice(1), false);
});
async function loadLearner(submission?: Record<string, string>) {
  setBusy(true);
  try {
    let data = await request<LearnerView>(
      "/api/join/" + encodeURIComponent(learnerToken),
      submission
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(submission),
          }
        : {},
    );
    if (!data.person && !submission)
      data = await request<LearnerView>(
        "/api/join/" + encodeURIComponent(learnerToken),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "register" }),
        },
      );
    course = {
      ...data,
      people: data.person ? [{ ...data.person, minutes: null }] : [],
    };
    viewer = data.person?.email || data.email;

    page = steps[course.stage].participant;
    $("#courseStatus").textContent = "Participant";
    $("#main").innerHTML =
      `<a class="back-courses" href="/">Your courses</a><header class="head"><div><h1>${esc(course.course)}</h1><p class="metadata muted">${esc(dateLabel())} · ${course.duration} minutes</p></div><button id="refreshCourse">Refresh course</button></header>${timeline()}<div id="learnerError" class="message" role="alert" hidden></div>${participantScreen()}`;
    void refreshMyQuestions();
    $("#refreshCourse").onclick = () => loadLearner();
  } catch (e) {
    const box = document.querySelector<HTMLElement>("#learnerError");
    if (submission && box) {
      box.textContent = errorMessage(e);
      box.hidden = false;
      box.scrollIntoView({ block: "nearest" });
    } else fail(errorMessage(e));
  } finally {
    setBusy(false);
  }
}
async function learnerHome() {
  const main = $("#main");
  main.innerHTML =
    '<h1>Your courses</h1><section id="enrolledList" aria-live="polite">Loading courses…</section><form class="formcard" id="openEnrol"><label>Course registration link<input type="url" required name="link" placeholder="Paste the link from your organiser"></label><button>Open enrolment</button><p role="status"></p></form>';
  const form = $<HTMLFormElement>("#openEnrol");
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      const link = new URL(String(new FormData(form).get("link")));
      if (
        link.origin !== location.origin ||
        !/^\/enrol\/[a-f0-9-]{36}$/.test(link.pathname)
      )
        throw Error();
      location.assign(link.pathname);
    } catch {
      form.querySelector("p")!.textContent =
        "Enter a course enrolment link from this site.";
    }
  };
  let query = "",
    html = "";
  do {
    const data = await request<{
      items: { title: string; path: string; stage: number; date: string }[];
      next: Record<string, string> | null;
    }>("/api/my-courses" + query);
    html += data.items
      .map(
        (c) =>
          `<article class="course-item"><h2>${esc(c.title)}</h2><p>${esc(c.date.replace("T", " "))} HKT · ${esc(steps[c.stage].title)}</p><a href="${esc(c.path)}">${c.stage === 1 ? "Open individual webinar link" : "Open course"}</a></article>`,
      )
      .join("");
    query = data.next ? "?" + new URLSearchParams(data.next) : "";
  } while (query);
  $("#enrolledList").innerHTML =
    html || "<p>You have no enrolled courses yet.</p>";
}
async function registrationPage() {
  document.body.classList.add("learner");
  const main = $("#main"),
    endpoint = "/api/enrol/" + encodeURIComponent(location.pathname.slice(7));
  const d = await request<{
    title: string;
    date: string;
    duration: number;
    description?: string;
    provider?: string;
    code?: string;
    credits: number;
    open: boolean;
  }>(endpoint);
  const facts = [
    ["Date and time", d.date.replace("T", " ") + " HKT"],
    ["Duration", d.duration + " minutes"],
    ["CNE points", Number(d.credits.toFixed(4))],
    ...(d.provider ? [["Provider", d.provider]] : []),
    ...(d.code ? [["Course code", d.code]] : []),
  ];
  function show(message = "") {
    main.innerHTML = `<article class="registration-details"><h1>${esc(d.title)}</h1>${d.description ? `<p class="course-description">${esc(d.description)}</p>` : ""}<dl>${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${d.open ? '<button id="registerCourse" class="primary">Register for this course</button>' : "<p>Registration has closed.</p>"}<p role="status">${esc(message)}</p></article>`;
    const btn = main.querySelector<HTMLButtonElement>("#registerCourse");
    if (btn)
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          await requireAccount();
          const r = await request<{ path: string }>(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          location.assign(r.path);
        } catch (e) {
          show(errorMessage(e));
        }
      };
  }
  show();
}
async function start() {
  if (location.pathname.startsWith("/enrol/")) {
    await registrationPage();
    return;
  }
  try {
    await requireAccount();
  } catch (e) {
    fail(errorMessage(e));
    return;
  }
  if (location.pathname === "/workspace/accounts") {
    await workspaceAccounts();
    return;
  }
  if (!fileDemo && !workspacePage && !learnerToken) {
    document.body.classList.add("learner");
    $("aside").hidden = true;
    await learnerHome();
    return;
  }
  if (fileDemo) $("aside").hidden = false;
  if (learnerToken) {
    document.body.classList.add("learner");
    $("aside").hidden = true;
    await loadLearner();
    return;
  }
  try {
    if (!fileDemo) {
      const org = await request<Organisation>("/api/organisation");
      $("#orgName").textContent = org.name;
      document
        .querySelector(
          location.pathname === "/workspace/settings"
            ? '#orgnav a[href="/workspace/settings"]'
            : '#orgnav a[href="/workspace"]',
        )
        ?.setAttribute("aria-current", "page");
      if (location.pathname === "/workspace/settings") {
        $("#main").innerHTML = `<h1>Organisation settings</h1>
          <form class="formcard" id="organisationForm">
            <div class="form-columns">
              <label>Organisation name<input name="name" maxlength="160" required value="${esc(org.name)}"></label>
              <label>Provider code<input name="providerCode" pattern="[0-9]{3}" maxlength="3" inputmode="numeric" value="${esc(org.providerCode)}"></label>
            </div>
            <label>Delegated officer’s name<input name="officer" maxlength="160" value="${esc(org.officer)}"></label>
            <label>Delegated officer’s title or position<input name="position" maxlength="160" value="${esc(org.position)}"></label>
            <button class="primary">Save settings</button>
            <p role="status"></p>
          </form>`;
        const form = $<HTMLFormElement>("#organisationForm");
        form.onsubmit = async (event) => {
          event.preventDefault();
          try {
            const saved = await request<Organisation>("/api/organisation", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(formValues(new FormData(form))),
            });
            $("#orgName").textContent = saved.name;
            form.querySelector("p")!.textContent = "Settings saved.";
          } catch (e) {
            form.querySelector("p")!.textContent = errorMessage(e);
          }
        };
        return;
      }
    }
    if (fileDemo) catalog = [];
    else catalog = await request("/api/courses");
    const url = new URL(location.href);
    if (!fileDemo && !url.searchParams.has("course")) {
      $("#main").innerHTML =
        `<header class="bar"><h1>Courses</h1><button id="newCourse" class="primary">New course</button></header>${catalog.length ? catalog.map((c) => `<article class="course-item"><a href="/workspace?course=${encodeURIComponent(c.id)}">${esc(c.title)}</a></article>`).join("") : "<p>No courses yet. Create a course to open enrolment.</p>"}`;
      $("#newCourse").onclick = createCourse;
      return;
    }

    await loadCourse(
      url.searchParams.get("course") || "sample",
      url.hash.slice(1),
    );
  } catch (e) {
    fail(errorMessage(e));
  }
}
start().catch((e) => fail(errorMessage(e)));
