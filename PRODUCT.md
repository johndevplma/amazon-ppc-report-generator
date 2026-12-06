# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Decided by the user before build: Vite + React + TypeScript SPA served as Cloudflare Workers static assets, Hono API on the same Worker, Cloudflare D1 (Drizzle). Tailwind v4 + shadcn/ui (Radix) chosen by the build lead. Everything free, no payment card on any service.

## Users
About 10 staff of an Amazon agency. PPC VAs and account managers at desks, working through a day of client stores: keeping the Campaign Tracker sheet current, importing Amazon exports each period, and writing client-facing performance reports. Roles: sysad (one person), admins (manage users), users (everything else).

## Product Purpose
**PPC Report Generator**: replace a Google Sheets + Apps Script pipeline with an internal tool that reads master data about client stores and their ASINs from the team's Google Sheet, imports Amazon Advertised Product Reports (APR) and Business Reports (BR) per period, computes a trustworthy summary, and generates PDF performance reports (v1 brand, v2 brand, v2 store). Success: no `#VALUE!`, no leftover placeholders, no double-counted imports, and reports that never change once finalized.

## Positioning
An internal system of record, not a product for sale. Its value is correctness and history: every fact is dated and attributed, every change is audited, numbers are recomputed from sums, and finalized reports are frozen.

## Operating Context
- Data sources: Amazon Seller Central exports downloaded by staff (APR .xlsx, BR .csv), and the "Campaign Tracker" Google Sheet as the source of truth for master data (stores, brands, ASINs, campaign listings with status, PPC VA, campaign counts per campaign type, inventory, notes; pricing per ASIN with Buy Box and Our Price). Staff keep editing the sheet; the app syncs it (an Apps Script web app in the sheet, a Google service account, or an .xlsx export upload) and never edits master data itself.
- Work rhythm: per period (often 14 days), a store-by-store checklist of uploads, then reports per brand or store.
- Output: PDFs sent to clients, on the agency's letterhead.
- Desktop browsers, office lighting, long sessions in wide tables.

## Capabilities and Constraints
- Workers free plan (~10 ms CPU/request): file parsing and PDF generation run in the browser; the server stores only aggregated totals.
- No file storage; raw uploads and PDFs are never stored.
- Google sign-in against an email allow-list; no passwords.
- Out of scope: BSR, charts, real branding, editing master data in the app, copying insights between periods, reopening finalized reports.

## Brand Commitments
The agency name and PDF letterhead come from `src/client/branding/` (a real agency's in the gitignored `local/` folder; the repo ships a neutral default). The report PDFs follow the agency's existing templates (blue title, orange section headings, green/purple metric cards).

## Evidence on Hand
Reference workbooks, template PDFs and sample exports in `reference/` (gitignored, real client data; never commit).

## Product Principles
1. Correct numbers over convenience: ratios from sums, explicit "-" when undefined.
2. Nothing silent: warnings for excluded ASINs, wrong-store files, stale master data, replacements.
3. History is kept: dated facts, notes log, audit log, soft deletes.
4. Finalized means frozen, enforced on the server.
5. Fast for daily operators: dense tables, keyboard-friendly dialogs, no ceremony.

## Accessibility & Inclusion
WCAG 2.2 AA as the working standard: keyboard operable dialogs and menus, visible focus, 4.5:1 text contrast, labelled controls.
