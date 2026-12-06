/**
 * Local-only check of the import parsers against real Amazon exports (never copy those files into the repo).
 *
 *   npx tsx scripts/check-samples.ts --start 2026-11-14 --end 2026-11-27 "<file>"...
 *
 * Every ASIN in a file is treated as listed under the store (no master data here).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

// tsconfig.node.json (which covers scripts/) does not include src/shared, so the parser module is loaded
// dynamically and typed with the minimal shapes this script uses.
interface AprSums { spendCents: number; adSalesCents: number; clicks: number; impressions: number; rows: number }
interface BrSums { salesCents: number; units: number; rows: number }
interface ImportsModule {
  readTable(data: ArrayBuffer, filename: string): unknown[][];
  detectKind(rows: unknown[][]): { kind: 'apr' | 'br'; headerRow: number } | { kind: null; missing: string[] };
  parseApr(rows: unknown[][], headerRow: number): {
    perAsin: Map<string, AprSums>; dates: string[] | null; dateSource: string; rowCount: number; skippedRows: number;
  };
  parseBr(rows: unknown[][], headerRow: number): {
    perAsin: Map<string, BrSums>; rowCount: number; skippedRows: number; duplicateAsins: string[];
  };
  analyzeFile(
    input: { data: ArrayBuffer; filename: string },
    ctx: { periodStart: string; periodEnd: string; listedAsins: string[]; existing: [] },
  ): { status: string; blockReason?: string; warnings: string[] };
}
const modulePath = '../src/shared/imports/index.ts';
const { analyzeFile, detectKind, parseApr, parseBr, readTable } = (await import(modulePath)) as ImportsModule;

const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatCents = (c: number) => `$${money.format(c / 100)}`;
const formatInt = (n: number) => n.toLocaleString('en-US');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const start = arg('--start');
const end = arg('--end');
const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
if (!start || !end || files.length === 0) {
  console.error('Usage: npx tsx scripts/check-samples.ts --start YYYY-MM-DD --end YYYY-MM-DD <file>...');
  process.exit(1);
}

for (const path of files) {
  const buf = readFileSync(path);
  const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const filename = basename(path);
  console.log(`\n== ${filename}`);
  const rows = readTable(data, filename);
  const det = detectKind(rows);
  if (!det.kind) {
    console.log(`  not recognized; missing: ${det.missing.join(', ')}`);
    continue;
  }
  let listed: string[];
  if (det.kind === 'apr') {
    const p = parseApr(rows, det.headerRow);
    listed = [...p.perAsin.keys()];
    const t = [...p.perAsin.values()].reduce(
      (s, v) => ({ spend: s.spend + v.spendCents, sales: s.sales + v.adSalesCents, clicks: s.clicks + v.clicks, impr: s.impr + v.impressions }),
      { spend: 0, sales: 0, clicks: 0, impr: 0 },
    );
    console.log(`  kind APR, header row ${det.headerRow + 1}, date source ${p.dateSource}`);
    console.log(`  dates: ${p.dates ? `${p.dates[0]} .. ${p.dates[p.dates.length - 1]} (${p.dates.length} distinct)` : 'none'}`);
    console.log(`  rows ${p.rowCount} (skipped ${p.skippedRows}), ASINs ${p.perAsin.size}`);
    console.log(`  spend ${formatCents(t.spend)}, 7 Day Total Sales ${formatCents(t.sales)}, clicks ${formatInt(t.clicks)}, impressions ${formatInt(t.impr)}`);
  } else {
    const p = parseBr(rows, det.headerRow);
    listed = [...p.perAsin.keys()];
    const t = [...p.perAsin.values()].reduce((s, v) => ({ sales: s.sales + v.salesCents, units: s.units + v.units }), { sales: 0, units: 0 });
    console.log(`  kind BR, header row ${det.headerRow + 1}`);
    console.log(`  rows ${p.rowCount} (skipped ${p.skippedRows}), child ASINs ${p.perAsin.size}`);
    console.log(`  Ordered Product Sales ${formatCents(t.sales)}, units ${formatInt(t.units)}`);
    for (const a of p.duplicateAsins) {
      const v = p.perAsin.get(a)!;
      console.log(`  duplicate child ${a}: ${v.rows} rows summed -> sales ${formatCents(v.salesCents)}, units ${v.units}`);
    }
  }
  const an = analyzeFile({ data, filename }, { periodStart: start, periodEnd: end, listedAsins: listed, existing: [] });
  console.log(`  analysis: ${an.status}${an.blockReason ? ` - ${an.blockReason}` : ''}`);
  for (const w of an.warnings) console.log(`  warning: ${w}`);
}
