import { describe, expect, it } from 'vitest';
import { reportFileName } from '@shared/reports';

describe('reportFileName', () => {
  it('follows the old convention', () => {
    expect(reportFileName('v1_brand', 'Acme Home', '2026-10-16', '2026-10-29')).toBe(
      'Ads Performance Report - Acme Home (Oct 16, 2026 - Oct 29, 2026).pdf',
    );
    expect(reportFileName('v2_brand', 'Acme Home', '2026-10-16', '2026-10-29')).toBe(
      'v2 Ads Performance Report - Acme Home (Oct 16, 2026 - Oct 29, 2026).pdf',
    );
    expect(reportFileName('v2_store', 'Store A', '2026-10-16', '2026-10-29')).toBe(
      'v2 Ads Performance Report - Store A (Oct 16, 2026 - Oct 29, 2026).pdf',
    );
  });

  it('strips illegal characters and drops an empty name', () => {
    expect(reportFileName('v1_brand', ' A/B: "C" <D> | E*? \\ ', '2026-10-16', '2026-10-29')).toBe(
      'Ads Performance Report - AB C D E (Oct 16, 2026 - Oct 29, 2026).pdf',
    );
    expect(reportFileName('v2_store', '/:*', '2026-10-16', '2026-10-29')).toBe('v2 Ads Performance Report (Oct 16, 2026 - Oct 29, 2026).pdf');
  });
});
