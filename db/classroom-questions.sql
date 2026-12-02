CREATE TABLE IF NOT EXISTS classroom_questions (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  course TEXT NOT NULL,
  asker TEXT NOT NULL,
  body TEXT NOT NULL,
  created INTEGER NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  reply TEXT
);
CREATE INDEX IF NOT EXISTS questions_by_course ON classroom_questions(owner, course, created);
CREATE INDEX IF NOT EXISTS questions_by_asker ON classroom_questions(owner, course, asker);
