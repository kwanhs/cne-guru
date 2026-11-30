# HKNurseBase CNE

The course workspace runs on a Cloudflare Worker with D1 storage. Local development uses Node.js 22.13 or later, pnpm 10.28.2, and a SQLite database under `.sites-runtime/`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://127.0.0.1:4173` for the local workspace. `pnpm typecheck` checks the TypeScript sources, `pnpm test` runs the tests, and `pnpm build` produces the Worker at `dist/server/index.js` and the standalone provider demo at `dist/index.html`.

After a database schema change, run `pnpm db:generate` and review the generated migration.

Email/password accounts use scrypt password hashes and seven-day sessions in Secure, HttpOnly, SameSite cookies. Login and registration have D1-backed limits per account and source IP. Use HTTPS when deploying outside local development.

Set `PARTICIPANT_ENCRYPTION_KEY` and `ACCOUNT_LOOKUP_KEY` as Worker secrets, each containing 32 cryptographically random bytes encoded as base64. Keep these keys in your secret manager for recovery. Participant fields use AES-256-GCM with fresh nonces and context binding to the course, owner, participant and field. Account emails are encrypted and searched using a keyed HMAC. Missing keys cause storage operations to fail closed. Local development creates ignored keys under `.sites-runtime/`.

Existing participant data is encrypted on first access. Page startup also upgrades up to ten legacy courses through the account status request. To upgrade all existing courses, temporarily configure `DATA_MIGRATION_TOKEN` and repeatedly POST to `/api/security/migrate` with `Authorization: Bearer <token>` until `processed` is zero, then remove that secret. This upgrades current database records. Historical database backups retain their original contents and follow the hosting provider's retention settings.

Registration with an email that matches the verified ChatGPT identity links the existing provider workspace. Other accounts can enrol directly. Email verification and password reset emails require an email delivery service. Until that is configured, unverified accounts cannot claim imported registrations by email. The current Sites deployment also has its platform-level private access gate.
