import { sql } from "drizzle-orm";
import {
  integer,
  index,
  primaryKey,
  uniqueIndex,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
export const courses = sqliteTable(
  "courses",
  {
    ownerId: text("owner_id").notNull(),
    courseId: text("course_id").notNull(),
    title: text("title").notNull(),
    revision: integer("revision").notNull(),
    payload: text("payload").notNull(),
    courseCodeKey: text("course_code_key").generatedAlwaysAs(
      sql`nullif(lower(trim(json_extract(payload, '$.courseCode'))), '')`,
      { mode: "virtual" },
    ),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.courseId] }),
    uniqueIndex("courses_course_code").on(t.courseCodeKey),
  ],
);

export const participantLinks = sqliteTable(
  "participant_links",
  {
    token: text("token").primaryKey(),
    ownerId: text("owner_id").notNull(),
    courseId: text("course_id").notNull(),
  },
  (t) => [uniqueIndex("participant_link_course").on(t.ownerId, t.courseId)],
);

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  emailHash: text("email_hash").notNull().unique(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  salt: text("salt").notNull(),
  verified: integer("verified").notNull().default(0),
});
export const sessions = sqliteTable("sessions", {
  hash: text("hash").primaryKey(),
  accountId: text("account_id").notNull(),
  expires: integer("expires").notNull(),
});
export const authLimits = sqliteTable("auth_limits", {
  hash: text("hash").primaryKey(),
  attempts: integer("attempts").notNull(),
  expires: integer("expires").notNull(),
});

export const liveQuestions = sqliteTable(
  "live_questions",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    course: text("course").notNull(),
    body: text("body").notNull(),
    answered: integer("answered").notNull().default(0),
    created: integer("created").notNull(),
  },
  (t) => [index("live_questions_course").on(t.owner, t.course, t.created)],
);

export const classrooms = sqliteTable(
  "classrooms",
  {
    owner: text("owner").notNull(),
    course: text("course").notNull(),
    meeting: text("meeting"),
    lease: text("lease").notNull(),
    started: integer("started").notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.course] })],
);
