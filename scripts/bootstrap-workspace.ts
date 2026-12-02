// The Cloudflare account operator applies the printed statement to WORKSPACE_DB.
import { digest, randomToken } from "../worker/crypto.ts";
const email = process.argv[2]?.trim().toLowerCase();
const origin = new URL(
  process.argv[3] || "https://cne-guru.nursedaily89.workers.dev",
).origin;
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  throw Error("Supply the first superadmin email.");
const token = randomToken(),
  hash = await digest(token + "\n" + email);
console.log(
  `INSERT INTO workspace_invitations(hash,role,expires) SELECT '${hash}','superadmin',${Date.now() + 86400000} WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE role='superadmin') AND NOT EXISTS (SELECT 1 FROM workspace_invitations WHERE role='superadmin' AND expires>unixepoch()*1000);`,
);
console.log(origin + "/workspace/login#invite=" + token);
