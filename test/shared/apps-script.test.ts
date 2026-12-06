/**
 * apps-script/Code.gs run in a Node sandbox with fake SpreadsheetApp / PropertiesService / ContentService.
 * Synthetic values only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const CODE = readFileSync(fileURLToPath(new URL('../../apps-script/Code.gs', import.meta.url)), 'utf8');

interface Output {
  text: string;
  mime: string | null;
}

function load(opts: { secret?: string | null; tabs?: Record<string, string[][]> }) {
  const tabs = opts.tabs ?? {};
  const logged: unknown[] = [];
  const output = (text: string): Output & { setMimeType(m: string): Output } => {
    const o = { text, mime: null as string | null, setMimeType: (m: string) => ((o.mime = m), o) };
    return o;
  };
  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name: string) =>
          tabs[name] ? { getDataRange: () => ({ getDisplayValues: () => tabs[name]!.map((r) => [...r]) }) } : null,
      }),
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => (k === 'SYNC_SECRET' ? (opts.secret ?? null) : null) }) },
    ContentService: { createTextOutput: output, MimeType: { JSON: 'json', TEXT: 'text' } },
    Logger: { log: (...a: unknown[]) => logged.push(a) },
    console: { log: (...a: unknown[]) => logged.push(a), error: (...a: unknown[]) => logged.push(a) },
    JSON,
    Date,
    String,
  };
  vm.createContext(sandbox);
  vm.runInContext(CODE, sandbox);
  const ctx = sandbox as unknown as { doPost(e: unknown): Output; doGet(): Output };
  const post = (body: unknown) => {
    const out = ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } });
    expect(out.mime).toBe('json');
    return JSON.parse(out.text) as Record<string, unknown>;
  };
  return { post, get: () => ctx.doGet(), logged };
}

const SECRET = 'a'.repeat(64);
const TABS = {
  'PL ASINs Monitoring': [
    ['Account', 'ASIN'],
    ['Store A', 'B0TEST0001'],
    ['', ''],
    ['  ', ''],
  ],
  'Pricing Position': [['ASIN', 'Our Price'], ['B0TEST0001', '$ -'], ['', '']],
};

describe('apps-script/Code.gs', () => {
  it('returns both tabs as display values, trailing blank rows dropped', () => {
    const { post, logged } = load({ secret: SECRET, tabs: TABS });
    const res = post({ secret: SECRET });
    expect(res).toMatchObject({
      ok: true,
      version: 1,
      monitoring: [
        ['Account', 'ASIN'],
        ['Store A', 'B0TEST0001'],
      ],
      pricing: [
        ['ASIN', 'Our Price'],
        ['B0TEST0001', '$ -'],
      ],
    });
    expect(typeof res.fetchedAt).toBe('string');
    expect(logged).toEqual([]);
  });

  it('refuses a wrong, missing or malformed secret', () => {
    const { post } = load({ secret: SECRET, tabs: TABS });
    for (const body of [{ secret: 'b'.repeat(64) }, { secret: SECRET.slice(1) }, {}, { secret: 42 }, 'not json']) {
      expect(post(body)).toEqual({ ok: false, error: 'unauthorized' });
    }
  });

  it('not_set_up without the SYNC_SECRET property (even with an empty secret sent)', () => {
    const { post } = load({ secret: null, tabs: TABS });
    expect(post({ secret: '' })).toEqual({ ok: false, error: 'not_set_up' });
  });

  it('tab_missing names the tab', () => {
    const { post } = load({ secret: SECRET, tabs: { 'PL ASINs Monitoring': TABS['PL ASINs Monitoring'] } });
    expect(post({ secret: SECRET })).toEqual({ ok: false, error: 'tab_missing', tab: 'Pricing Position' });
  });

  it('doGet returns a plain notice, no data', () => {
    const out = load({ secret: SECRET, tabs: TABS }).get();
    expect(out.mime).toBe('text');
    expect(out.text).not.toContain('B0TEST0001');
  });
});
