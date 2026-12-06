import { describe, expect, it } from 'vitest';
import {
  EMPTY_BASE,
  METRIC_CARDS,
  addBaseSums,
  changeDisplay,
  computeMetricSet,
  formatMetric,
  metricCell,
  ratio,
  relativeChange,
  type BaseSums,
  type MetricSetKey,
} from '@shared/metrics';

const base = (over: Partial<BaseSums>): BaseSums => ({ ...EMPTY_BASE, ...over });

describe('METRIC_CARDS', () => {
  it('has the exact order, labels, kinds and inversions', () => {
    expect(METRIC_CARDS.map((c) => c.label)).toEqual([
      'TOTAL REVENUE',
      'UNITS SOLD',
      'ORGANIC REV.',
      'TACoS',
      'ACoS',
      'AD SPEND',
      'AD REVENUE',
      'ROAS',
      'CPC',
      'IMPRESSIONS',
    ]);
    expect(METRIC_CARDS.map((c) => c.kind)).toEqual(['money', 'int', 'money', 'pct', 'pct', 'money', 'money', 'num', 'money', 'int']);
    expect(METRIC_CARDS.filter((c) => c.inverted).map((c) => c.key)).toEqual(['tacos', 'acos', 'adSpend', 'cpc']);
  });
});

describe('ratios from sums', () => {
  it('recomputes ratios from summed bases instead of averaging per-ASIN ratios', () => {
    // ASIN A: ACoS 10%. ASIN B: ACoS 900%. Average of ratios = 455%; from sums = 10000 / 11000 = 90.91%.
    const a = base({ spendCents: 1000, adSalesCents: 10000, salesCents: 20000, clicks: 10, units: 2, impressions: 100 });
    const b = base({ spendCents: 9000, adSalesCents: 1000, salesCents: 1000, clicks: 90, units: 1, impressions: 900 });
    const sum = addBaseSums([a, b]);
    const set = computeMetricSet(sum, null);
    const acosA = 1000 / 10000;
    const acosB = 9000 / 1000;
    expect(set.acos.current).toBeCloseTo(10000 / 11000, 10);
    expect(set.acos.current).not.toBeCloseTo((acosA + acosB) / 2, 3);
    expect(set.tacos.current).toBeCloseTo(10000 / 21000, 10);
    expect(set.roas.current).toBeCloseTo(11000 / 10000, 10);
    expect(set.cpc.current).toBeCloseTo(10000 / 100, 10);
    expect(formatMetric('cpc', set.cpc.current)).toBe('$1.00');
    expect(set.organicRevenue.current).toBe(21000 - 11000);
  });

  it('sums present values only; all-missing stays null', () => {
    const s = addBaseSums([base({ spendCents: 100 }), base({ spendCents: null }), base({ spendCents: 50 })]);
    expect(s.spendCents).toBe(150);
    expect(s.salesCents).toBeNull();
  });
});

describe('change', () => {
  it('is relative to |previous|', () => {
    expect(relativeChange(150, 100)).toBeCloseTo(0.5);
    expect(relativeChange(-50, -100)).toBeCloseTo(0.5); // (-50 - -100) / 100
    expect(relativeChange(-150, -100)).toBeCloseTo(-0.5);
    expect(changeDisplay('organicRevenue', relativeChange(-50, -100)).text).toBe('↑ 50.00%');
  });

  it('formats arrow + space + absolute percent with 2 decimals', () => {
    expect(changeDisplay('totalRevenue', 0.1234).text).toBe('↑ 12.34%');
    expect(changeDisplay('totalRevenue', -0.031).text).toBe('↓ 3.10%');
    expect(changeDisplay('totalRevenue', 0)).toEqual({ text: '↑ 0.00%', arrow: '↑', tone: 'none' });
    expect(changeDisplay('totalRevenue', 12.5).text).toBe('↑ 1,250.00%');
  });

  it('inverts the colour for TACoS, ACoS, Ad Spend and CPC only', () => {
    for (const card of METRIC_CARDS) {
      const up = changeDisplay(card.key, 0.1).tone;
      const down = changeDisplay(card.key, -0.1).tone;
      if (card.inverted) {
        expect([up, down], card.key).toEqual(['bad', 'good']);
      } else {
        expect([up, down], card.key).toEqual(['good', 'bad']);
      }
    }
    expect(['tacos', 'acos', 'adSpend', 'cpc'].every((k) => changeDisplay(k as MetricSetKey, -0.2).tone === 'good')).toBe(true);
  });
});

describe('every "-" case', () => {
  it('previous = 0', () => {
    const set = computeMetricSet(base({ salesCents: 500 }), base({ salesCents: 0 }));
    expect(set.totalRevenue.change).toBeNull();
    expect(metricCell('totalRevenue', set.totalRevenue)).toEqual({
      current: '$5.00',
      previous: '$0.00',
      change: { text: '-', arrow: null, tone: 'none' },
    });
  });

  it('previous missing and current missing', () => {
    const set = computeMetricSet(base({ salesCents: 500 }), base({}));
    expect(metricCell('totalRevenue', set.totalRevenue).previous).toBe('-');
    expect(metricCell('totalRevenue', set.totalRevenue).change.text).toBe('-');
    const set2 = computeMetricSet(base({}), base({ salesCents: 500 }));
    expect(metricCell('totalRevenue', set2.totalRevenue).current).toBe('-');
    expect(metricCell('totalRevenue', set2.totalRevenue).change.text).toBe('-');
  });

  it('compare None', () => {
    const set = computeMetricSet(base({ salesCents: 500, units: 3 }), null);
    for (const [key, v] of Object.entries(set)) {
      expect(v.previous, key).toBeNull();
      expect(metricCell(key as MetricSetKey, v).previous).toBe('-');
      expect(metricCell(key as MetricSetKey, v).change.text).toBe('-');
    }
  });

  it('zero denominators for TACoS, ACoS, ROAS and CPC', () => {
    const set = computeMetricSet(
      base({ salesCents: 0, adSalesCents: 0, spendCents: 0, clicks: 0, units: 0, impressions: 0 }),
      base({ salesCents: 100, adSalesCents: 100, spendCents: 100, clicks: 10, units: 1, impressions: 1 }),
    );
    for (const k of ['tacos', 'acos', 'roas', 'cpc'] as const) {
      expect(set[k].current, k).toBeNull();
      expect(formatMetric(k, set[k].current)).toBe('-');
      expect(changeDisplay(k, set[k].change).text).toBe('-');
    }
    // Spend > 0 with no ad revenue: ACoS "-", ROAS 0.00.
    const s2 = computeMetricSet(base({ spendCents: 500, adSalesCents: 0, salesCents: 0, clicks: 0 }), null);
    expect(formatMetric('acos', s2.acos.current)).toBe('-');
    expect(formatMetric('roas', s2.roas.current)).toBe('0.00');
    expect(formatMetric('tacos', s2.tacos.current)).toBe('-');
    expect(formatMetric('cpc', s2.cpc.current)).toBe('-');
    expect(ratio(1, 0)).toBeNull();
    expect(ratio(null, 1)).toBeNull();
  });
});

describe('formatting', () => {
  it('shows negative organic revenue as is', () => {
    const set = computeMetricSet(base({ salesCents: 1000, adSalesCents: 3699 }), null);
    expect(set.organicRevenue.current).toBe(-2699);
    expect(formatMetric('organicRevenue', set.organicRevenue.current)).toBe('-$26.99');
  });

  it('formats each kind', () => {
    expect(formatMetric('totalRevenue', 216450)).toBe('$2,164.50');
    expect(formatMetric('units', 18077)).toBe('18,077');
    expect(formatMetric('tacos', 0.9774)).toBe('97.74%');
    expect(formatMetric('roas', 1.3)).toBe('1.30');
    expect(formatMetric('cpc', 86.4)).toBe('$0.86');
  });

  it('never emits an em dash, NaN, Infinity or #VALUE!', () => {
    const weird = [NaN, Infinity, -Infinity, null, undefined, 0, -0, 1e-12, -1e-12, 1e15];
    const keys: MetricSetKey[] = [...METRIC_CARDS.map((c) => c.key), 'clicks'];
    const strings: string[] = [];
    for (const k of keys) {
      for (const v of weird) {
        strings.push(formatMetric(k, v), changeDisplay(k, v).text);
      }
    }
    for (const a of weird) for (const b of weird) strings.push(changeDisplay('acos', relativeChange(a, b)).text);
    for (const s of strings) expect(s).not.toMatch(/—|NaN|Infinity|#VALUE!/);
    expect(formatMetric('totalRevenue', NaN)).toBe('-');
    expect(changeDisplay('totalRevenue', Infinity).text).toBe('-');
  });
});
