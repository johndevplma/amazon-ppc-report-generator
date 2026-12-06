import type { SheetSyncCounts, SheetSyncPreview } from '@shared/sheet-sync/types';
import { describe, expect, it } from 'vitest';
import { isNoChange } from '@/features/sync/useSheetSync';

const zero: SheetSyncCounts = {
  storesCreated: 0,
  storesDeactivated: 0,
  storesReactivated: 0,
  brandsCreated: 0,
  asinsCreated: 0,
  asinsUpdated: 0,
  listingsCreated: 0,
  listingsRemoved: 0,
  listingsChanged: 0,
  pricingChanged: 0,
  campaignTypesAdded: 0,
  campaignTypesRemoved: 0,
};
const preview = (counts: Partial<SheetSyncCounts> = {}, needsConfirmation = false): SheetSyncPreview => ({
  counts: { ...zero, ...counts },
  confirmations: { storesAdded: [], storesRemoved: [], campaignTypesAdded: [], campaignTypesRemoved: [], listingsRemoved: [] },
  needsConfirmation,
  token: 't',
});

describe('isNoChange (skip /apply when the sheet matches the app)', () => {
  it('is true only when every count is 0 and nothing needs confirming', () => {
    expect(isNoChange(preview())).toBe(true);
    expect(isNoChange(preview({ pricingChanged: 1 }))).toBe(false);
    expect(isNoChange(preview({ listingsChanged: 3 }))).toBe(false);
    expect(isNoChange(preview({}, true))).toBe(false);
  });
});
