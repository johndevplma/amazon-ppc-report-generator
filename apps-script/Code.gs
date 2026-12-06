/** @OnlyCurrentDoc */
/**
 * PPC Report Generator: read-only sheet access for the app's sheet sync.
 *
 * Paste into the Campaign Tracker sheet (Extensions > Apps Script) and deploy as a web app:
 * Execute as: Me, Who has access: Anyone. Set the Script Property SYNC_SECRET (Project Settings > Script properties)
 * to the same value as the app's SHEET_WEBAPP_SECRET. Setup: docs/SETUP.md, "Sheet sync".
 *
 * POST {"secret": "..."} -> {"ok": true, "version": 1, "monitoring": [[...]], "pricing": [[...]], "fetchedAt": "..."}
 * (display values, as shown in the sheet; trailing blank rows dropped). Errors (web apps cannot set an HTTP status):
 * {"ok": false, "error": "unauthorized" | "not_set_up" | "tab_missing", "tab"?: "..."}.
 * @OnlyCurrentDoc limits the script to this spreadsheet. Nothing is logged; the script never writes.
 */
var MONITORING_TAB = 'PL ASINs Monitoring';
var PRICING_TAB = 'Pricing Position';

function doGet() {
  var out = ContentService.createTextOutput('PPC Report Generator sheet sync endpoint. Nothing to see here.');
  return out.setMimeType(ContentService.MimeType.TEXT);
}

function doPost(e) {
  var expected = PropertiesService.getScriptProperties().getProperty('SYNC_SECRET');
  if (!expected) return json_({ ok: false, error: 'not_set_up' });
  var secret = '';
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body && typeof body.secret === 'string') secret = body.secret;
  } catch (err) {
    secret = '';
  }
  if (!sameSecret_(secret, expected)) return json_({ ok: false, error: 'unauthorized' });

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var grids = {};
  var tabs = [
    ['monitoring', MONITORING_TAB],
    ['pricing', PRICING_TAB],
  ];
  for (var i = 0; i < tabs.length; i++) {
    var sheet = ss.getSheetByName(tabs[i][1]);
    if (!sheet) return json_({ ok: false, error: 'tab_missing', tab: tabs[i][1] });
    grids[tabs[i][0]] = trimBlankRows_(sheet.getDataRange().getDisplayValues());
  }
  return json_({ ok: true, version: 1, monitoring: grids.monitoring, pricing: grids.pricing, fetchedAt: new Date().toISOString() });
}

/** Compare without stopping at the first difference. */
function sameSecret_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Cells as strings; trailing rows whose cells are all blank are dropped. */
function trimBlankRows_(rows) {
  var out = rows.map(function (r) {
    return r.map(function (v) {
      return v === null || v === undefined ? '' : String(v);
    });
  });
  while (out.length && out[out.length - 1].every(function (v) { return v.trim() === ''; })) out.pop();
  return out;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
