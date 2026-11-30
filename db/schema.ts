import {
  integer,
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
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.courseId] })],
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
