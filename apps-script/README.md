# Apps Script web app (sheet sync)

`Code.gs` lets the app read the Campaign Tracker sheet without a Google Cloud project or admin rights. It is bound
to the sheet, runs as the sheet owner ("Execute as: Me"), is reachable by URL ("Who has access: Anyone") and answers
only requests that carry the shared secret. It returns the display values of the tabs "PL ASINs Monitoring" and
"Pricing Position"; it never writes and logs nothing.

Install, deploy, update and rotate: docs/SETUP.md, "Sheet sync". The app side is `src/worker/lib/sheet-webapp.ts`
(secrets `SHEET_WEBAPP_URL` and `SHEET_WEBAPP_SECRET`). Tests: `test/shared/apps-script.test.ts` runs `Code.gs`
with fake Google services.

After editing `Code.gs`, paste it again and publish a new version (Deploy > Manage deployments > edit > Version:
New version) so the URL stays the same.
