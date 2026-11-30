# HKNurseBase CNE

The course workspace runs on a Cloudflare Worker with D1 storage. Local development uses Node.js 22.13 or later, pnpm 10.28.2, and a SQLite database under `.sites-runtime/`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://127.0.0.1:4173` for the local workspace. `pnpm typecheck` checks the TypeScript sources, `pnpm test` runs the tests, and `pnpm build` produces the Worker at `dist/server/index.js` and the standalone provider demo at `dist/index.html`.

After a database schema change, run `pnpm db:generate` and review the generated migration.
