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

In **Course setup**, enter the three-digit provider code, accredited provider name, delegated officer and position. The Worker assigns a five-digit event serial per provider and Hong Kong programme start year. Creditable hours default to duration divided by 60. Enter a lower value for breaks and other non-teaching time. Each creditable hour earns one point.

Opening the certificates stage releases the entire enrolled roster together. A participant can complete their profile through their invitation and print the Annex K attendance certificate, including their registration numbers and the course issue date.

## Broadcast a course with Cloudflare Stream

1. In your Cloudflare account, enable Stream and create a **live input** for the course. Copy its RTMPS URL and stream key into your encoder (for example, OBS Studio → Settings → Stream → Custom). Keep the ingest key in the encoder.
2. In course setup, paste the live input's **player URL** in the form `https://customer-<code>.cloudflarestream.com/<live-input-uid>/iframe`. Save and preview the session. If desired, keep Zoom as a second joining option.
3. Start streaming in the encoder, then advance the course to **Live session**. An enrolled participant can open or refresh their course link, watch the embedded player and submit a question. The provider's overview refreshes the queue every five seconds. Select **Mark answered live** after responding on air.
4. Stop the encoder when the broadcast finishes and advance the course to evaluation. The app closes question submission and removes the player from new course views.

The app restricts access to the live room by enrolment. The embedded video uses Cloudflare Stream's shareable playback URL. Configure allowed origins for your course domain in Stream. This integration requires playback with signed URLs disabled. It does not measure viewing time for attendance credit.

Apply `drizzle/0003_live_questions.sql` after the existing D1 migrations before running the updated Worker. Question rows store plain text with course ownership, submission time and answered status. They do not store a participant identity. The GPT-hosted workspace is retired. GitHub is the source for development.

## Browser classroom

During the live stage, the course owner selects **Open presenter classroom** and enrolled learners select **Join classroom**. The presenter can enable their microphone and camera and share a screen. Written questions continue in the course page. The webinar presenter and viewer roles are assigned server-side. Joining requires an authenticated course account.

Create one Cloudflare Realtime SFU application and set the Worker variable `SFU_APP_ID` and secret `SFU_APP_SECRET`. The existing `drizzle/0004_classrooms.sql` table stores the current publisher session per course. The Worker negotiates WebRTC over the SFU HTTPS API. The presenter sends microphone audio and one video track capped at 950 kbps. When both sources are active, the presenter browser combines slides and camera side by side on that track. The presenter can open Participant questions in the classroom, send a written reply to the learner, or mark a question answered live. Bind a separate D1 database as `QUESTIONS_DB` and initialize it with `db/classroom-questions.sql` for new questions and replies. Earlier questions support marking answered live. Learners need no camera or microphone permission. If the presenter starts a fresh broadcast, learners can leave and rejoin to subscribe to it. Select **End broadcast** before moving the course to evaluation.

## Learner and workspace access

Learners sign in at `/` or through a personal course invitation. Staff sign in at `/login` and activate invitations at `/workspace/login`. Signing out returns staff to `/login` and learners to `/login?account=learner`. Staff passwords, sessions and invitations are stored in a separate D1 database bound as `WORKSPACE_DB`. Initialize it with `db/workspace-access.sql`. A learner email and password grant learner access only. Existing course ownership is retained when a superadmin invites the same email to activate a workspace account.

The Cloudflare operator bootstraps the first superadmin by running `pnpm exec tsx scripts/bootstrap-workspace.ts <email>`, applying the printed SQL to the new workspace database and privately delivering the activation link if the insert succeeded. Later workspace accounts are created through **Workspace accounts** by an authenticated superadmin. The named staff member has 24 hours to choose their own password. Protect activation links like passwords.

## Organisation workspaces and course enrolment

Bind a separate D1 directory as `ORG_DB` and initialize it with `db/organisations.sql`. Superadmins create organisations and assign workspace administrator accounts. Workspace administrators share the course list of their assigned organisation and can edit its name in Organisation settings. Existing workspace administrators keep their previous course ownership key when first assigned a legacy organisation.

During enrolment, the organiser can copy **Create registration link** from the course overview. The public registration page displays the course description, provider, date, time, duration and CNE points when available. Selecting Register prompts the learner to sign in or create an account before enrolment. Their courses then appear in **Your courses**. An **individual webinar link** is tied to the enrolled learner's email and account. For preloaded rosters, the organiser can copy that link under **Participants** to connect the intended account.
