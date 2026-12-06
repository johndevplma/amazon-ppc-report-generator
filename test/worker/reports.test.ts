import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { AprFileUpload, BrFileUpload, SaveImportsResponse } from '../../src/shared/imports-api';
import { computeReport, emptyContent, inputsDigest, type ReportInputs, type V2Content } from '../../src/shared/reports';
import {
  REPORT_CONTENT_MAX_BYTES,
  type ReportDetail,
  type ReportListResponse,
  type ReportResponse,
  type SaveReportContentResponse,
} from '../../src/shared/reports-api';
import { auditFor, client, signedIn } from './helpers';

type Api = Awaited<ReturnType<typeof signedIn>>['api'];

let seq = 0;
async function insert(q: string, ...args: unknown[]) {
  const r = await env.DB.prepare(`${q} RETURNING id`).bind(...args).first<{ id: number }>();
  return r!.id;
}

/** Brand with 2 ASINs listed in store s1 (a1, a2) and store s2 (a1); periods cur + prev; imports for cur via the API. */
async function setup(api: Api) {
  const s = ++seq;
  const brandId = await insert('INSERT INTO brands (name) VALUES (?)', `Rep brand ${s}`);
  const s1 = await insert('INSERT INTO accounts (name) VALUES (?)', `Rep store A ${s}`);
  const s2 = await insert('INSERT INTO accounts (name) VALUES (?)', `Rep store B ${s}`);
  const a1 = `B0RP${String(s * 10 + 1).padStart(6, '0')}`;
  const a2 = `B0RP${String(s * 10 + 2).padStart(6, '0')}`;
  const a1Id = await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', a1, brandId);
  const a2Id = await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', a2, brandId);
  const l11 = await insert('INSERT INTO listings (account_id, asin_id) VALUES (?, ?)', s1, a1Id);
  await insert('INSERT INTO listings (account_id, asin_id) VALUES (?, ?)', s1, a2Id);
  await insert('INSERT INTO listings (account_id, asin_id) VALUES (?, ?)', s2, a1Id);
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-01-01', 40)", l11);
  await insert("INSERT INTO asin_buybox (asin_id, as_of, owner_text, sellers, our_price_cents) VALUES (?, '2026-01-01', 'Rival', 3, 2500)", a1Id);
  // Reports need a sheet sync (master data comes from the sheet).
  const syncId = await insert("INSERT INTO sheet_syncs (source, at) VALUES ('upload', ?)", `2026-12-0${(s % 9) + 1}T10:00:00.000Z`);

  const y = 2300 + s;
  const mk = async (start: string, end: string) => {
    const r = await api.post('/api/periods', { startDate: `${y}-${start}`, endDate: `${y}-${end}` });
    expect(r.status).toBe(201);
    return r.body as { id: number; startDate: string; endDate: string };
  };
  const cur = await mk('03-01', '03-14');
  const prev = await mk('02-15', '02-28');

  const aprFile: AprFileUpload = {
    type: 'apr',
    filename: 'apr.xlsx',
    coveredStart: cur.startDate,
    coveredEnd: cur.endDate,
    rowCount: 2,
    usedRowCount: 2,
    warnings: [],
    excludedAsins: [],
    totals: [
      { asin: a1, spendCents: 1000, adSalesCents: 4000, clicks: 10, impressions: 500 },
      { asin: a2, spendCents: 1000, adSalesCents: 1000, clicks: 10, impressions: 500 },
    ],
  };
  const brFile: BrFileUpload = {
    type: 'br',
    filename: 'br.csv',
    rowCount: 2,
    usedRowCount: 2,
    warnings: [],
    excludedAsins: [],
    totals: [
      { asin: a1, salesCents: 10000, units: 10 },
      { asin: a2, salesCents: 10000, units: 10 },
    ],
  };
  const saved = await api.post<SaveImportsResponse>(`/api/periods/${cur.id}/accounts/${s1}/imports`, {
    files: [aprFile, brFile],
    replaces: [],
  });
  expect(saved.status).toBe(201);
  const [aprImportId, brImportId] = saved.body.createdImportIds as [number, number];
  return { brandId, s1, s2, a1, a2, a1Id, l11, cur, prev, aprImportId, brImportId, brandName: `Rep brand ${s}`, syncId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const createBrand = (api: Api, d: Setup, extra: Record<string, unknown> = {}) =>
  api.post<ReportDetail>('/api/reports', {
    type: 'v2_brand',
    brandId: d.brandId,
    periodId: d.cur.id,
    comparePeriodId: d.prev.id,
    ...extra,
  });

async function dbRow(id: number) {
  return env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(id).first<Record<string, unknown>>();
}

const text = (s: string) => [{ type: 'p' as const, runs: [{ text: s }] }];

/** Finalize as the UI does: with the digest of the inputs the user is looking at (fetched now). */
async function finalize(api: Api, id: number) {
  const got = await api.get<ReportResponse>(`/api/reports/${id}`);
  const digest = got.status === 200 ? await inputsDigest(got.body.inputs) : '0'.repeat(64);
  return api.post(`/api/reports/${id}/finalize`, { inputsDigest: digest });
}

describe('reports API', () => {
  it('409 no_sync when the sheet was never synced', async () => {
    const { api } = await signedIn();
    const brandId = await insert('INSERT INTO brands (name) VALUES (?)', 'No sync brand');
    const p = await api.post('/api/periods', { startDate: '2299-01-01', endDate: '2299-01-14' });
    const r = await api.post('/api/reports', { type: 'v2_brand', brandId, periodId: p.body.id, comparePeriodId: null });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('no_sync');
    expect((await env.DB.prepare('SELECT count(*) AS n FROM reports').first<{ n: number }>())!.n).toBe(0);
  });

  it('records the last sheet sync; store reports of inactive stores are refused (409 store_inactive)', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const r = await createBrand(api, d);
    expect(r.status).toBe(201);
    const sync = await env.DB.prepare('SELECT id, at FROM sheet_syncs ORDER BY id DESC LIMIT 1').first<{ id: number; at: string }>();
    expect((await dbRow(r.body.id))!.sheet_sync_id).toBe(sync!.id);
    expect(r.body.sheetSyncAt).toBe(sync!.at);
    expect((await api.get<ReportResponse>(`/api/reports/${r.body.id}`)).body.report.sheetSyncAt).toBe(sync!.at);
    // Older reports (no sync recorded): null.
    await env.DB.prepare('UPDATE reports SET sheet_sync_id = NULL WHERE id = ?').bind(r.body.id).run();
    expect((await api.get<ReportResponse>(`/api/reports/${r.body.id}`)).body.report.sheetSyncAt).toBeNull();

    await env.DB.prepare("UPDATE accounts SET inactive_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").bind(d.s2).run();
    const store = await api.post('/api/reports', { type: 'v2_store', accountId: d.s2, periodId: d.cur.id, comparePeriodId: null });
    expect(store.status).toBe(409);
    expect(store.body.error.code).toBe('store_inactive');
  });

  it('finalize and duplicate record the last sync; duplicate applies the create checks (store_inactive, no_sync)', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const created = await api.post<ReportDetail>('/api/reports', { type: 'v2_store', accountId: d.s1, periodId: d.cur.id, comparePeriodId: null });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await dbRow(id))!.sheet_sync_id).toBe(d.syncId);

    // A newer sync before finalize: the frozen report records it (the master data it froze).
    const later = await insert("INSERT INTO sheet_syncs (source, at) VALUES ('google', '2026-12-10T10:00:00.000Z')");
    expect((await finalize(api, id)).status).toBe(200);
    expect((await dbRow(id))!.sheet_sync_id).toBe(later);
    expect((await api.get<ReportResponse>(`/api/reports/${id}`)).body.report.sheetSyncAt).toBe('2026-12-10T10:00:00.000Z');

    // Duplicate of a store that left the sheet: refused like create.
    await env.DB.prepare("UPDATE accounts SET inactive_at = '2026-12-11T00:00:00.000Z' WHERE id = ?").bind(d.s1).run();
    const refused = await api.post(`/api/reports/${id}/duplicate`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('store_inactive');
    await env.DB.prepare('UPDATE accounts SET inactive_at = NULL WHERE id = ?').bind(d.s1).run();

    const newest = await insert("INSERT INTO sheet_syncs (source, at) VALUES ('google', '2026-12-12T10:00:00.000Z')");
    const dup = await api.post<ReportDetail>(`/api/reports/${id}/duplicate`);
    expect(dup.status).toBe(201);
    expect((await dbRow(dup.body.id))!.sheet_sync_id).toBe(newest);
    expect(dup.body.sheetSyncAt).toBe('2026-12-12T10:00:00.000Z');

    // Never synced (all syncs gone): finalize and duplicate are refused with no_sync, nothing changes.
    await env.DB.batch([env.DB.prepare('UPDATE reports SET sheet_sync_id = NULL'), env.DB.prepare('DELETE FROM sheet_syncs')]);
    const noSyncDup = await api.post(`/api/reports/${id}/duplicate`);
    expect(noSyncDup.status).toBe(409);
    expect(noSyncDup.body.error.code).toBe('no_sync');
    const noSyncFinal = await finalize(api, dup.body.id);
    expect(noSyncFinal.status).toBe(409);
    expect(noSyncFinal.body.error.code).toBe('no_sync');
    expect((await dbRow(dup.body.id))!.status).toBe('draft');
  });

  it('a final report frozen with version-1 inputs serves them converted, with model null', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    expect((await finalize(api, id)).status).toBe(200);
    const v1 = {
      version: 1,
      type: 'v2_brand',
      scope: { kind: 'brand', id: d.brandId, name: d.brandName },
      period: { id: d.cur.id, start: d.cur.startDate, end: d.cur.endDate },
      compare: null,
      generatedAt: '2026-11-01T00:00:00.000Z',
      listings: [
        {
          listingId: d.l11, accountId: d.s1, accountName: 'S1', asin: d.a1, description: '', brandName: d.brandName,
          status: 'Active', statusAsOf: '2026-01-01', inventory: 40, inventoryAsOf: '2026-01-01',
          campaigns: { active: 2, allAuto: 1, autoCl: 0, catchAllAuto: 0, br: 0, ph: 0, pat: 0, skw: 1 }, campaignsAsOf: '2026-01-01',
          priceCents: 2500, priceAsOf: '2026-01-01',
        },
      ],
      buyBox: { [d.a1]: { ownerName: 'Rival', priceCents: null, sellers: 3, asOf: '2026-01-01' } },
      totals: { current: [], previous: [] },
      coverage: { current: [], previous: [] },
    };
    const oldModel = { ...computeReport((await api.get<ReportResponse>(`/api/reports/${id}`)).body.inputs), campaignTypes: undefined };
    await env.DB.prepare('UPDATE reports SET frozen_inputs = ?, frozen_model = ? WHERE id = ?')
      .bind(JSON.stringify(v1), JSON.stringify(oldModel), id)
      .run();
    const got = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect(got.model).toBeNull();
    expect(got.inputs.version).toBe(2);
    expect(got.inputs.campaignTypes).toEqual(['All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW']);
    expect(got.inputs.listings[0]!.campaigns).toEqual({ active: 2, counts: [1, 0, 0, 0, 0, 0, 1] });
    expect(got.inputs.buyBox[d.a1]).toEqual({ ownerName: 'Rival', priceCents: null, sellers: 3, ourPriceCents: 2500 });
  });

  it('requires a session', async () => {
    const anon = client();
    expect((await anon.get('/api/reports')).status).toBe(401);
    expect((await anon.get('/api/reports/1')).status).toBe(401);
    expect((await anon.post('/api/reports', {})).status).toBe(401);
  });

  it('creates a draft with empty content, validating scope and periods', async () => {
    const { api, user } = await signedIn();
    const d = await setup(api);

    const r = await createBrand(api, d);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      type: 'v2_brand',
      scope: { kind: 'brand', id: d.brandId, name: d.brandName },
      periodId: d.cur.id,
      periodStart: d.cur.startDate,
      periodEnd: d.cur.endDate,
      comparePeriodId: d.prev.id,
      compareStart: d.prev.startDate,
      status: 'draft',
      createdBy: { id: user.id },
      finalizedAt: null,
      finalizedBy: null,
      duplicatedFrom: null,
      periodDeleted: false,
      compareDeleted: false,
    });
    const got = await api.get<ReportResponse>(`/api/reports/${r.body.id}`);
    expect(got.body.content).toEqual(emptyContent('v2_brand', { start: d.prev.startDate, end: d.prev.endDate }));
    const audit = await auditFor('report', r.body.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'create', user_id: user.id });

    // Validation.
    expect((await api.post('/api/reports', { type: 'v2_store', brandId: d.brandId, periodId: d.cur.id, comparePeriodId: null })).status).toBe(400);
    expect((await api.post('/api/reports', { type: 'v1_brand', accountId: d.s1, periodId: d.cur.id, comparePeriodId: null })).status).toBe(400);
    expect((await api.post('/api/reports', { type: 'v1_brand', brandId: d.brandId, accountId: d.s1, periodId: d.cur.id, comparePeriodId: null })).status).toBe(400);
    expect((await createBrand(api, d, { comparePeriodId: d.cur.id })).status).toBe(400);
    expect((await createBrand(api, d, { type: 'bogus' })).status).toBe(400);
    expect((await createBrand(api, d, { brandId: 999999 })).status).toBe(404);
    expect((await createBrand(api, d, { periodId: 999999 })).status).toBe(404);
    expect((await createBrand(api, d, { comparePeriodId: 999998 })).status).toBe(404);
    const deletedBrand = await insert("INSERT INTO brands (name, deleted_at) VALUES (?, '2026-01-01')", `Gone ${seq}`);
    expect((await createBrand(api, d, { brandId: deletedBrand })).status).toBe(404);

    const store = await api.post<ReportDetail>('/api/reports', { type: 'v2_store', accountId: d.s1, periodId: d.cur.id, comparePeriodId: null });
    expect(store.status).toBe(201);
    expect(store.body.scope).toEqual({ kind: 'store', id: d.s1, name: `Rep store A ${seq}` });
    expect(store.body.compareStart).toBeNull();
  });

  it('new reports never copy text from earlier reports of the same scope; the same type + scope + period may exist twice', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const first = (await createBrand(api, d)).body;
    const filled: V2Content = { ...emptyContent('v2_brand', null), overallSummary: text('Great period') };
    expect((await api.put(`/api/reports/${first.id}/content`, { content: filled })).status).toBe(200);
    expect((await finalize(api, first.id)).status).toBe(200);

    const second = await createBrand(api, d);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.id);
    const got = await api.get<ReportResponse>(`/api/reports/${second.body.id}`);
    expect(got.body.content).toEqual(emptyContent('v2_brand', { start: d.prev.startDate, end: d.prev.endDate }));
  });

  it('GET returns live inputs for a draft, matching what computeReport needs', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    const got = await api.get<ReportResponse>(`/api/reports/${id}`);
    expect(got.status).toBe(200);
    const inputs = got.body.inputs;
    expect(inputs.scope).toEqual({ kind: 'brand', id: d.brandId, name: d.brandName });
    expect(inputs.period).toEqual({ id: d.cur.id, start: d.cur.startDate, end: d.cur.endDate });
    expect(inputs.listings).toHaveLength(3);
    const model = computeReport(inputs);
    expect(model.overall.totalRevenue.current).toBe(20000);
    expect(model.overall.tacos.current).toBeCloseTo(2000 / 20000, 10);
    // s2 has no files: its a1 listing is unknown, not zero.
    expect(inputs.coverage.current.find((c) => c.accountId === d.s2)).toMatchObject({ apr: 'missing', br: 'missing' });
    expect((await api.get('/api/reports/999999')).status).toBe(404);
  });

  it('finalize freezes numbers, master values and text; Duplicate sees the new data and copies the text', async () => {
    const { api, user } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    const content: V2Content = { ...emptyContent('v2_brand', null), overallSummary: text('Frozen words'), comparisonNote: 'My note' };
    expect((await api.put(`/api/reports/${id}/content`, { content })).status).toBe(200);
    const before = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;

    const fin = await finalize(api, id);
    expect(fin.status).toBe(200);
    expect(fin.body).toMatchObject({ status: 'final', finalizedBy: { id: user.id } });
    expect(fin.body.finalizedAt).toBeTruthy();
    const frozen = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    const strip = (i: ReportInputs) => ({ ...i, generatedAt: '' });
    expect(strip(frozen.inputs)).toEqual(strip(before.inputs));
    expect(frozen.content).toEqual(before.content);
    const frozenModel = computeReport(frozen.inputs);
    expect(frozenModel.overall.totalRevenue.current).toBe(20000);
    // The Worker computed and stored the model at finalize; the GET serves it.
    const row = await dbRow(id);
    expect(JSON.parse(row!.frozen_model as string)).toEqual(computeReport(JSON.parse(row!.frozen_inputs as string) as ReportInputs));
    expect(frozen.model).toEqual(frozenModel);
    expect(before.model).toBeNull();

    // Change everything the numbers come from.
    expect((await api.del(`/api/imports/${d.aprImportId}`)).status).toBe(200);
    const newBr: BrFileUpload = {
      type: 'br',
      filename: 'br2.csv',
      rowCount: 1,
      usedRowCount: 1,
      warnings: [],
      excludedAsins: [],
      totals: [{ asin: d.a1, salesCents: 99900, units: 99 }],
    };
    expect(
      (await api.post(`/api/periods/${d.cur.id}/accounts/${d.s1}/imports`, { files: [newBr], replaces: [d.brImportId] })).status,
    ).toBe(201);
    await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-06-01', 3)", d.l11);
    await insert("INSERT INTO asin_buybox (asin_id, as_of, owner_account_id, sellers, our_price_cents) VALUES (?, '2026-06-01', ?, 1, 1111)", d.a1Id, d.s1);
    await env.DB.prepare('UPDATE brands SET name = ? WHERE id = ?').bind(`${d.brandName} renamed`, d.brandId).run();

    const after = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect(after.inputs).toEqual(frozen.inputs);
    expect(after.content).toEqual(frozen.content);
    expect(after.report.scope.name).toBe(d.brandName);
    expect(computeReport(after.inputs)).toEqual(frozenModel);
    expect(after.model).toEqual(frozenModel);
    expect((await dbRow(id))!.frozen_model).toBe(row!.frozen_model);

    // Duplicate: new draft, same type/scope/periods, the text, and LIVE data.
    const dup = await api.post<ReportDetail>(`/api/reports/${id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body).toMatchObject({
      type: 'v2_brand',
      status: 'draft',
      scope: { kind: 'brand', id: d.brandId, name: `${d.brandName} renamed` },
      periodId: d.cur.id,
      comparePeriodId: d.prev.id,
      duplicatedFrom: id,
      finalizedAt: null,
    });
    const dupGot = (await api.get<ReportResponse>(`/api/reports/${dup.body.id}`)).body;
    expect(dupGot.content).toEqual(frozen.content);
    const l11 = dupGot.inputs.listings.find((l) => l.listingId === d.l11)!;
    expect(l11).toMatchObject({ inventory: 3 });
    expect(dupGot.inputs.buyBox[d.a1]).toMatchObject({ ownerName: `Rep store A ${seq}`, sellers: 1, ourPriceCents: 1111 });
    const dupModel = computeReport(dupGot.inputs);
    expect(dupModel.overall.totalRevenue.current).toBe(99900);
    expect(dupModel.overall.adSpend.current).toBeNull();
    const dupAudit = await auditFor('report', dup.body.id);
    expect(dupAudit[0]).toMatchObject({ action: 'create' });
    expect(JSON.parse(dupAudit[0]!.new_value as string)).toMatchObject({ duplicatedFrom: id });
  });

  it('the lock is server-side: no content save, no second finalize; DB unchanged', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    expect((await finalize(api, id)).status).toBe(200);
    const row = await dbRow(id);

    const put = await api.put(`/api/reports/${id}/content`, { content: { overallSummary: text('sneaky') } });
    expect(put.status).toBe(409);
    expect(put.body.error.code).toBe('locked');
    const again = await finalize(api, id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('locked');
    expect(await dbRow(id)).toEqual(row);
    expect((await auditFor('report', id)).map((a) => a.field)).toEqual([null, 'status']);
  });

  it('duplicate only from a finalized report; the original stays untouched', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    const dr = await api.post(`/api/reports/${id}/duplicate`);
    expect(dr.status).toBe(409);
    expect(dr.body.error.code).toBe('not_final');

    await api.put(`/api/reports/${id}/content`, { content: { overallSummary: text('Original') } });
    await finalize(api, id);
    const row = await dbRow(id);
    const dup = await api.post<ReportDetail>(`/api/reports/${id}/duplicate`);
    expect(dup.status).toBe(201);
    // Editing the copy does not touch the original.
    expect((await api.put(`/api/reports/${dup.body.id}/content`, { content: { overallSummary: text('Copy edited') } })).status).toBe(200);
    expect(await dbRow(id)).toEqual(row);
    expect(row).toMatchObject({ status: 'final' });
  });

  it('content saves: normalized, size-capped, optimistic check, audited with a summary only', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const created = (await createBrand(api, d)).body;
    const id = created.id;

    const s1 = await api.put<SaveReportContentResponse>(`/api/reports/${id}/content`, {
      content: { overallSummary: 'Line one\nLine two', junk: 'dropped' },
      expectedUpdatedAt: created.updatedAt,
    });
    expect(s1.status).toBe(200);
    expect(s1.body.changed).toBe(true);
    expect(s1.body.updatedAt > created.updatedAt).toBe(true);
    const stored = JSON.parse((await dbRow(id))!.content as string);
    expect(stored.kind).toBe('v2');
    expect(stored.junk).toBeUndefined();
    expect(stored.overallSummary).toEqual([...text('Line one'), ...text('Line two')]);

    // Another tab still holding the old updatedAt.
    const stale = await api.put(`/api/reports/${id}/content`, { content: { overallSummary: 'Other tab' }, expectedUpdatedAt: created.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('stale');
    // Same content again: nothing written.
    const same = await api.put<SaveReportContentResponse>(`/api/reports/${id}/content`, {
      content: stored,
      expectedUpdatedAt: s1.body.updatedAt,
    });
    expect(same.body).toEqual({ updatedAt: s1.body.updatedAt, changed: false });
    // Without expectedUpdatedAt: last write wins.
    expect((await api.put(`/api/reports/${id}/content`, { content: { overallSummary: 'LWW' } })).status).toBe(200);

    const big = 'x'.repeat(REPORT_CONTENT_MAX_BYTES);
    const tooBig = await api.put(`/api/reports/${id}/content`, { content: { overallSummary: big } });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error.code).toBe('too_large');
    expect((await api.put(`/api/reports/${id}/content`, { content: 'nope' })).status).toBe(400);

    const audit = (await auditFor('report', id)).filter((a) => a.field === 'content');
    expect(audit).toHaveLength(2);
    const nv = JSON.parse(audit[0]!.new_value as string);
    expect(Object.keys(nv).sort()).toEqual(['chars', 'sha256']);
  });

  it('deletes drafts and finalized reports, audited', async () => {
    const { api, user } = await signedIn();
    const d = await setup(api);
    const draft = (await createBrand(api, d)).body.id;
    const fin = (await createBrand(api, d)).body.id;
    await finalize(api, fin);

    for (const [id, status] of [[draft, 'draft'], [fin, 'final']] as const) {
      const r = await api.del(`/api/reports/${id}`);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ id });
      expect((await api.get(`/api/reports/${id}`)).status).toBe(404);
      const del = (await auditFor('report', id)).at(-1)!;
      expect(del).toMatchObject({ action: 'delete', user_id: user.id });
      expect(JSON.parse(del.old_value as string)).toMatchObject({
        type: 'v2_brand',
        scope: { kind: 'brand', id: d.brandId },
        periodStart: d.cur.startDate,
        status,
      });
    }
    expect((await api.del(`/api/reports/${draft}`)).status).toBe(404);
  });

  it('list filters by type, brand, store, period and status, newest first', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const a = (await createBrand(api, d)).body.id;
    const b = (await createBrand(api, d, { type: 'v1_brand', periodId: d.prev.id, comparePeriodId: null })).body.id;
    const c = (await api.post<ReportDetail>('/api/reports', { type: 'v2_store', accountId: d.s2, periodId: d.cur.id, comparePeriodId: null })).body.id;
    await finalize(api, a);

    const ids = async (q: string) => (await api.get<ReportListResponse>(`/api/reports${q}`)).body.items.map((i) => i.id);
    expect((await ids('')).slice(0, 3)).toEqual([c, b, a]);
    expect(await ids(`?brandId=${d.brandId}`)).toEqual([b, a]);
    expect(await ids(`?accountId=${d.s2}`)).toEqual([c]);
    expect(await ids(`?brandId=${d.brandId}&type=v1_brand`)).toEqual([b]);
    expect(await ids(`?periodId=${d.prev.id}`)).toEqual([b]);
    expect(await ids(`?brandId=${d.brandId}&status=final`)).toEqual([a]);
    expect(await ids(`?accountId=${d.s2}&status=final`)).toEqual([]);
    expect((await api.get('/api/reports?status=nope')).status).toBe(400);
    const item = (await api.get<ReportListResponse>(`/api/reports?accountId=${d.s2}`)).body.items[0]!;
    expect(item).toMatchObject({ type: 'v2_store', scope: { kind: 'store', id: d.s2 }, status: 'draft', compareStart: null });
  });

  it('a deleted period: the draft still opens (periodDeleted), the final is unaffected', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const draft = (await createBrand(api, d)).body.id;
    const fin = (await createBrand(api, d)).body.id;
    await finalize(api, fin);
    const finBefore = (await api.get<ReportResponse>(`/api/reports/${fin}`)).body;

    expect((await api.del(`/api/periods/${d.cur.id}`)).status).toBe(200);

    const got = await api.get<ReportResponse>(`/api/reports/${draft}`);
    expect(got.status).toBe(200);
    expect(got.body.report).toMatchObject({ periodId: null, periodDeleted: true, compareDeleted: false, periodStart: d.cur.startDate });
    expect(got.body.inputs.period).toEqual({ id: null, start: d.cur.startDate, end: d.cur.endDate });
    expect(got.body.inputs.totals.current).toEqual([]);
    expect(got.body.inputs.coverage.current.every((c) => c.apr === 'missing' && c.br === 'missing')).toBe(true);
    expect(computeReport(got.body.inputs).overall.totalRevenue.current).toBeNull();

    const finAfter = (await api.get<ReportResponse>(`/api/reports/${fin}`)).body;
    expect(finAfter.inputs).toEqual(finBefore.inputs);
    expect(finAfter.report.periodDeleted).toBe(true);

    // A draft without its period can still be edited, but not finalized (it would freeze empty numbers).
    expect((await api.put(`/api/reports/${draft}/content`, { content: { overallSummary: 'ok' } })).status).toBe(200);
    const refused = await finalize(api, draft);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('period_deleted');
    expect((await api.get<ReportResponse>(`/api/reports/${draft}`)).body.report.status).toBe('draft');
  });

  it('finalize refuses when the comparison period was deleted (409 compare_period_deleted)', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    expect((await api.del(`/api/periods/${d.prev.id}`)).status).toBe(200);
    const got = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect(got.report).toMatchObject({ compareDeleted: true, periodDeleted: false });
    const refused = await finalize(api, id);
    expect(refused.status).toBe(409);
    expect((refused.body as unknown as { error: { code: string } }).error.code).toBe('compare_period_deleted');
    expect(await dbRow(id)).toMatchObject({ status: 'draft', frozen_inputs: null, frozen_model: null });
    expect(await auditFor('report', id)).toHaveLength(1); // the create only
    // A report without a comparison can still be finalized.
    const none = (await createBrand(api, d, { comparePeriodId: null })).body.id;
    expect((await finalize(api, none)).status).toBe(200);
  });

  it('finalize refuses inputs the user has not seen (409 inputs_changed), then accepts the new digest', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    const seen = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    const seenDigest = await inputsDigest(seen.inputs);

    // Missing / malformed digest: 400.
    expect((await api.post(`/api/reports/${id}/finalize`)).status).toBe(400);
    expect((await api.post(`/api/reports/${id}/finalize`, { inputsDigest: 'abc' })).status).toBe(400);

    // Master data changes after the page loaded.
    await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-02-01', 41)", d.l11);
    const refused = await api.post(`/api/reports/${id}/finalize`, { inputsDigest: seenDigest });
    expect(refused.status).toBe(409);
    const err = (refused.body as { error: { code: string; details: { inputsDigest: string } } }).error;
    expect(err.code).toBe('inputs_changed');
    expect(await dbRow(id)).toMatchObject({ status: 'draft', frozen_inputs: null });
    expect(await auditFor('report', id)).toHaveLength(1);

    // After reloading (new numbers on screen) it goes through, and freezes exactly what was shown.
    const reloaded = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect(await inputsDigest(reloaded.inputs)).toBe(err.details.inputsDigest);
    expect((await api.post(`/api/reports/${id}/finalize`, { inputsDigest: err.details.inputsDigest })).status).toBe(200);
    const frozen = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect({ ...frozen.inputs, generatedAt: '' }).toEqual({ ...reloaded.inputs, generatedAt: '' });
    expect(frozen.inputs.listings.find((l) => l.listingId === d.l11)!.inventory).toBe(41); // the newer entry
  });

  it('a final report from before frozen models were stored serves model null (the client computes from inputs)', async () => {
    const { api } = await signedIn();
    const d = await setup(api);
    const id = (await createBrand(api, d)).body.id;
    expect((await finalize(api, id)).status).toBe(200);
    await env.DB.prepare('UPDATE reports SET frozen_model = NULL WHERE id = ?').bind(id).run();
    const got = (await api.get<ReportResponse>(`/api/reports/${id}`)).body;
    expect(got.report.status).toBe('final');
    expect(got.model).toBeNull();
    expect(computeReport(got.inputs).overall.totalRevenue.current).toBe(20000);
  });
});
