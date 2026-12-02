import { scryptAsync } from "@noble/hashes/scrypt";
import {
  decode,
  encode,
  digest,
  randomToken,
  ParticipantCipher,
} from "./crypto.ts";
import type { CourseDatabase } from "./database.ts";

const age = 7 * 86400;
export interface Identity {
  id: string;
  email: string;
  verified: boolean;
}
interface Account {
  id: string;
  email: string;
  password_hash: string;
  salt: string;
  verified: number;
}
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
const passwordHash = (password: string, salt: string) =>
  scryptAsync(password, decode(salt), {
    N: 16384,
    r: 8,
    p: 5,
    dkLen: 32,
    maxmem: 32 * 1024 * 1024,
  });
function equal(a: Uint8Array, b: Uint8Array) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
export class Auth {
  constructor(
    readonly db: CourseDatabase,
    readonly cipher: ParticipantCipher,
    readonly lookupSecret: string,
    readonly workspace?: { learnerDb: CourseDatabase },
  ) {}
  get cookieName() {
    return this.workspace ? "__Host-cne_workspace" : "__Host-cne_session";
  }
  async lookup(email: string) {
    const key = await crypto.subtle.importKey(
      "raw",
      decode(this.lookupSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return encode(
      new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(email)),
      ),
    );
  }
  async identity(request: Request): Promise<Identity | null> {
    const token = (request.headers.get("Cookie") || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(this.cookieName + "="))
      ?.slice(this.cookieName.length + 1);
    if (!token || !/^[\w-]{43}$/.test(token)) return null;
    const account = await this.db
      .prepare(
        "SELECT a.id,a.email,a.verified FROM accounts a JOIN sessions s ON s.account_id=a.id WHERE s.hash=? AND s.expires>?",
      )
      .bind(await digest(token), Date.now())
      .first<{ id: string; email: string; verified: number }>();
    if (!account) return null;
    return {
      id: account.id,
      email: String(
        await this.cipher.open(
          JSON.parse(account.email),
          "account:" + account.id,
        ),
      ),
      verified: !!account.verified,
    };
  }
  async handle(request: Request): Promise<Response> {
    const original = new URL(request.url).pathname;
    const path = this.workspace
      ? original.replace("/api/workspace-auth/", "/api/auth/")
      : original;
    if (path === "/api/auth/me" && request.method === "GET")
      return json(await this.identity(request));
    if (
      request.method !== "POST" ||
      request.headers.get("Origin") !== new URL(request.url).origin ||
      !request.headers.get("Content-Type")?.startsWith("application/json")
    )
      return json({ error: "Submit the account form from this site." }, 403);
    if (path === "/api/auth/logout") {
      const token = (request.headers.get("Cookie") || "")
        .split(";")
        .map((s) => s.trim())
        .find((s) => s.startsWith(this.cookieName + "="))
        ?.slice(this.cookieName.length + 1);
      if (token)
        await this.db
          .prepare("DELETE FROM sessions WHERE hash=?")
          .bind(await digest(token))
          .run();
      return json({ ok: true }, 200, {
        "Set-Cookie": `${this.cookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
      });
    }
    const signup =
      path === (this.workspace ? "/api/auth/activate" : "/api/auth/register");
    if (path !== "/api/auth/login" && !signup)
      return json({ error: "Account route unavailable." }, 404);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > 4096)
      return json({ error: "Account form is too long." }, 413);
    let fields: Record<string, unknown>;
    try {
      fields = JSON.parse(raw);
      if (!fields || typeof fields !== "object") throw Error();
    } catch {
      return json({ error: "Invalid account form." }, 400);
    }
    const email =
      typeof fields.email === "string" ? fields.email.trim().toLowerCase() : "";
    const password = typeof fields.password === "string" ? fields.password : "";
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 ||
      password.length > 256 ||
      !password
    )
      return json({ error: "Enter a valid email and password." }, 422);
    const hash = await this.lookup(email);
    const now = Date.now();
    // Atomic limits cover accounts and source IPs, including repeated registrations.
    for (const limiter of [
      "email:" + hash,
      "ip:" + (request.headers.get("CF-Connecting-IP") || "unknown"),
    ]) {
      const key = await this.lookup(limiter);
      await this.db
        .prepare(
          "INSERT INTO auth_limits (hash,attempts,expires) VALUES (?,1,?) ON CONFLICT(hash) DO UPDATE SET attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END",
        )
        .bind(key, now + 15 * 60000, now, now)
        .run();
      const rate = await this.db
        .prepare("SELECT attempts FROM auth_limits WHERE hash=?")
        .bind(key)
        .first<{ attempts: number }>();
      if (rate && rate.attempts > (limiter.startsWith("ip:") ? 100 : 10))
        return json(
          { error: "Too many attempts. Try again in 15 minutes." },
          429,
          { "Retry-After": "900" },
        );
    }
    let account = await this.db
      .prepare(
        "SELECT id,email,password_hash,salt,verified FROM accounts WHERE email_hash=?",
      )
      .bind(hash)
      .first<Account>();
    if (signup) {
      if (password.length < 12)
        return json(
          { error: "Use a password of at least 12 characters." },
          422,
        );
      const salt = encode(crypto.getRandomValues(new Uint8Array(16)));
      const derived = encode(await passwordHash(password, salt));
      if (account)
        return json(
          { error: "Unable to register. Try signing in with this email." },
          409,
        );
      let id = "account_" + crypto.randomUUID();
      let grantHash = "";
      if (this.workspace) {
        if (
          typeof fields.invite !== "string" ||
          !/^[\w-]{43}$/.test(fields.invite)
        )
          return json({ error: "Invalid workspace invitation." }, 403);
        grantHash = await digest(fields.invite + "\n" + email);
        const legacy = await this.workspace.learnerDb
          .prepare("SELECT id FROM accounts WHERE email_hash=?")
          .bind(hash)
          .first<{ id: string }>();
        if (legacy) id = legacy.id;
      }
      const encryptedEmail = JSON.stringify(
        await this.cipher.seal(email, "account:" + id),
      );
      const result = this.workspace
        ? await this.db
            .prepare(
              `INSERT INTO accounts(id,email_hash,email,password_hash,salt,verified,role)
            SELECT ?,?,?,?,?,1,role FROM workspace_invitations WHERE hash=? AND expires>?
            ON CONFLICT DO NOTHING`,
            )
            .bind(
              id,
              hash,
              encryptedEmail,
              derived,
              salt,
              grantHash,
              Date.now(),
            )
            .run()
        : await this.db
            .prepare(
              "INSERT INTO accounts (id,email_hash,email,password_hash,salt,verified) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING",
            )
            .bind(id, hash, encryptedEmail, derived, salt, 0)
            .run();
      if (!result.meta.changes)
        return json(
          {
            error: this.workspace
              ? "Invalid or expired workspace invitation."
              : "Unable to register. Try signing in.",
          },
          this.workspace ? 403 : 409,
        );
      if (this.workspace)
        await this.db
          .prepare("DELETE FROM workspace_invitations WHERE hash=?")
          .bind(grantHash)
          .run();
      account = {
        id,
        email: encryptedEmail,
        password_hash: derived,
        salt,
        verified: 0,
      };
    } else {
      const derived = await passwordHash(
        password,
        account?.salt || encode(new Uint8Array(16)),
      );
      if (!account || !equal(derived, decode(account.password_hash)))
        return json({ error: "Email or password is incorrect." }, 401);
    }
    const token = randomToken();
    await this.db
      .prepare("INSERT INTO sessions (hash,account_id,expires) VALUES (?,?,?)")
      .bind(await digest(token), account.id, now + age * 1000)
      .run();
    await this.db
      .prepare("DELETE FROM sessions WHERE expires<=?")
      .bind(now)
      .run();
    await this.db
      .prepare("DELETE FROM auth_limits WHERE expires<=?")
      .bind(now)
      .run();
    return json({ id: account.id, email, verified: !!account.verified }, 200, {
      "Set-Cookie": `${this.cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`,
    });
  }
}
