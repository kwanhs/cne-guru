import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readReport, reconcile } from "../app/report.ts";

const csv = readFileSync(new URL("./fixtures/zoom-webinar.csv", import.meta.url), "utf8");
const roster = ["amy", "ben", "carol", "david", "host", "panelist"].map(
  (name) => ({ email: name + "@example.test" }),
);

test("Webinar sections use their own headers and only attending learners get matched", () => {
  const rows = readReport(csv, roster);
  const { matched, pending } = reconcile(rows);
  assert.deepEqual(matched.map(({ email, minutes, rows }) => [email, minutes, rows.length]), [
    ["amy@example.test", 120, 1],
    ["ben@example.test", 110, 2],
    ["carol@example.test", 30, 1],
  ]);
  assert.deepEqual(pending.map(({ name, minutes }) => [name, minutes]), [["Amy", 20]]);
  assert.equal(rows.length, 5);
});

test("Webinar attendee import accepts a duration-only header", () => {
  const csv = "Attendee Details\nEmail,Time in Session (minutes)\ncarol@example.test,30";
  assert.equal(reconcile(readReport(csv, roster)).matched[0].minutes, 30);
});

test("Other Attended without a recognizable header is reported", () => {
  assert.throws(
    () => readReport(csv.replace("Name,Time in Session (minutes)\nAmy,20", "Amy,20"), roster),
    /header.*other attended/i,
  );
});

test("explicit staff roles within an attendee table receive no credit", () => {
  const report = [
    "Attendee Details",
    "Email,Role,Time in Session (minutes)",
    "host@example.test,Host,120",
    "panelist@example.test,Panelist,120",
    "amy@example.test,Attendee,120",
  ].join("\n");
  assert.deepEqual(readReport(report, roster).map((row) => row.target), ["amy@example.test"]);
});
