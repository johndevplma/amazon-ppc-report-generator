import { env } from 'cloudflare:test';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import type {
  AprFileUpload,
  BrFileUpload,
  DeleteImportsResponse,
  PeriodChecklist,
  ReplaceConflictDetails,
  SaveImportsResponse,
} from '../../src/shared/imports-api';
import * as schema from '../../src/worker/db/schema';
import { loadPeriodTotals } from '../../src/worker/lib/period-totals';
import { isStaleGuardError, staleGuard, TOTALS_PER_STATEMENT } from '../../src/worker/routes/imports';
import { auditFor, client, signedIn } from './helpers';

type Api = Awaited<ReturnType<typeof signedIn>>['api'];

let seq = 0;

async function insert(q: string, ...args: unknown[]) {
  const r = await env.DB.prepare(`${q} RETURNING id`).bind(...args).first<{ id: number }>();
  return r!.id;
}

/** A store with `n` listed ASINs (inserted directly; other workstreams own those APIs). */
async function store(n = 3) {
  const s = ++seq;
  const accountId = await insert('INSERT INTO accounts (name) VALUES (?)', `Imp store ${s}`);
  const brandId = await insert('INSERT INTO brands (name) VALUES (?)', `Imp brand ${s}`);
  const list: string[] = [];
  for (let i = 0; i < n; i++) {
    const asin = `B${String(s).padStart(4, '0')}${String(i).padStart(5, '0')}`;
    const asinId = await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', asin, brandId);
    await insert('INSERT INTO listings (account_id, asin_id) VALUES (?, ?)', accountId, asinId);
    list.push(asin);
  }
  return { accountId, asins: list };
}

async function period(api: Api, startDate = '2025-03-01', endDate = '2025-03-31') {
  // Shift the year so every period in this file is a unique range.
  const y = 2100 + ++seq;
  const r = await api.post('/api/periods', { startDate: `${y}${startDate.slice(4)}`, endDate: `${y}${endDate.slice(4)}` });
  expect(r.status).toBe(201);
  return r.body as { id: number; startDate: string; endDate: string };
}

const inPeriod = (p: { startDate: string }, mmdd: string) => `${p.startDate.slice(0, 4)}-${mmdd}`;

function apr(p: { startDate: string }, from: string, to: string, asins: string[], k = 1, extra: Partial<AprFileUpload> = {}): AprFileUpload {
  return {
    type: 'apr',
    filename: `apr-${from}-${to}.xlsx`,
    coveredStart: inPeriod(p, from),
    coveredEnd: inPeriod(p, to),
    rowCount: asins.length + 1,
    usedRowCount: asins.length,
    warnings: [],
    excludedAsins: ['B0NOTLISTX'],
    totals: asins.map((asin, i) => ({ asin, spendCents: 100 * k + i, adSalesCents: 500 * k, clicks: 10 * k, impressions: 1000 * k })),
    ...extra,
  };
}

function br(asins: string[], k = 1, extra: Partial<BrFileUpload> = {}): BrFileUpload {
  return {
    type: 'br',
    filename: 'br.csv',
    rowCount: asins.length,
    usedRowCount: asins.length,
    warnings: [],
    excludedAsins: [],
    totals: asins.map((asin) => ({ asin, salesCents: 2000 * k, units: 3 * k })),
    ...extra,
  };
}

const url = (periodId: number, accountId: number, tail = 'imports') => `/api/periods/${periodId}/accounts/${accountId}/${tail}`;

async function countsFor(periodId: number, accountId: number) {
  const imports = await env.DB.prepare('SELECT id, type FROM imports WHERE period_id = ? AND account_id = ? ORDER BY id')
    .bind(periodId, accountId)
    .all<{ id: number; type: string }>();
  const totals = await env.DB.prepare(
    'SELECT count(*) AS n FROM import_totals WHERE import_id IN (SELECT id FROM imports WHERE period_id = ? AND account_id = ?)',
  )
    .bind(periodId, accountId)
    .first<{ n: number }>();
  const audit = await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE entity = 'import'").first<{ n: number }>();
  return { imports: imports.results, totals: totals!.n, audit: audit!.n };
}

async function totalsOf(importId: number) {
  return (await env.DB.prepare('SELECT * FROM import_totals WHERE import_id = ? ORDER BY asin').bind(importId).all<Record<string, unknown>>())
    .results;
}

const db = () => drizzle(env.DB, { schema });

describe('imports: saving', () => {
  it('requires a session', async () => {
    expect((await client().post('/api/periods/1/accounts/1/imports', { files: [], replaces: [] })).status).toBe(401);
    expect((await client().post('/api/periods/1/accounts/1/no-ads', { replaces: [] })).status).toBe(401);
    expect((await client().del('/api/imports/1')).status).toBe(401);
    expect((await client().del('/api/periods/1/accounts/1/imports')).status).toBe(401);
    expect((await client().get('/api/periods/1/checklist')).status).toBe(401);
  });

  it('saves an APR and a BR in one batch with totals and audit', async () => {
    const { api, user } = await signedIn();
    const s = await store(3);
    const p = await period(api);
    const before = await countsFor(p.id, s.accountId);
    const r = await api.post<SaveImportsResponse>(url(p.id, s.accountId), {
      files: [apr(p, '03-01', '03-31', s.asins), br(s.asins.slice(0, 2))],
      replaces: [],
    });
    expect(r.status).toBe(201);
    expect(r.body.createdImportIds).toHaveLength(2);
    expect(r.body.replacedImportIds).toEqual([]);
    const row = r.body.row;
    expect(row).toMatchObject({ accountId: s.accountId, listedAsins: [...s.asins].sort(), status: 'done', noAds: null });
    expect(row.apr).toHaveLength(1);
    expect(row.apr[0]).toMatchObject({
      id: r.body.createdImportIds[0],
      type: 'apr',
      filename: 'apr-03-01-03-31.xlsx',
      uploadedBy: { id: user.id, email: user.email },
      coveredStart: inPeriod(p, '03-01'),
      coveredEnd: inPeriod(p, '03-31'),
      rowCount: 4,
      usedRowCount: 3,
      warnings: [],
      excludedAsins: ['B0NOTLISTX'],
    });
    expect(row.br).toMatchObject({ id: r.body.createdImportIds[1], type: 'br', coveredStart: null });

    const aprTotals = await totalsOf(r.body.createdImportIds[0]!);
    expect(aprTotals).toHaveLength(3);
    expect(aprTotals[0]).toMatchObject({ asin: s.asins[0], spend_cents: 100, ad_sales_cents: 500, clicks: 10, impressions: 1000, sales_cents: null, units: null });
    const brTotals = await totalsOf(r.body.createdImportIds[1]!);
    expect(brTotals).toHaveLength(2);
    expect(brTotals[0]).toMatchObject({ sales_cents: 2000, units: 3, spend_cents: null });

    for (const id of r.body.createdImportIds) {
      const audit = await auditFor('import', id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: 'create', user_id: user.id });
      expect(JSON.parse(String(audit[0]!.new_value))).toMatchObject({ periodId: p.id, accountId: s.accountId });
    }
    const after = await countsFor(p.id, s.accountId);
    expect(after.audit - before.audit).toBe(2);

    const checklist = await api.get<PeriodChecklist>(`/api/periods/${p.id}/checklist`);
    expect(checklist.body.rows.find((x) => x.accountId === s.accountId)?.status).toBe('done');
    expect(checklist.body.storesDone).toBeGreaterThanOrEqual(1);
  });

  it('reports partial and warning statuses', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const r1 = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [br(s.asins, 1, { warnings: ['odd row'] })], replaces: [] });
    expect(r1.body.row.status).toBe('partial');
    const r2 = await api.post<SaveImportsResponse>(url(p.id, s.accountId, 'no-ads'), { replaces: [] });
    expect(r2.status).toBe(201);
    expect(r2.body.row.status).toBe('warning');
    expect(r2.body.row.noAds).toMatchObject({ type: 'no_ads', filename: null });
  });

  it('rejects ASINs not listed under the store and writes nothing', async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const other = await store(1);
    const p = await period(api);
    const before = await countsFor(p.id, s.accountId);
    const r = await api.post(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-10', [...s.asins, other.asins[0]!])], replaces: [] });
    expect(r.status).toBe(400);
    expect(r.body.error.details.unlistedAsins).toEqual([other.asins[0]]);
    expect(await countsFor(p.id, s.accountId)).toEqual(before);
  });

  it('rejects covered dates outside the period', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const outside = apr(p, '03-01', '03-31', s.asins, 1, { coveredEnd: `${p.startDate.slice(0, 4)}-04-01` });
    expect((await api.post(url(p.id, s.accountId), { files: [outside], replaces: [] })).status).toBe(400);
    const early = apr(p, '03-01', '03-31', s.asins, 1, { coveredStart: `${p.startDate.slice(0, 4)}-02-28` });
    expect((await api.post(url(p.id, s.accountId), { files: [early], replaces: [] })).status).toBe(400);
    const brOutside = br(s.asins, 1, { coveredStart: `${p.startDate.slice(0, 4)}-02-01`, coveredEnd: p.endDate });
    expect((await api.post(url(p.id, s.accountId), { files: [brOutside], replaces: [] })).status).toBe(400);
    expect((await countsFor(p.id, s.accountId)).imports).toEqual([]);
  });

  it('validates the body', async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const p = await period(api);
    const post = (files: unknown[]) => api.post(url(p.id, s.accountId), { files, replaces: [] });
    const neg = apr(p, '03-01', '03-02', s.asins);
    neg.totals[0]!.spendCents = -1;
    expect((await post([neg])).status).toBe(400);
    const dup = apr(p, '03-01', '03-02', [s.asins[0]!, s.asins[0]!]);
    expect((await post([dup])).status).toBe(400);
    const mixed = { ...apr(p, '03-01', '03-02', s.asins), totals: [{ asin: s.asins[0], salesCents: 1, units: 1 }] };
    expect((await post([mixed])).status).toBe(400);
    const noDates = { ...apr(p, '03-01', '03-02', s.asins), coveredStart: undefined };
    expect((await post([noDates])).status).toBe(400);
    const tooMany = apr(p, '03-01', '03-02', s.asins, 1, { rowCount: 1, usedRowCount: 2 });
    expect((await post([tooMany])).status).toBe(400);
    const big = apr(p, '03-01', '03-02', Array.from({ length: 501 }, (_, i) => `B0BIG${String(i).padStart(5, '0')}`));
    expect((await post([big])).status).toBe(400);
    expect((await post([])).status).toBe(400);
    // Two overlapping APRs or two BRs in one request.
    expect((await post([apr(p, '03-01', '03-10', s.asins), apr(p, '03-10', '03-20', s.asins)])).status).toBe(400);
    expect((await post([br(s.asins), br(s.asins)])).status).toBe(400);
    // Lowercase ASINs are normalised.
    const lower = apr(p, '03-01', '03-02', s.asins.map((a) => a.toLowerCase()));
    expect((await post([lower])).status).toBe(201);
  });

  it('rejects an APR or BR with no totals (the no-ads marker is the way to save nothing)', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const emptyApr = await api.post(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', [])], replaces: [] });
    expect(emptyApr.status).toBe(400);
    expect(JSON.stringify(emptyApr.body)).toContain('at least one ASIN total');
    expect((await api.post(url(p.id, s.accountId), { files: [br([])], replaces: [] })).status).toBe(400);
    expect((await api.post(url(p.id, s.accountId, 'no-ads'), { replaces: [] })).status).toBe(201);
  });

  it('returns 404 for an unknown period or deleted account', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    expect((await api.post(url(999999, s.accountId), { files: [br(s.asins)], replaces: [] })).status).toBe(404);
    const gone = await insert("INSERT INTO accounts (name, deleted_at) VALUES (?, '2024-01-01')", `Gone ${++seq}`);
    expect((await api.post(url(p.id, gone), { files: [br(s.asins)], replaces: [] })).status).toBe(404);
  });
});

describe('imports: several APRs and replacements', () => {
  it('adds a non-overlapping APR alongside and sums totals in loadPeriodTotals', async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const p = await period(api);
    const a = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-15', s.asins, 1)], replaces: [] });
    const b = await api.post<SaveImportsResponse>(url(p.id, s.accountId), {
      files: [apr(p, '03-16', '03-31', [s.asins[0]!], 2), br(s.asins)],
      replaces: [],
    });
    expect(b.status).toBe(201);
    expect(b.body.row.apr.map((x) => x.id)).toEqual([a.body.createdImportIds[0], b.body.createdImportIds[0]]);

    const totals = await loadPeriodTotals(db(), p.id, [s.accountId]);
    expect(totals.rows).toEqual([
      { accountId: s.accountId, asin: s.asins[0], spendCents: 100 + 200, adSalesCents: 500 + 1000, clicks: 30, impressions: 3000, salesCents: 2000, units: 3 },
      { accountId: s.accountId, asin: s.asins[1], spendCents: 101, adSalesCents: 500, clicks: 10, impressions: 1000, salesCents: 2000, units: 3 },
    ]);
    expect(totals.coverage).toEqual([
      {
        accountId: s.accountId,
        aprImportCount: 2,
        aprCoveredStart: inPeriod(p, '03-01'),
        aprCoveredEnd: inPeriod(p, '03-31'),
        noAds: false,
        hasBr: true,
      },
    ]);
    // Without a filter, other stores of the period come along; with an empty filter, nothing.
    expect((await loadPeriodTotals(db(), p.id)).rows).toHaveLength(2);
    expect(await loadPeriodTotals(db(), p.id, [])).toEqual({ rows: [], coverage: [] });
  });

  it('asks for confirmation before replacing an overlapping APR, then replaces it', async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const p = await period(api);
    const old = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-15', s.asins, 1)], replaces: [] });
    const keep = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-20', '03-31', s.asins, 1)], replaces: [] });
    const oldId = old.body.createdImportIds[0]!;
    const keepId = keep.body.createdImportIds[0]!;
    const before = await countsFor(p.id, s.accountId);

    const next = apr(p, '03-10', '03-18', s.asins, 5);
    const r = await api.post(url(p.id, s.accountId), { files: [next], replaces: [] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('needs_confirmation');
    const details = r.body.error.details as ReplaceConflictDetails;
    expect(details.conflicts.map((x) => [x.id, x.reason])).toEqual([[oldId, 'apr_overlap']]);
    expect(details.conflicts[0]).toMatchObject({ filename: 'apr-03-01-03-15.xlsx', type: 'apr' });
    expect(await countsFor(p.id, s.accountId)).toEqual(before);

    const ok = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [next], replaces: [oldId] });
    expect(ok.status).toBe(201);
    expect(ok.body.replacedImportIds).toEqual([oldId]);
    expect(ok.body.row.apr.map((x) => x.id)).toEqual([keepId, ok.body.createdImportIds[0]]);
    expect(await totalsOf(oldId)).toEqual([]);
    expect(await totalsOf(ok.body.createdImportIds[0]!)).toHaveLength(2);
    const audit = await auditFor('import', oldId);
    expect(audit.map((x) => x.action)).toEqual(['create', 'delete']);
    expect(JSON.parse(String(audit[1]!.old_value))).toMatchObject({ type: 'apr', asinCount: 2, filename: 'apr-03-01-03-15.xlsx' });
    expect(JSON.parse(String(audit[1]!.new_value))).toEqual({ reason: 'replaced' });
  });

  it('replaces a BR after confirmation', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const first = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [br(s.asins, 1)], replaces: [] });
    const firstId = first.body.createdImportIds[0]!;
    const r = await api.post(url(p.id, s.accountId), { files: [br(s.asins, 2)], replaces: [] });
    expect(r.status).toBe(409);
    expect((r.body.error.details as ReplaceConflictDetails).conflicts.map((x) => x.reason)).toEqual(['br_exists']);
    const ok = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [br(s.asins, 2)], replaces: [firstId] });
    expect(ok.status).toBe(201);
    expect(ok.body.row.br?.id).toBe(ok.body.createdImportIds[0]);
    const totals = await loadPeriodTotals(db(), p.id, [s.accountId]);
    expect(totals.rows[0]).toMatchObject({ salesCents: 4000, units: 6, spendCents: null });
  });

  it('swaps no-ads and APR both ways with confirmation', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const a1 = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-05', s.asins)], replaces: [] });
    const a2 = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-06', '03-09', s.asins)], replaces: [] });
    const aprIds = [a1.body.createdImportIds[0]!, a2.body.createdImportIds[0]!];

    const ask = await api.post(url(p.id, s.accountId, 'no-ads'), { replaces: [] });
    expect(ask.status).toBe(409);
    expect((ask.body.error.details as ReplaceConflictDetails).conflicts.map((x) => [x.id, x.reason])).toEqual(
      aprIds.map((id) => [id, 'apr_exists']),
    );
    // Confirming only one of them is not enough.
    expect((await api.post(url(p.id, s.accountId, 'no-ads'), { replaces: [aprIds[0]] })).status).toBe(409);
    const noAds = await api.post<SaveImportsResponse>(url(p.id, s.accountId, 'no-ads'), { replaces: aprIds });
    expect(noAds.status).toBe(201);
    expect(noAds.body.row.apr).toEqual([]);
    expect(noAds.body.row.noAds?.id).toBe(noAds.body.createdImportIds[0]);
    expect((await loadPeriodTotals(db(), p.id, [s.accountId])).rows).toEqual([]);
    expect((await loadPeriodTotals(db(), p.id, [s.accountId])).coverage[0]).toMatchObject({ noAds: true, aprImportCount: 0 });

    const markerId = noAds.body.createdImportIds[0]!;
    const back = await api.post(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins)], replaces: [] });
    expect(back.status).toBe(409);
    expect((back.body.error.details as ReplaceConflictDetails).conflicts.map((x) => [x.id, x.reason])).toEqual([[markerId, 'no_ads_exists']]);
    const ok = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins)], replaces: [markerId] });
    expect(ok.status).toBe(201);
    expect(ok.body.row.noAds).toBeNull();
    expect(ok.body.row.apr).toHaveLength(1);
  });

  it('rejects replaces ids from another store or period, or not replaced by the save', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const other = await store(1);
    const p = await period(api);
    const p2 = await period(api);
    const foreignStore = await api.post<SaveImportsResponse>(url(p.id, other.accountId), { files: [br(other.asins)], replaces: [] });
    const foreignPeriod = await api.post<SaveImportsResponse>(url(p2.id, s.accountId), { files: [br(s.asins)], replaces: [] });
    const own = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-02', s.asins)], replaces: [] });
    const before = await countsFor(p.id, s.accountId);
    for (const id of [foreignStore.body.createdImportIds[0], foreignPeriod.body.createdImportIds[0]]) {
      const r = await api.post(url(p.id, s.accountId), { files: [br(s.asins)], replaces: [id] });
      expect(r.status).toBe(400);
      expect(r.body.error.details.replaces).toHaveLength(1);
    }
    // An id that no longer exists (deleted or replaced meanwhile) is stale, not a bad request.
    const gone = await api.post(url(p.id, s.accountId), { files: [br(s.asins)], replaces: [999999] });
    expect(gone.status).toBe(409);
    expect(gone.body.error.code).toBe('stale');
    // An own import that this save does not replace (a BR save does not touch the APR).
    const notReplaced = await api.post(url(p.id, s.accountId), { files: [br(s.asins)], replaces: [own.body.createdImportIds[0]] });
    expect(notReplaced.status).toBe(400);
    expect(await countsFor(p.id, s.accountId)).toEqual(before);
    expect((await countsFor(p.id, other.accountId)).imports).toHaveLength(1);
    expect((await countsFor(p2.id, s.accountId)).imports).toHaveLength(1);
  });
});

describe('imports: batching', () => {
  it('stores a large payload across several statements', async () => {
    const { api } = await signedIn();
    const s = await store(300);
    const p = await period(api);
    expect(300).toBeGreaterThan(TOTALS_PER_STATEMENT);
    const r = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins), br(s.asins)], replaces: [] });
    expect(r.status).toBe(201);
    const [aprId, brId] = r.body.createdImportIds;
    const aprTotals = await totalsOf(aprId!);
    expect(aprTotals).toHaveLength(300);
    expect(aprTotals.map((t) => t.asin)).toEqual([...s.asins].sort());
    expect(aprTotals.map((t) => t.spend_cents)).toEqual(s.asins.map((_, i) => 100 + i));
    expect(new Set(aprTotals.map((t) => t.import_id))).toEqual(new Set([aprId]));
    const brTotals = await totalsOf(brId!);
    expect(brTotals).toHaveLength(300);
    expect(new Set(brTotals.map((t) => t.import_id))).toEqual(new Set([brId]));
    const sums = await loadPeriodTotals(db(), p.id, [s.accountId]);
    expect(sums.rows).toHaveLength(300);
    expect(sums.rows.reduce((n, x) => n + (x.spendCents ?? 0), 0)).toBe(300 * 100 + (299 * 300) / 2);
  });

  it('is all-or-nothing when a statement fails mid-batch', async () => {
    const { api } = await signedIn();
    const s = await store(300);
    const p = await period(api);
    const old = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins.slice(0, 5))], replaces: [] });
    const oldId = old.body.createdImportIds[0]!;
    const before = await countsFor(p.id, s.accountId);
    const auditAll = (await env.DB.prepare('SELECT count(*) AS n FROM audit_log').first<{ n: number }>())!.n;

    // Force a failure in the second totals chunk of the second file, after deletes and the first file's rows ran.
    const failing = s.asins[250]!;
    await env.DB.prepare(
      `CREATE TRIGGER fail_one_asin BEFORE INSERT ON import_totals WHEN NEW.asin = '${failing}' AND NEW.sales_cents IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'forced failure'); END`,
    ).run();
    try {
      const r = await api.post(url(p.id, s.accountId), {
        files: [apr(p, '03-01', '03-31', s.asins), br(s.asins)],
        replaces: [oldId],
      });
      expect(r.status).toBe(500);
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_one_asin').run();
    }
    expect(await countsFor(p.id, s.accountId)).toEqual(before);
    expect(await totalsOf(oldId)).toHaveLength(5);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM audit_log').first<{ n: number }>())!.n).toBe(auditAll);

    // The same save goes through once the failure is gone.
    const ok = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins), br(s.asins)], replaces: [oldId] });
    expect(ok.status).toBe(201);
  });

  it('the stale guard aborts a batch when the store changed after the read', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const first = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [br(s.asins)], replaces: [] });
    const firstId = first.body.createdImportIds[0]!;
    const d1 = env.DB;
    const probe = () =>
      d1.prepare("INSERT INTO audit_log (action, entity, entity_id) VALUES ('create', 'guard_probe', ?)").bind(String(p.id));

    // Nothing changed since the "read": the guard passes and the rest of the batch runs.
    await d1.batch([staleGuard(d1, p.id, s.accountId, firstId, [firstId]), probe()]);
    expect(await auditFor('guard_probe', p.id)).toHaveLength(1);

    // A newer import for the same store and period (a concurrent save) aborts everything.
    const competing = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-02', s.asins)], replaces: [] });
    let err: unknown;
    await d1.batch([staleGuard(d1, p.id, s.accountId, firstId, [firstId]), probe()]).catch((e: unknown) => (err = e));
    expect(isStaleGuardError(err)).toBe(true);
    expect(await auditFor('guard_probe', p.id)).toHaveLength(1);

    // A replaced import that is already gone aborts too.
    const maxNow = competing.body.createdImportIds[0]!;
    await api.del(`/api/imports/${firstId}`);
    err = undefined;
    await d1.batch([staleGuard(d1, p.id, s.accountId, maxNow, [firstId]), probe()]).catch((e: unknown) => (err = e));
    expect(isStaleGuardError(err)).toBe(true);
    expect(await auditFor('guard_probe', p.id)).toHaveLength(1);
  });
});

describe('imports: deleting', () => {
  it('deletes one import with its totals and audits it', async () => {
    const { api, user } = await signedIn();
    const s = await store(2);
    const p = await period(api);
    const r = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins), br(s.asins)], replaces: [] });
    const [aprId, brId] = r.body.createdImportIds;
    const d = await api.del<DeleteImportsResponse>(`/api/imports/${aprId}`);
    expect(d.status).toBe(200);
    expect(d.body.deletedImportIds).toEqual([aprId]);
    expect(d.body.row).toMatchObject({ accountId: s.accountId, apr: [], status: 'partial' });
    expect(d.body.row?.br?.id).toBe(brId);
    expect(await totalsOf(aprId!)).toEqual([]);
    expect(await totalsOf(brId!)).toHaveLength(2);
    const audit = await auditFor('import', aprId!);
    expect(audit[1]).toMatchObject({ action: 'delete', user_id: user.id });
    expect(JSON.parse(String(audit[1]!.old_value))).toMatchObject({ type: 'apr', asinCount: 2, accountName: expect.stringMatching(/^Imp store/) });
    expect((await api.del(`/api/imports/${aprId}`)).status).toBe(404);
  });

  it('deletes a no-ads marker through the generic delete', async () => {
    const { api } = await signedIn();
    const s = await store(1);
    const p = await period(api);
    const r = await api.post<SaveImportsResponse>(url(p.id, s.accountId, 'no-ads'), { replaces: [] });
    const d = await api.del<DeleteImportsResponse>(`/api/imports/${r.body.createdImportIds[0]}`);
    expect(d.status).toBe(200);
    expect(d.body.row).toMatchObject({ noAds: null, status: 'missing' });
  });

  it("deletes one store's imports for the period", async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const other = await store(1);
    const p = await period(api);
    const r = await api.post<SaveImportsResponse>(url(p.id, s.accountId), {
      files: [apr(p, '03-01', '03-10', s.asins), apr(p, '03-11', '03-31', s.asins), br(s.asins)],
      replaces: [],
    });
    await api.post(url(p.id, other.accountId), { files: [br(other.asins)], replaces: [] });
    const d = await api.del<DeleteImportsResponse>(url(p.id, s.accountId));
    expect(d.status).toBe(200);
    expect([...d.body.deletedImportIds].sort()).toEqual([...r.body.createdImportIds].sort());
    expect(d.body.row).toMatchObject({ apr: [], br: null, status: 'missing' });
    expect(await countsFor(p.id, s.accountId)).toMatchObject({ imports: [], totals: 0 });
    expect((await countsFor(p.id, other.accountId)).imports).toHaveLength(1);
    for (const id of r.body.createdImportIds) {
      const audit = await auditFor('import', id);
      expect(audit.at(-1)).toMatchObject({ action: 'delete' });
      expect(JSON.parse(String(audit.at(-1)!.new_value))).toEqual({ reason: 'store imports deleted' });
    }
    // Nothing left: still fine.
    expect((await api.del<DeleteImportsResponse>(url(p.id, s.accountId))).body.deletedImportIds).toEqual([]);
  });

  it('deletes a whole period with its imports and totals', async () => {
    const { api } = await signedIn();
    const s = await store(2);
    const other = await store(1);
    const p = await period(api);
    const keepPeriod = await period(api);
    const a = await api.post<SaveImportsResponse>(url(p.id, s.accountId), { files: [apr(p, '03-01', '03-31', s.asins)], replaces: [] });
    const b = await api.post<SaveImportsResponse>(url(p.id, other.accountId), { files: [br(other.asins)], replaces: [] });
    const kept = await api.post<SaveImportsResponse>(url(keepPeriod.id, s.accountId), { files: [br(s.asins)], replaces: [] });
    const d = await api.del(`/api/periods/${p.id}`);
    expect(d.status).toBe(200);
    expect([...d.body.deletedImportIds].sort()).toEqual([...a.body.createdImportIds, ...b.body.createdImportIds].sort());
    expect((await api.get(`/api/periods/${p.id}`)).status).toBe(404);
    expect(await totalsOf(a.body.createdImportIds[0]!)).toEqual([]);
    expect(await totalsOf(b.body.createdImportIds[0]!)).toEqual([]);
    expect(await totalsOf(kept.body.createdImportIds[0]!)).toHaveLength(2);
    const periodAudit = await auditFor('period', p.id);
    expect(periodAudit.map((x) => x.action)).toEqual(['create', 'delete']);
    expect(JSON.parse(String(periodAudit[1]!.old_value))).toMatchObject({ startDate: p.startDate, endDate: p.endDate });
    const importAudit = await auditFor('import', a.body.createdImportIds[0]!);
    expect(JSON.parse(String(importAudit.at(-1)!.new_value))).toEqual({ reason: 'period deleted' });
    // The same range can be created again.
    expect((await api.post('/api/periods', { startDate: p.startDate, endDate: p.endDate })).status).toBe(201);
  });
});
