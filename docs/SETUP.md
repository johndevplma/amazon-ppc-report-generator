# Setup: PPC Report Generator

Everything here is free and needs **no payment card**: a free Cloudflare account (Workers + D1 + Workers Builds), a Google Cloud project with **no billing account**, and a private GitHub repository. Nothing in the app needs a paid plan.

There are three environments:

| Environment | Worker | D1 database | URL |
|---|---|---|---|
| local | `wrangler dev` via Vite | local SQLite in `.wrangler/` | http://localhost:5173 |
| staging | `ppc-report-generator-staging` | `ppc-report-generator-staging` | `https://ppc-report-generator-staging.<your-subdomain>.workers.dev` |
| production | `ppc-report-generator-production` | `ppc-report-generator-production` | `https://ppc-report-generator-production.<your-subdomain>.workers.dev` |

`<your-subdomain>` is your account's workers.dev subdomain (Cloudflare dashboard → Workers & Pages → the subdomain shown on the overview).

## 1. Local development

Requirements: Node 22 or newer and npm 11.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run db:seed:local          # add -- --large for ~170 campaign listings
npm run dev                    # http://localhost:5173
```

The seed loads synthetic master data through the same code as a real sheet sync (one applied sync, 7 campaign types), so the app looks like a synced sheet. Sign in with the **dev sign-in** list on the login page; it lists the seeded users. Dev sign-in works only when all three are true: `DEV_LOGIN=1` (only ever in `.dev.vars`), `APP_ENV=local` (top level of `wrangler.jsonc`), and the request host is `localhost` or `127.0.0.1`. **Never** set `DEV_LOGIN` in `wrangler.jsonc` or as a secret.

To make your own Google account the local sysad: `npm run sysad -- --email you@example.com --env local`. To try real Google sign-in locally, add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to `.dev.vars` and the localhost redirect URI below to the OAuth client.

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

## 2. GitHub repository

1. Create a repository on GitHub (for example `ppc-report-generator`; private if it holds your own branding or config). Do not add a README or a .gitignore there; the project has its own.
2. Push the branches. Keep the real client files (workbooks, template PDFs, sample exports) in `reference/`, which is gitignored; `.gitignore` also excludes `*.xlsx`, `*.xls`, `*.csv` outside `test/fixtures`, `*.pdf`, `.dev.vars` (but not `.dev.vars.example`) and `.progress/`. Before the first push, run `git ls-files | grep -iE '\.(xlsx|xls|pdf)$|^reference/|dev\.vars$'`: it must print nothing.

## 3. Cloudflare: account, login, D1

1. Sign up at https://dash.cloudflare.com (free plan; no card is asked for Workers or D1).
2. Log in from the project folder: `npx wrangler login`.
3. Create the two databases:
   ```bash
   npx wrangler d1 create ppc-report-generator-staging
   npx wrangler d1 create ppc-report-generator-production
   ```
   Each command prints a `database_id`. Paste them into `wrangler.jsonc` in place of `REPLACE_WITH_STAGING_D1_ID` and `REPLACE_WITH_PRODUCTION_D1_ID`. These ids are not secrets; commit them.
4. Apply the migrations:
   ```bash
   npm run db:migrate:staging
   npm run db:migrate:production
   ```
   Run these again whenever a new file appears in `migrations/` (before or right after deploying the code that needs it). Never edit an applied migration; `npm run db:generate` adds a new one from `src/worker/db/schema.ts`.

## 4. Google OAuth client

1. Open https://console.cloud.google.com, create a project (for example "PPC Report Generator"). **Do not** link a billing account; it isn't needed.
2. **Google Auth Platform → Branding / Audience** (the OAuth consent screen):
   - If the agency uses Google Workspace and every staff member signs in with a Workspace account, choose **Internal**.
   - Otherwise choose **External** and **publish** the app ("In production"). The app asks only for `openid email profile`, which are non-sensitive scopes, so no Google verification is needed. While it stays in "Testing", only the listed test users can sign in.
   - App name "PPC Report Generator", your support email, your developer contact email.
3. **Clients → Create client → Web application**, named for example "PPC Report Generator". Under **Authorized redirect URIs** add every environment you use:
   ```
   http://localhost:5173/api/auth/google/callback
   https://ppc-report-generator-staging.<your-subdomain>.workers.dev/api/auth/google/callback
   https://ppc-report-generator-production.<your-subdomain>.workers.dev/api/auth/google/callback
   ```
   If you later add a custom domain to a Worker, add `https://<that domain>/api/auth/google/callback` too. (No "Authorized JavaScript origins" are needed.) One client can serve all environments; create separate clients if you prefer to keep staging and production apart.
4. Copy the **Client ID** into `wrangler.jsonc` (`env.staging.vars.GOOGLE_CLIENT_ID` and `env.production.vars.GOOGLE_CLIENT_ID`, replacing `REPLACE_WITH_GOOGLE_CLIENT_ID`). The client ID is public; commit it. The **Client secret** is a secret: it goes in step 5 only.

## 5. Secrets

Each deployed environment needs two secrets, plus two for the sheet sync through the Apps Script web app (section 9.1; or `GOOGLE_SERVICE_ACCOUNT_JSON` for a service account, section 9.2). Run each command and paste the value when prompted:

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET --env staging
npx wrangler secret put SESSION_SECRET --env staging
npx wrangler secret put SHEET_WEBAPP_URL --env staging
npx wrangler secret put SHEET_WEBAPP_SECRET --env staging
npx wrangler secret put GOOGLE_CLIENT_SECRET --env production
npx wrangler secret put SESSION_SECRET --env production
npx wrangler secret put SHEET_WEBAPP_URL --env production
npx wrangler secret put SHEET_WEBAPP_SECRET --env production
```

`SESSION_SECRET` signs the short-lived sign-in state cookie. Use a different long random value per environment, for example the output of `openssl rand -base64 32`. Sessions themselves are random tokens stored hashed in D1, so rotating `SESSION_SECRET` only interrupts sign-ins that are in progress.

| Name | Where | Secret? |
|---|---|---|
| `APP_ENV` | `wrangler.jsonc` vars (`local`, `staging`, `production`) | no |
| `GOOGLE_CLIENT_ID` | `wrangler.jsonc` vars; `.dev.vars` locally (optional) | no |
| `GOOGLE_CLIENT_SECRET` | `wrangler secret put … --env <env>`; `.dev.vars` locally (optional) | **yes** |
| `SESSION_SECRET` | `wrangler secret put … --env <env>`; `.dev.vars` locally | **yes** |
| `SHEET_WEBAPP_URL` | `wrangler secret put … --env <env>`; `.dev.vars` locally (optional). Section 9.1. | **yes** |
| `SHEET_WEBAPP_SECRET` | `wrangler secret put … --env <env>`; `.dev.vars` locally (optional). Section 9.1. | **yes** |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | `wrangler secret put … --env <env>`; `.dev.vars` locally (optional). Section 9.2. | **yes** |
| `SHEET_ID` | `wrangler.jsonc` vars per env (`REPLACE_WITH_SHEET_ID` = not configured); `.dev.vars` locally. Service account only, section 9.2. | no |
| `DEV_LOGIN` | `.dev.vars` only. Never deployed. | - |

## 6. Deploy

Manual deploy from your machine:

```bash
npm run deploy:staging
npm run deploy:production
```

Each one checks `wrangler.jsonc` for that environment (real D1 id and Google client ID, `APP_ENV` right, no `DEV_LOGIN`), clears `dist/`, builds with `CLOUDFLARE_ENV=<env>`, checks the build is for that environment, then runs `wrangler deploy`. It stops before deploying if a check fails (`scripts/deploy-check.ts`). The first deploy creates the Worker and its workers.dev URL. Apply new migrations as well (section 3, step 4).

> **Never run a bare `npx wrangler deploy` after a plain `npm run build`.** A plain build is a *local* build (`APP_ENV=local`, and it copies your `.dev.vars` next to it). Use `npm run deploy:<env>`.

### Automatic deploys: connect GitHub with Workers Builds (free)

For each Worker (staging, then production), in the Cloudflare dashboard: **Workers & Pages → the Worker → Settings → Build → Connect** a Git repository, authorize the Cloudflare GitHub app for the private repository only, then set:

| Setting | Staging | Production |
|---|---|---|
| Branch | `main` | `production` (or deploy production manually) |
| Build command | `npm ci && npm run build:staging` | `npm ci && npm run build:production` |
| Deploy command | `npx tsx scripts/deploy-check.ts build staging && npx wrangler deploy` | `npx tsx scripts/deploy-check.ts build production && npx wrangler deploy` |
| Non-production branch builds | off | off |

The Worker name in the dashboard must match the name the build deploys (`ppc-report-generator-staging` / `ppc-report-generator-production`). Workers Builds does **not** run migrations: run `npm run db:migrate:<env>` yourself when a change adds a migration.

## 7. First sysad

After the first deploy and migrations, make yourself the sysad (it also adds you to the allow-list):

```bash
npm run sysad -- --email you@yourdomain.com --env staging
npm run sysad -- --email you@yourdomain.com --env production
```

It runs `wrangler d1 execute` with your own `wrangler login`; it creates no credentials. Running it again is safe. Running it with another email makes that person the sysad and turns the previous sysad into an admin. The sysad then adds admins and users under **Users**; only allow-listed, Google-verified emails can sign in.

## 8. Smoke test per environment

1. Open the Worker URL and sign in with Google as the sysad. The dev sign-in list must **not** appear.
2. Users: add an admin and a user; sign in as the user in a private window.
3. Sync the sheet (**Sheet sync → Sync from Sheet**, or upload an .xlsx export); check Campaign Listings; create a period; upload an APR and a BR for a store; create a v2 report and download its PDF.

## 9. Google Sheet sync (master data)

Stores, brands, ASINs, campaign listings, pricing and campaign types come from the Google Sheet "Campaign Tracker" (tabs **PL ASINs Monitoring** and **Pricing Position**). The app never edits them; a **sync** copies the sheet into the app. Three ways to get the sheet to the app, in order of preference:

1. **Apps Script web app** (9.1, recommended): a small script inside the sheet hands the two tabs to the Worker. No Workspace admin, no Google Cloud project, no keys.
2. **Service account** (9.2): needs a Google Cloud project and usually a Workspace admin (key creation and external sharing are often blocked).
3. **.xlsx upload** (9.3): always available on the Sheet sync page.

When both 9.1 and 9.2 are configured, the web app is used. The **Sheet sync** page says which one is active.

### 9.1 Apps Script web app (recommended)

Done once by someone who can edit the sheet (the script runs as that person, so they must keep access to it).

1. Open the sheet → **Extensions → Apps Script**. Replace the contents of `Code.gs` with [`apps-script/Code.gs`](../apps-script/Code.gs) from this repository and save. The `@OnlyCurrentDoc` line limits the script to this one spreadsheet; it only reads.
2. Make a secret: `openssl rand -hex 32`. In the Apps Script editor: **Project Settings (gear) → Script properties → Add script property**: `SYNC_SECRET` = that value → Save.
3. **Deploy → New deployment →** type **Web app**. Description e.g. "PPC Report Generator sync". **Execute as: Me**. **Who has access: Anyone** → **Deploy**.
4. **Authorize access** with your Google account. Google warns that the app is unverified (it is your own script): **Advanced → Go to … (unsafe) → Allow**. It asks only for this spreadsheet.
5. Copy the **Web app URL** (`https://script.google.com/macros/s/…/exec`; Workspace accounts may get `https://script.google.com/a/macros/<domain>/s/…/exec`, also fine).
6. Give the app the URL and the secret:
   - Locally, in `.dev.vars`: `SHEET_WEBAPP_URL=<url>` and `SHEET_WEBAPP_SECRET=<secret>`, then restart `npm run dev`.
   - Deployed:
     ```bash
     npx wrangler secret put SHEET_WEBAPP_URL --env staging
     npx wrangler secret put SHEET_WEBAPP_SECRET --env staging
     npx wrangler secret put SHEET_WEBAPP_URL --env production
     npx wrangler secret put SHEET_WEBAPP_SECRET --env production
     ```
7. On the **Sheet sync** page choose **Sync from Sheet**.

**Updating the script later** (a new `Code.gs`): paste it, save, then **Deploy → Manage deployments → edit (pencil) → Version: New version → Deploy**. This keeps the same URL. A *New deployment* would create a new URL that must be set again.

**Security.** Anyone who has both the URL and the secret can read the two tabs (nothing else, and nothing can be written). Keep both as secrets; never paste them in chats or tickets. To rotate: change `SYNC_SECRET` in the script properties and `wrangler secret put SHEET_WEBAPP_SECRET` with the same new value in every environment. If the person who deployed it leaves, redeploy from another editor's account and update the URL.

**If it fails:** "did not return data … Who has access: Anyone" means the deployment is not public (some Workspace organizations allow only "Anyone within <domain>"; then a Workspace admin must allow "Anyone" for Apps Script web apps, or use the .xlsx upload) or the URL is old. "refused the secret" means `SYNC_SECRET` and `SHEET_WEBAPP_SECRET` differ. "has no secret yet" means step 2 was skipped.

### 9.2 Service account (alternative; same Google Cloud project as section 4, no billing)

1. **APIs & Services → Library → Google Sheets API → Enable.**
2. **IAM & Admin → Service Accounts → Create service account**, for example `ppc-report-generator-sheets`. It needs **no** project roles (skip "Grant access"). Note its email (`…@<project-id>.iam.gserviceaccount.com`).
3. **Workspace key policy.** Google Workspace organizations often enforce the org policy `iam.disableServiceAccountKeyCreation`, and creating a key then fails with "Service account key creation is disabled". A Workspace admin with the Organization Policy Administrator role opens **IAM & Admin → Organization Policies → Disable service account key creation** for *this project only* → **Manage policy → Override parent's policy → Add a rule → Enforcement: Off** → Save. Leave the policy on everywhere else.
4. Service account → **Keys → Add key → Create new key → JSON**. The file downloads once; treat it like a password. Never commit it or put it in the repository folder.
5. In Google Sheets, open the sheet → **Share** → add the service-account email as **Viewer** (uncheck "Notify"). If Workspace blocks sharing outside the organization, a Workspace admin must allow sharing with that address (Admin console → Apps → Google Workspace → Drive and Docs → Sharing settings: allow external sharing, or add the service account's domain `iam.gserviceaccount.com` to the allowlisted domains).
6. Configure each environment:
   - **Sheet id**: the long id in the sheet's URL, `https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit`. Put it in `wrangler.jsonc` as `SHEET_ID` in `env.staging.vars` and `env.production.vars` (replacing `REPLACE_WITH_SHEET_ID`). It is not a secret.
   - **Key**: paste the whole JSON file as a secret:
     ```bash
     npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON --env staging < path/to/key.json
     npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON --env production < path/to/key.json
     ```
   - **Locally** (optional): in `.dev.vars` add `SHEET_ID=<id>` and the JSON on one line, single-quoted: `GOOGLE_SERVICE_ACCOUNT_JSON='{"type":"service_account",…}'` (keep the `\n` inside `private_key` as they are). Restart `npm run dev`.

With the service account active, the **Sheet sync** page shows the email to share the sheet with. If it says the sheet is not shared, repeat step 5. To rotate the key, create a new one, `wrangler secret put` it, then delete the old key in Google Cloud.

### 9.3 Fallback: .xlsx upload

Without Google access (or when Google is unreachable): in Google Sheets, **File → Download → Microsoft Excel (.xlsx)**, then on the Sheet sync page choose **Upload .xlsx**. The file is read in the browser with the same rules and is never stored. Reports then use that sync.

### 9.4 Rules for people who edit the sheet

- **Headers are in row 1** and are matched by name (case, extra spaces and line breaks do not matter; column order does not matter, except for campaign types). Required on PL ASINs Monitoring: `Account`, `ASIN`, `Description`, `Brand`, `Status`, `PPC VA`, `No. of active Campaigns`, `Total Inventory`, `Notes`. Required on Pricing Position: `ASIN`, `No. of Sellers`, `Current BB Owner`, `Buy Box Price`, `Our Price`. Other columns (BSR, as of Date, Remarks, …) are ignored. Do not rename the tabs.
- **Campaign types** are every column **between "No. of active Campaigns" and "Total Inventory"**, left to right. To add a type, insert a column there with a header; to remove one, delete its column. Every column in that block needs a unique header. More than 10 types still syncs, but the PDF tables are designed for up to 10.
- **Rows without a PPC VA are skipped** (not tracked in the app; an existing campaign listing for that store + ASIN is removed). A sync that would remove 10 or more campaign listings, or 10% or more of them, lists them and asks for confirmation first.
- The **TOTAL** row (Account = `TOTAL`) ends the data: it and every row below it are ignored.
- Numbers (campaign counts, inventory, sellers) are whole numbers, `1,759` is fine; prices are dollar amounts like `$18.99`. A blank cell or `-` means "no value".
- **Bad values block the whole sync**: text in a number or price column (for example `Deleted` in Our Price), an invalid ASIN, a store + ASIN listed twice, one ASIN with two brands or two descriptions, a pricing ASIN that is not on PL ASINs Monitoring. The sync page lists every problem with its tab, row and column; fix the sheet and sync again.
- A store that disappears from the sheet becomes **inactive** (it keeps its imports and reports, but gets no new uploads or store reports); it is reactivated when it comes back. Adding or removing stores or campaign types asks for confirmation before the sync applies.

## 10. Branding (agency name and PDF letterhead)

The repo ships a neutral branding (`src/client/branding/default/`): the agency name "Your Agency" in the sidebar and as the PDF author, and plain navy bands as the PDF letterhead. To use a real agency's:

1. Create `src/client/branding/local/` (gitignored) and put the header and footer banner images in it (PNG or JPEG, drawn edge to edge, 612pt wide).
2. Copy `src/client/branding/local.example.ts` to `src/client/branding/local/index.ts`, set `agencyName`, and fill in the two images with their pixel sizes.
3. Restart `npm run dev`. The app and the PDFs pick up the local branding whenever that folder exists; tests always use the neutral one.

Because the local branding is not in the repository, **Workers Builds (section 6) deploys the neutral branding**. To deploy the real one, deploy from the machine that has `src/client/branding/local/` with `npm run deploy:<env>`.

## Free-plan limits to keep in mind

- Workers free plan: 100,000 requests per day and about 10 ms CPU per request. Static assets are free and unlimited. File parsing and PDF generation run in the browser, so requests stay small.
- D1 free plan: 5 GB storage, 5 million rows read and 100,000 rows written per day. The app stores only per-ASIN totals per import, never the files.
- Workers Builds free plan: build minutes are limited per month; one build per push to `main` is well within them.
- Logs: `observability` is enabled in `wrangler.jsonc` (free tier); view them under the Worker → Logs.

## Troubleshooting

- **`redirect_uri_mismatch` from Google:** the URL in the address bar must match one of the redirect URIs exactly (scheme, host, no trailing slash).
- **"This Google account is not on the allow-list":** the email was never added or was deactivated. The sysad or an admin adds it under Users.
- **"Google sign-in is not configured for this environment yet":** `GOOGLE_CLIENT_SECRET` is missing for that environment.
- **`no such table`:** migrations were not applied to that environment's database.
- **Sheet sync: "Apps Script web app did not return data":** the web app is not deployed with "Who has access: Anyone", or `SHEET_WEBAPP_URL` is not the current /exec URL (9.1).
- **Sheet sync: "refused the secret" / "has no secret yet":** `SHEET_WEBAPP_SECRET` must equal the script property `SYNC_SECRET` (9.1 step 2).
- **Sheet sync: "not shared with the service account":** share the sheet as Viewer with the email shown on the Sheet sync page (9.2 step 5).
- **Sheet sync: "Google refused the service account" / "did not accept the access token":** the key in `GOOGLE_SERVICE_ACCOUNT_JSON` was deleted, disabled or mistyped (9.2).
- **Sheet sync: "Enable the Google Sheets API for the service account's project":** the Sheets API is off in the Google Cloud project that owns the service account (9.2 step 1). It can take a few minutes after enabling.
