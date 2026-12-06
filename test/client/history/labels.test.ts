import { describe, expect, it } from 'vitest';
import { entityLabel } from '@/features/history/types';

describe('entityLabel', () => {
  it('uses the sheet words for listing, pricing, store and sync entities', () => {
    expect(entityLabel('listing')).toBe('Campaign listing');
    expect(entityLabel('listing_status')).toBe('Campaign listing status');
    expect(entityLabel('listing_va')).toBe('Campaign listing PPC VA');
    expect(entityLabel('listing_campaign_counts')).toBe('Campaign counts');
    expect(entityLabel('listing_inventory')).toBe('Campaign listing inventory');
    expect(entityLabel('listing_notes')).toBe('Campaign listing notes');
    expect(entityLabel('asin_buybox')).toBe('Pricing');
    expect(entityLabel('campaign_type')).toBe('Campaign type');
    expect(entityLabel('sheet_sync')).toBe('Sheet sync');
    expect(entityLabel('account')).toBe('Store');
  });

  it('humanizes other entities', () => {
    expect(entityLabel('import')).toBe('Import');
    expect(entityLabel('some_new_thing')).toBe('Some new thing');
  });
});
