CREATE TABLE IF NOT EXISTS registration_claims (
  key TEXT PRIMARY KEY, account TEXT NOT NULL, profile TEXT
);
CREATE INDEX IF NOT EXISTS credentials_account ON registration_claims(account);
CREATE TABLE IF NOT EXISTS course_codes (
  provider TEXT NOT NULL, year TEXT NOT NULL, serial INTEGER NOT NULL,
  owner TEXT NOT NULL, course TEXT NOT NULL,
  PRIMARY KEY(provider,year,serial), UNIQUE(owner,course,provider,year)
);
