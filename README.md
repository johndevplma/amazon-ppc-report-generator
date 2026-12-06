# Amazon PPC Report Generator

An internal web app for an Amazon advertising agency. Staff sync client master data from a shared Google Sheet, import each period's Amazon exports, review the computed metrics, write the insights, and download client-ready PDF reports. It replaces a workflow of spreadsheets and Apps Script for a team of about 10.

It runs entirely on free tiers, with no payment card on any service: one Cloudflare Worker on the free plan (about 10 ms of CPU per request) with D1 (SQLite), and Google sign-in.

## What it does

- **Master data from a Google Sheet.** Stores, brands, ASINs, campaign listings, pricing and campaign types are read from the team's sheet: through an Apps Script web app, a service account, or an uploaded `.xlsx` export. Every row is validated, and one bad row blocks the sync with a plain-language message. The app previews the diff and asks for confirmation before risky changes (new or missing stores, new campaign types, mass removals). It then applies everything in one atomic batch, with history written only for values that changed.
- **Period imports.** Each period has a per-store checklist for the Advertised Product Report (APR) and the Business Report (BR). Files are parsed in the browser. The checks catch:
  - dates outside the period;
  - another store's file;
  - unlisted ASINs;
  - non-US number formats.

  Only per-ASIN totals reach the server.
- **Reports.** Three layouts: v2 brand, v2 store and v1 brand with per-ASIN sections. Each report goes through four steps:
  - Coverage
  - Summary: metrics, period-over-period changes and data warnings
  - Insights: rich text with autosave
  - PDF

  **Mark as final** freezes the inputs, the numbers and the text; the server then refuses edits.
- **PDFs built in the browser** with `@react-pdf/renderer`. They have embedded fonts and the agency letterhead on every page, and they reproduce the agency's existing report templates. A final report always downloads as a byte-identical file.
- **Users and audit.** Google sign-in for allow-listed emails only. There are three roles (sysad, admin, user). Every change writes audit rows in the same database batch, and the History screen shows them.

## Architecture

```
Browser (React 19 SPA)                         Cloudflare Worker (Hono)              D1 (SQLite)
  parse APR/BR/.xlsx (SheetJS, papaparse)  -->   /api: auth, CSRF, roles      -->    master data, facts (append-only),
  parse + validate the sheet (shared code)       cheap reads/writes, diffs           period totals, reports, audit
  compute report model (shared code)       <--   atomic db.batch per change
  render PDF (@react-pdf/renderer)
```

The free plan's CPU limit drives the design. Heavy work (file parsing, report math, PDF rendering) runs in the browser. The Worker validates, diffs and stores aggregated totals. Code shared by both sides lives in `src/shared/` (parsers, metrics, report model, sheet parsing), so the browser and the server agree on every number.

The database follows these rules:
- **Atomic changes.** D1 has no interactive transactions, so every change goes out as one atomic `batch` that includes its audit rows. Multi-row writes stay under the 100-parameter limit with `json_each`.
- **Soft deletes.** Core records are soft-deleted, and uniqueness uses partial indexes.
- **Dated facts.** Facts are append-only and dated.

## Stack

- **Frontend:** React 19, TanStack Query, Tailwind CSS 4, shadcn/ui (Radix), Tiptap, `@react-pdf/renderer`
- **Backend:** Hono on Cloudflare Workers, Drizzle ORM, Cloudflare D1, Google OIDC
- **Tooling:** TypeScript (strict), Vite, Vitest. The API tests run inside `workerd` against a real local D1.

## Run it locally

Requires Node 22+.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run db:seed:local        # synthetic data, loaded through the real sheet-sync code
npm run dev                  # http://localhost:5173, use the dev sign-in on the login page
```

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

## Docs

- [docs/SETUP.md](docs/SETUP.md): environments, Google OAuth, secrets, deploying to Cloudflare, the sheet sync and branding
- [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md): who it is for and how it looks
- [apps-script/](apps-script/): the Google Sheet side of the sync

All data in this repository (seed data and test fixtures) is synthetic. The agency's branding and its client files are kept out of the repository.
