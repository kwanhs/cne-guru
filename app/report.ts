export interface ReportRow {
  row: number;
  name: string;
  email: string;
  start: string;
  end: string;
  interval: [number, number] | null;
  minutes: number | null;
  issue: string;
  target: string;
  skip: boolean;
}

export function parseCsv(text: string): string[][] {
  const rows = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === "," || ch === "\n" || ch === "\r") {
      row.push(field);
      field = "";
      closed = false;
      if (ch !== ",") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        if (row.some((c) => c.trim())) rows.push(row);
        row = [];
      }
    } else if (!field && !closed && ch === '"') quoted = true;
    else if (closed && !/\s/.test(ch))
      throw Error("Unexpected text after a quoted CSV field.");
    else field += ch;
  }
  if (quoted) throw Error("The CSV ends inside a quoted field.");
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const norm = (s: string) => (s || "").trim().toLowerCase();
const aliases = {
  name: [
    "name",
    "name (original name)",
    "participant name",
    "display name",
    "user name",
    "name (original name in zoom)",
  ],
  email: ["user email", "email", "email address", "participant email"],
  duration: [
    "duration (minutes)",
    "duration (min)",
    "total duration (minutes)",
    "duration (mins)",
    "minutes attended",
    "time in session (minutes)",
    "duration",
  ],
  attended: ["attended"],
  role: ["role", "participant role"],
  start: ["join time", "join date/time"],
  end: ["leave time", "leave date/time"],
};
function columns(row: string[]) {
  const names = row.map(norm);
  return Object.fromEntries(
    Object.entries(aliases).map(([k, labels]) => [
      k,
      names.findIndex((s) => labels.includes(s)),
    ]),
  );
}

// Resolve Zoom's US-style timestamp and ISO exports without using the browser's local timezone.
function time(value: string) {
  const v = value.trim();
  if (
    /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/i.test(
      v,
    )
  ) {
    const iso = v.replace(" ", "T");
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + "Z");
  }
  const m = v.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i,
  );
  if (!m) return NaN;
  const [, month, day, year, hourText, minute, second = "0", ampm] = m;
  let hour = Number(hourText);
  if (
    hour > 23 ||
    +minute > 59 ||
    +second > 59 ||
    (ampm && (hour < 1 || hour > 12))
  )
    return NaN;
  if (ampm) hour = (hour % 12) + (ampm.toUpperCase() === "PM" ? 12 : 0);
  const date = new Date(
    Date.UTC(+year, +month - 1, +day, hour, +minute, +second),
  );
  return date.getUTCMonth() === +month - 1 && date.getUTCDate() === +day
    ? date.getTime()
    : NaN;
}
export function readReport(
  text: string,
  people: { email: string }[],
): ReportRow[] {
  const rows = parseCsv(text);
  // A flat Meetings report can have metadata before its participant header.
  // Webinar reports have independent tables and column orders for each role.
  const sections = rows.flatMap((row, index) => {
    if (row.slice(1).some((cell) => cell.trim())) return [];
    const title = norm(row[0]).replace(/:$/, "");
    return /^(?:(?:host|panelist|panellist|attendee)s? details|other attended)$/.test(title)
      ? [{ title, index }]
      : [];
  });
  const tables = sections.length
    ? sections.flatMap(({ title, index }, i) =>
        /^(attendees? details|other attended)$/.test(title)
          ? [{ title, rows: rows.slice(index + 1, sections[i + 1]?.index) }]
          : [],
      )
    : [{ title: "participant report", rows }];
  const byEmail = new Map(people.map((p) => [norm(p.email), p.email]));
  const records: ReportRow[] = [];
  for (const { title, rows: table } of tables) {
    if (!table.length) continue;
    const header = table.findIndex((row) => {
      const h = columns(row);
      return (
        (h.name >= 0 || h.email >= 0) &&
        (h.duration >= 0 || (h.start >= 0 && h.end >= 0))
      );
    });
    if (header < 0 || (sections.length && header !== 0))
      throw Error(
        `Check the header in the Zoom ${title}. Include a name or email and either minutes or join and leave times.`,
      );
    const h = columns(table[header]);
    for (const row of table.slice(header + 1)) {
      const get = (k: keyof typeof aliases) => (row[h[k]] || "").trim();
      if (
        norm(get("attended")) === "no" ||
        /^(?:co[- ]?host|host|panell?ist)$/.test(norm(get("role")))
      ) continue;
      const name = get("name"),
        email = get("email"),
        start = get("start"),
        end = get("end"),
        duration = get("duration");
      const from = time(start),
        to = time(end);
      const interval: ReportRow["interval"] =
        Number.isFinite(from) &&
        Number.isFinite(to) &&
        to >= from &&
        to - from <= 7 * 86400000
          ? [from, to]
          : null;
      const minutes =
        /^\d+(?:\.\d+)?$/.test(duration) && +duration <= 10080 ? +duration : null;
      const issue =
        !name && !email
          ? "Missing name and email"
          : (start || end) && !interval
            ? "Check join and leave times"
            : !interval && minutes === null
              ? "Missing or invalid duration"
              : "";
      records.push({
        row: records.length + 1,
        name,
        email,
        start,
        end,
        interval,
        minutes,
        issue,
        target: byEmail.get(norm(email)) || "",
        skip: false,
      });
    }
  }
  if (!records.length || records.length > 30000)
    throw Error("Use a report with 1 to 30,000 attendance rows.");
  return records;
}
export function reconcile(
  records: ReportRow[],
  overrides = new Map<string, number>(),
) {
  const groups = new Map<string, ReportRow[]>(),
    pending = [],
    skipped = [];
  for (const r of records) {
    if (r.skip) {
      skipped.push(r);
      continue;
    }
    if (!r.target) {
      pending.push(r);
      continue;
    }
    if (!groups.has(r.target)) groups.set(r.target, []);
    groups.get(r.target)!.push(r);
  }
  const matched = [...groups].map(([email, rows]) => {
    let issue = "",
      minutes = null;
    const override = overrides.get(email);
    if (override !== undefined) minutes = override;
    else if (rows.some((r) => r.issue))
      issue = "Check the source rows and enter reviewed minutes";
    else if (
      rows.every(
        (r): r is ReportRow & { interval: [number, number] } =>
          r.interval !== null,
      )
    ) {
      const intervals = rows.map((r) => r.interval).sort((a, b) => a[0] - b[0]);
      let total = 0,
        [start, end] = intervals[0];
      for (const [from, to] of intervals.slice(1)) {
        if (from > end) {
          total += end - start;
          start = from;
        }
        end = Math.max(end, to);
      }
      minutes = Math.round((total + end - start) / 60000);
    } else if (rows.length === 1 && rows[0].minutes !== null)
      minutes = Math.round(rows[0].minutes);
    else issue = "Multiple entries without complete timestamps";
    if (minutes !== null && minutes > 10080) {
      minutes = null;
      issue = "Check total attendance time";
    }
    return { email, rows, minutes, issue, manual: override !== undefined };
  });
  return { matched, pending, skipped };
}
