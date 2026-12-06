# AGENTS.md — PPC Report Generator

Internal tool for an Amazon agency (~10 staff): master data for client stores and ASINs synced from the team's Google Sheet, APR/BR imports per period, report summaries and PDF reports. Read `PRODUCT.md` (what/why), `DESIGN.md` (visual world) and `docs/UI-CHECKLIST.md` before UI work.

## Stack
- One Cloudflare Worker: Vite + React 19 SPA as static assets, Hono API under `/api`, D1 via Drizzle. Wrangler config: `wrangler.jsonc` (top level = local; `env.staging`, `env.production`).
- Free plan only (~10 ms CPU per request). **Heavy work runs in the browser**: file parsing (SheetJS / papaparse) and PDF generation (@react-pdf/renderer). The server stores only aggregated totals and does cheap reads/writes. No file storage.
- Never add a dependency or Cloudflare feature that needs a paid plan or a card.

## Layout
- `src/worker/` — API. `app.ts` wires middleware and routes; `routes/<feature>.ts` one Hono router per feature; `auth/` (Google OIDC, sessions, dev sign-in, CSRF, roles); `lib/` (`http.ts` errors + zod body parsing, `audit.ts`, `crypto.ts`, `google-sheets.ts` service-account read of the sheet, `sheet-sync.ts` + `sheet-sync-plan.ts` diff and apply); `db/schema.ts` (Drizzle schema — the source of migrations).
- `src/client/` — SPA. `branding/` (agency name + PDF letterhead via the `@branding` alias: gitignored `local/` if present, else `default/`); `features/<feature>/` screens; `components/ui/` shadcn primitives (Radix); `components/` app-level pieces; `lib/api.ts` (fetch client), `lib/auth.tsx`.
- `src/shared/` — pure TS used by both sides: `api-types.ts` (cross-feature contract), `format.ts` (all display formatting), parsers (`imports/`, `sheet-sync/` = `parseSheet` for the Google Sheet), metrics, report model. No DOM or Worker APIs here.
- `migrations/` — generated SQL (`npm run db:generate`), applied by Wrangler. Never edit an applied migration; add a new one.
- `scripts/` — `sysad.ts` (assign sysad), `seed.ts` (local synthetic data, applied through the sheet-sync code), `deploy-check.ts` (guards `npm run deploy:<env>`).
- `test/worker/` (runs in workerd with D1, via `@cloudflare/vitest-plugin`), `test/shared/` and `test/client/` (node), `test/fixtures/` (small synthetic files only).

## Commands
- `npm run dev` — Vite + Worker (workerd) + local D1 on http://localhost:5173.
- `npm run db:migrate:local` then `npm run db:seed:local` (`-- --large` for ~170 listings).
- `npm test` (all), `npx vitest run --project worker|unit`, `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm run sysad -- --email <google email> --env local|staging|production`.
- Deploy (only when the user asks): `npm run deploy:staging` (checks config and build, then deploys); migrations `npm run db:migrate:staging|production`. Full setup (Google OAuth, D1, secrets, Workers Builds, sheet sync via the Apps Script web app in `apps-script/` or a service account): `docs/SETUP.md`. Workers / D1 are named `ppc-report-generator-<env>`.

## Rules
- **Master data comes from the Google Sheet sync** (`routes/sheet-sync.ts`; rules in `docs/SETUP.md` section 9): stores, brands, ASINs, campaign listings, their facts, pricing and campaign types are written only by a sync. Never re-add in-app master-data editing (create / edit / delete endpoints or dialogs). Campaign types are data (sheet order), never a fixed list.
- **Server enforces** permissions and the finalized-report lock. The UI only mirrors them.
- Roles: `sysad` (everything; makes admins; assigned only by the script), `admin` (adds/removes users with role `user`), `user` (everything else, including deletes). Use `requireRole()` from `auth/middleware.ts`.
- Every create/update/delete writes audit rows **in the same `db.batch([...])`** as the change (`auditInserts`, `diffEntries` in `lib/audit.ts`). D1 batches are atomic; there are no interactive transactions.
- D1 allows **100 bound parameters per statement**: chunk multi-row inserts, or pass one JSON parameter and expand it with `json_each` (see `routes/imports.ts`).
- Drizzle's `db.batch` cannot run raw `sql\`\`` with parameters (crashes in the d1 session). For batches that need raw SQL use `c.env.DB.batch([...])` with prepared statements (drizzle builders convert via `.toSQL()`).
- Core records are soft-deleted (`deleted_at`); uniqueness uses partial indexes over non-deleted rows.
- Facts are append-only and dated (`as_of`, `author_id`, `source`). "Latest" = max `as_of`, then max `id`.
- Money is integer cents; dates `YYYY-MM-DD`; display via `src/shared/format.ts`. A missing or undefined value displays as `-` (ASCII hyphen), never `—`.
- API errors: throw `badRequest / forbidden / notFound / conflict` from `lib/http.ts`; validate bodies with `body(c, zodSchema)`.
- Client calls go through `lib/api.ts` (sends `X-Requested-With: fetch`; the CSRF guard rejects requests without it). Data fetching with TanStack Query; filters/sort/search in the URL.
- Never commit secrets (`.dev.vars` is gitignored) or the reference files in `reference/` (gitignored, real client data). Fixtures must be synthetic.
- You share the repository with other agents: touch only the files your task owns, never revert others' changes, don't commit unless told to.

## UI
Use the **impeccable**, **web-design-guidelines** and **emil-design-eng** skills (and **shadcn** for primitives) while building screens; follow `docs/UI-CHECKLIST.md`. Work in the browser: run `npm run dev`, sign in with the local dev sign-in, look at every state (empty, loading, error, validation, permission denied, long text, 150+ rows, narrow widths), watch the console and network.
