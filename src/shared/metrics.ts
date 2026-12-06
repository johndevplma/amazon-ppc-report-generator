/**
 * Metric math shared by the Summary screen (browser), the PDF renderer and the Worker.
 *
 * Rules (firm):
 *  - Money is integer cents while summing. Ratio metrics are plain numbers (TACoS/ACoS/ROAS)
 *    or fractional cents (CPC). Display goes through `formatMetric`, which uses `format.ts`.
 *  - Ratios are ALWAYS recomputed from sums, never averaged. Callers sum the base values
 *    (`BaseSums`) first, with `addBaseSums`, and then call `computeMetricSet`.
 *  - Change = (current - previous) / |previous|. It is null, shown as "-", whenever either side is
 *    missing or previous is 0. A ratio with a zero denominator is null, so it also shows "-".
 *  - Organic Revenue and TACoS combine BR and APR values. They are null when the summed listings do not all cover
 *    the same files (`BaseSums.mixed`), so one store's BR is never netted against another store's APR.
 *  - Never "—", "NaN", "Infinity" or "#VALUE!": every non-finite value is null and formats as "-".
 */
import { DASH, formatCents, formatInt, formatNum2, formatPct } from './format';

/** The 10 card metrics, in card order. */
export const METRIC_KEYS = [
  'totalRevenue',
  'units',
  'organicRevenue',
  'tacos',
  'acos',
  'adSpend',
  'adRevenue',
  'roas',
  'cpc',
  'impressions',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
/** Card metrics plus clicks, which has no card but feeds CPC and the Summary screen. */
export type MetricSetKey = MetricKey | 'clicks';

/** money = integer cents (CPC: fractional cents); int = count; pct = ratio (0.4109 = 41.09%); num = 2dp number. */
export type MetricKind = 'money' | 'int' | 'pct' | 'num';

export interface MetricCard {
  key: MetricKey;
  /** Exact card label. */
  label: string;
  kind: MetricKind;
  /** True when a decrease is good (TACoS, ACoS, Ad Spend, CPC). */
  inverted: boolean;
  /** Card fill in the templates: green #D9EAD3, purple #D9D2E9 (TACoS, ACoS, ROAS). */
  fill: 'green' | 'purple';
}

/** The 10 cards in exact order (row 1 = first 5, row 2 = last 5). */
export const METRIC_CARDS: readonly MetricCard[] = [
  { key: 'totalRevenue', label: 'TOTAL REVENUE', kind: 'money', inverted: false, fill: 'green' },
  { key: 'units', label: 'UNITS SOLD', kind: 'int', inverted: false, fill: 'green' },
  { key: 'organicRevenue', label: 'ORGANIC REV.', kind: 'money', inverted: false, fill: 'green' },
  { key: 'tacos', label: 'TACoS', kind: 'pct', inverted: true, fill: 'purple' },
  { key: 'acos', label: 'ACoS', kind: 'pct', inverted: true, fill: 'purple' },
  { key: 'adSpend', label: 'AD SPEND', kind: 'money', inverted: true, fill: 'green' },
  { key: 'adRevenue', label: 'AD REVENUE', kind: 'money', inverted: false, fill: 'green' },
  { key: 'roas', label: 'ROAS', kind: 'num', inverted: false, fill: 'purple' },
  { key: 'cpc', label: 'CPC', kind: 'money', inverted: true, fill: 'green' },
  { key: 'impressions', label: 'IMPRESSIONS', kind: 'int', inverted: false, fill: 'green' },
];

const KIND: Record<MetricSetKey, MetricKind> = {
  ...(Object.fromEntries(METRIC_CARDS.map((c) => [c.key, c.kind])) as Record<MetricKey, MetricKind>),
  clicks: 'int',
};
const INVERTED = new Set<MetricSetKey>(METRIC_CARDS.filter((c) => c.inverted).map((c) => c.key));

export function metricKind(key: MetricSetKey): MetricKind {
  return KIND[key];
}
export function isInverted(key: MetricSetKey): boolean {
  return INVERTED.has(key);
}

/** Additive base values for one period. null = no data (file missing / no comparison). */
export interface BaseSums {
  /** BR Ordered Product Sales. */
  salesCents: number | null;
  /** BR Units Ordered. */
  units: number | null;
  /** APR spend. */
  spendCents: number | null;
  /** APR 7 Day Total Sales. */
  adSalesCents: number | null;
  clicks: number | null;
  impressions: number | null;
  /**
   * True when the summed listings do not all cover the same files: at least one has its BR values (sales, units)
   * but not its APR values (spend, ad sales), or the reverse. Same-source metrics still sum what is present, but
   * the metrics that combine both sides (Organic Revenue, TACoS) would mix different store sets, so they are null.
   * Absent = false.
   */
  mixed?: boolean;
}
export const BASE_KEYS = ['salesCents', 'units', 'spendCents', 'adSalesCents', 'clicks', 'impressions'] as const;

export const EMPTY_BASE: Readonly<BaseSums> = {
  salesCents: null,
  units: null,
  spendCents: null,
  adSalesCents: null,
  clicks: null,
  impressions: null,
};

const ok = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Sum of the present values; null when none is present. */
export function sumPresent(values: Iterable<number | null | undefined>): number | null {
  let total: number | null = null;
  for (const v of values) if (ok(v)) total = (total ?? 0) + v;
  return total;
}

/** Field-wise sum of base values (present values only; all-missing stays null). `mixed` is true when any input is mixed. */
export function addBaseSums(list: Iterable<BaseSums>): BaseSums {
  const out: BaseSums = { ...EMPTY_BASE };
  let mixed = false;
  for (const b of list) {
    for (const k of BASE_KEYS) out[k] = sumPresent([out[k], b[k]]);
    if (b.mixed) mixed = true;
  }
  if (mixed) out.mixed = true;
  return out;
}

/**
 * Whether one listing's (or store's) base values cover exactly one side: BR present and APR missing, or the reverse.
 * Both present or both missing is not mixed (both-missing simply adds nothing to either side).
 */
export function isOneSided(b: BaseSums): boolean {
  const br = ok(b.salesCents) || ok(b.units);
  const apr = ok(b.spendCents) || ok(b.adSalesCents) || ok(b.clicks) || ok(b.impressions);
  return br !== apr;
}

/** num / den; null when either is missing or den is 0. */
export function ratio(num: number | null | undefined, den: number | null | undefined): number | null {
  if (!ok(num) || !ok(den) || den === 0) return null;
  const r = num / den;
  return Number.isFinite(r) ? r : null;
}

/** Relative change (current - previous) / |previous|; null when either is missing or previous is 0. */
export function relativeChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (!ok(current) || !ok(previous) || previous === 0) return null;
  const r = (current - previous) / Math.abs(previous);
  return Number.isFinite(r) ? r : null;
}

/** The 10 metrics plus clicks for one period, derived from base sums. Money values are cents. */
export type PeriodMetrics = Record<MetricSetKey, number | null>;

/** Organic revenue (sales - ad sales) of base sums; null when a side is missing or the sums are `mixed`. */
export function organicFromBase(b: BaseSums): number | null {
  return !b.mixed && ok(b.salesCents) && ok(b.adSalesCents) ? b.salesCents - b.adSalesCents : null;
}

export function metricsFromBase(b: BaseSums): PeriodMetrics {
  return {
    totalRevenue: b.salesCents,
    units: b.units,
    organicRevenue: organicFromBase(b),
    tacos: b.mixed ? null : ratio(b.spendCents, b.salesCents),
    acos: ratio(b.spendCents, b.adSalesCents),
    adSpend: b.spendCents,
    adRevenue: b.adSalesCents,
    roas: ratio(b.adSalesCents, b.spendCents),
    cpc: ratio(b.spendCents, b.clicks),
    impressions: b.impressions,
    clicks: b.clicks,
  };
}

export interface MetricValue {
  current: number | null;
  previous: number | null;
  change: number | null;
}
export type MetricSet = Record<MetricSetKey, MetricValue>;

/** Current/previous/change for every metric. `previous` = null means no comparison ("None"). */
export function computeMetricSet(current: BaseSums, previous: BaseSums | null): MetricSet {
  const cur = metricsFromBase(current);
  const prev = previous ? metricsFromBase(previous) : null;
  const out = {} as MetricSet;
  for (const key of [...METRIC_KEYS, 'clicks'] as const) {
    const c = cur[key];
    const p = prev ? prev[key] : null;
    out[key] = { current: c, previous: p, change: relativeChange(c, p) };
  }
  return out;
}

// ---------------------------------------------------------------- display

/** Display a metric value: money (cents) "$1,234.56" / "-$26.99", int "18,077", pct "41.09%", num "1.30", missing "-". */
export function formatMetric(key: MetricSetKey, value: number | null | undefined): string {
  return formatByKind(metricKind(key), value);
}

export function formatByKind(kind: MetricKind, value: number | null | undefined): string {
  switch (kind) {
    case 'money':
      return formatCents(value);
    case 'int':
      return formatInt(value);
    case 'pct':
      return formatPct(value);
    case 'num':
      return formatNum2(value);
  }
}

/** good = green #188038, bad = red #D93025, none = default text colour. */
export type ChangeTone = 'good' | 'bad' | 'none';
export const TONE_COLORS: Record<ChangeTone, string | null> = { good: '#188038', bad: '#D93025', none: null };

export interface ChangeDisplay {
  /** "↑ 12.34%", "↓ 3.10%", or "-". */
  text: string;
  arrow: '↑' | '↓' | null;
  tone: ChangeTone;
}

/**
 * Change display. Arrow + space + absolute percent (2 decimals). Exactly 0 shows "↑ 0.00%" with
 * tone 'none' (neither good nor bad). Up is good, except for inverted metrics (TACoS, ACoS, Ad Spend, CPC).
 */
export function changeDisplay(key: MetricSetKey, change: number | null | undefined): ChangeDisplay {
  if (!ok(change)) return { text: DASH, arrow: null, tone: 'none' };
  const up = change >= 0;
  const arrow = up ? '↑' : '↓';
  const text = `${arrow} ${formatPct(Math.abs(change))}`;
  if (change === 0) return { text, arrow, tone: 'none' };
  return { text, arrow, tone: up !== isInverted(key) ? 'good' : 'bad' };
}

export interface MetricCellDisplay {
  current: string;
  previous: string;
  change: ChangeDisplay;
}

/** All three display strings of one card. */
export function metricCell(key: MetricSetKey, v: MetricValue): MetricCellDisplay {
  return {
    current: formatMetric(key, v.current),
    previous: formatMetric(key, v.previous),
    change: changeDisplay(key, v.change),
  };
}
