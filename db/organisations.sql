CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  provider_code TEXT, officer TEXT, position TEXT
);
CREATE TABLE IF NOT EXISTS organisation_members (email_hash TEXT PRIMARY KEY, organisation_id TEXT NOT NULL REFERENCES organisations(id));
