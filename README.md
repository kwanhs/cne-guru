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

New accounts use email and password. Email verification and password reset require an email delivery service. In **Participants**, generate a personal invitation for a roster entry and send it directly to that email address. The Worker checks the invitation, signed-in email, account binding and current roster. Older shared links are retired.

Bind a separate D1 database as `CREDENTIALS_DB` and initialise it with `db/credentials.sql`. On first sign-in, users enter their full certificate name and one or more NCHK registration or enrolment numbers. Encrypted profile fields preserve the printable values. Keyed lookup values enforce uniqueness across accounts.

In **Organisation settings**, enter the organisation name, three-digit provider code, and delegated officer’s name and position. The organisation name is used as the accredited CNE provider name. Issued certificates retain the provider and officer details recorded at release.

In **Course setup**, enter a unique course code or leave it blank to generate one using the provider code, Hong Kong programme start year and a five-digit serial. Creditable hours default to duration divided by 60. Enter a lower value for breaks and other non-teaching time. Each creditable hour earns one point.

Opening the certificates stage releases the entire enrolled roster together. A participant can complete their profile through their invitation and print the Annex K attendance certificate, including their registration numbers and the course issue date.

## Browser classroom

During the live stage, the course owner selects **Open presenter classroom** and enrolled learners select **Join classroom**. The presenter can enable their microphone and camera and share a screen. Written questions continue in the course page. The webinar presenter and viewer roles are assigned server-side. Joining requires an authenticated course account.

Courses with a previously saved Cloudflare Stream URL can still show that player to enrolled learners during the live session.

Apply `drizzle/0003_live_questions.sql` after the existing D1 migrations before running the updated Worker. Legacy question rows store plain text with course ownership, submission time and answered status. They do not store a participant identity. The GPT-hosted workspace is retired. GitHub is the source for development.

Create one Cloudflare Realtime SFU application and set the Worker variable `SFU_APP_ID` and secret `SFU_APP_SECRET`. The existing `drizzle/0004_classrooms.sql` table stores the current publisher session per course. The Worker negotiates WebRTC over the SFU HTTPS API. The presenter sends microphone audio and one video track capped at 1.8 Mbps and 24 frames per second. When both sources are active, the presenter browser combines slides and camera side by side. Chromium browsers with a video frame processor update the composite as capture frames arrive without depending on a page timer. The presenter can open Participant questions in the classroom, send a written reply to the learner, or mark a question answered live. Bind a separate D1 database as `QUESTIONS_DB` and initialize it with `db/classroom-questions.sql` for new questions and replies. Earlier questions support marking answered live. Learners need no camera or microphone permission. If the presenter starts a fresh broadcast, learners can leave and rejoin to subscribe to it. Select **End broadcast** before moving the course to evaluation.

## Learner and workspace access

Learners sign in at `/` or through a personal course invitation. Staff sign in at `/login` and activate invitations at `/workspace/login`. Signing out returns staff to `/login` and learners to `/login?account=learner`. Staff passwords, sessions and invitations are stored in a separate D1 database bound as `WORKSPACE_DB`. Initialize it with `db/workspace-access.sql`. A learner email and password grant learner access only. Existing course ownership is retained when a superadmin invites the same email to activate a workspace account.

The Cloudflare operator bootstraps the first superadmin by running `pnpm exec tsx scripts/bootstrap-workspace.ts <email>`, applying the printed SQL to the new workspace database and privately delivering the activation link if the insert succeeded. Later workspace accounts are created through **Workspace accounts** by an authenticated superadmin. The named staff member has 24 hours to choose their own password. Protect activation links like passwords.

## Organisation workspaces and course enrolment

Bind a separate D1 directory as `ORG_DB` and initialize it with `db/organisations.sql`. For an existing `ORG_DB`, apply `db/migrations/organisation-cne-settings.sql` once. Apply `drizzle/0005_unique_course_codes.sql` to the course database (`DB`) before releasing the updated Worker. The local preview applies both upgrades on startup.

Superadmins create organisations and assign workspace administrator accounts. Workspace administrators share the course list and can edit Organisation settings. Existing workspace administrators keep their previous course ownership key when first assigned a legacy organisation.

During enrolment, the organiser can copy **Create registration link** from the course overview. The public registration page displays the course description, provider, date, time, duration and CNE points when available. Selecting Register prompts the learner to sign in or create an account before enrolment. Their courses then appear in **Your courses**. An **individual webinar link** is tied to the enrolled learner's email and account. For preloaded rosters, the organiser can copy that link under **Participants** to connect the intended account.

### Zoom Webinar import validation

The regression fixture in `tests/fixtures/zoom-webinar.csv` is synthetic. Before confirming compatibility with a current Zoom tenant, compare a recent anonymized organiser export with the fixture. Check the section titles and order, whether Other Attended has its own header, how hosts and panelists are identified, the Attended values for absentees, and the duration units and timestamp format for repeat joins. Import that export through **Choose Zoom CSV** and compare proposed minutes and unmatched rows with the organiser’s attendance record before applying it.
