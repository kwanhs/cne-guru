import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { build } from "./build.ts";
import { binding } from "./sqlite.ts";
await build();
const { default: worker }: typeof import("../worker/index.ts") = await import(
  new URL("../dist/server/index.js", import.meta.url).href
);
mkdirSync(".sites-runtime", { recursive: true });
const local = new DatabaseSync(".sites-runtime/courses.sqlite");
// Version 4 preview databases predate migration tracking.
local.exec(
  "CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)",
);
const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
for (const { tag } of journal.entries) {
  if (local.prepare("SELECT 1 FROM local_migrations WHERE name=?").get(tag))
    continue;
  local.exec("BEGIN");
  try {
    const existingV4 =
      tag === "0000_courses" &&
      local
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='courses'",
        )
        .get();
    if (!existingV4)
      local.exec(readFileSync("drizzle/" + tag + ".sql", "utf8"));
    local.prepare("INSERT INTO local_migrations VALUES (?)").run(tag);
    local.exec("COMMIT");
  } catch (e) {
    local.exec("ROLLBACK");
    throw e;
  }
}
const questions = new DatabaseSync(".sites-runtime/questions.sqlite");
questions.exec(readFileSync("db/classroom-questions.sql", "utf8"));
const credentials = new DatabaseSync(".sites-runtime/credentials.sqlite");
credentials.exec(readFileSync("db/credentials.sql", "utf8"));
const workspaceAccess = new DatabaseSync(
  ".sites-runtime/workspace-access.sqlite",
);
workspaceAccess.exec(readFileSync("db/workspace-access.sql", "utf8"));
const orgDb = new DatabaseSync(".sites-runtime/organisations.sqlite");
orgDb.exec(readFileSync("db/organisations.sql", "utf8"));
if (
  !orgDb
    .prepare("SELECT 1 FROM pragma_table_info('organisations') WHERE name='provider_code'")
    .get()
)
  orgDb.exec(
    `BEGIN; ${readFileSync("db/migrations/organisation-cne-settings.sql", "utf8")} COMMIT;`,
  );
const secretPath = ".sites-runtime/secrets.json";
if (!existsSync(secretPath))
  writeFileSync(
    secretPath,
    JSON.stringify({
      PARTICIPANT_ENCRYPTION_KEY: Buffer.from(
        crypto.getRandomValues(new Uint8Array(32)),
      ).toString("base64"),
      ACCOUNT_LOOKUP_KEY: Buffer.from(
        crypto.getRandomValues(new Uint8Array(32)),
      ).toString("base64"),
    }),
    { mode: 0o600 },
  );
const secrets = JSON.parse(readFileSync(secretPath, "utf8"));
const db = binding(local);
const option = (k: string, v: string) => {
  const i = process.argv.indexOf(k);
  return i < 0 ? v : process.argv[i + 1];
};
const host = option("--host", "127.0.0.1"),
  port = Number(option("--port", "4173"));
http
  .createServer(async (req, res) => {
    try {
      const parts = [];
      for await (const part of req) parts.push(part);
      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers))
        if (val) headers.set(key, Array.isArray(val) ? val.join(", ") : val);
      const base = "http://" + req.headers.host;
      // The preview proxy can rewrite Host. Verify its public origin before adapting to loopback.
      const origin = headers.get("origin");
      if (
        origin &&
        (origin === base ||
          new URL(origin).host === headers.get("x-forwarded-host") ||
          headers.get("sec-fetch-site") === "same-origin")
      )
        headers.set("origin", base);
      const response = await worker.fetch(
        new Request(base + req.url, {
          method: req.method,
          headers,
          ...(parts.length ? { body: Buffer.concat(parts) } : {}),
        }),
        {
          DB: db,
          WORKSPACE_DB: binding(workspaceAccess),
          ORG_DB: binding(orgDb),
          QUESTIONS_DB: binding(questions),
          CREDENTIALS_DB: binding(credentials),
          ...secrets,
        },
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500);
      res.end("Preview request failed");
    }
  })
  .listen(port, host, () =>
    console.log("Course workspace preview listening on port", port),
  );
