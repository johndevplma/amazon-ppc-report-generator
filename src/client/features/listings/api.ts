import { useQuery } from '@tanstack/react-query';
import type { FactSource, ListingRow, UserRef } from '@shared/api-types';
import { api } from '@/lib/api';

export const listingKeys = {
  active: ['listings'] as const,
  deleted: ['listings', 'deleted'] as const,
  history: (id: number) => ['listings', 'history', id] as const,
};

/** GET /api/listings: rows plus the current campaign types (sheet order; `campaigns.counts` is aligned with them). */
export function useListings() {
  return useQuery({
    queryKey: listingKeys.active,
    queryFn: () => api.get<{ items: ListingRow[]; campaignTypes: string[] }>('/listings'),
  });
}

export function useDeletedListings() {
  return useQuery({
    queryKey: listingKeys.deleted,
    queryFn: () => api.get<{ items: ListingRow[] }>('/listings/deleted').then((r) => r.items),
  });
}

/**
 * One entry of GET /api/listings/:id/history. Entries written before the sheet sync (stage 1-5) keep their old
 * shapes, so the campaign, PPC VA and price variants accept both.
 */
export type HistoryEntry =
  | { kind: 'created' | 'deleted'; at: string; author: UserRef | null; data: null; asOf?: undefined }
  | {
      kind: 'inventory';
      asOf: string;
      at: string;
      author: UserRef | null;
      data: { quantity: number | null; remark?: string | null; source: FactSource };
    }
  | {
      kind: 'campaigns';
      asOf: string;
      at: string;
      author: UserRef | null;
      /** Sheet facts: `counts` keyed by campaign type name. Legacy facts: one key per fixed type (allAuto, br, ...). */
      data: { active: number | null; counts?: Record<string, number | null>; source: FactSource } & Record<string, unknown>;
    }
  | { kind: 'status'; asOf: string; at: string; author: UserRef | null; data: { status: string | null; source: FactSource } }
  | {
      kind: 'ppcVa';
      asOf: string;
      at: string;
      author: UserRef | null;
      /** Sheet facts carry the name text; legacy facts a linked user. */
      data: { name?: string | null; user?: UserRef | null; source: FactSource };
    }
  | { kind: 'price'; asOf: string; at: string; author: UserRef | null; data: { cents: number; source: FactSource } }
  | { kind: 'notes'; at: string; author: UserRef | null; data: { oldText: string; newText: string }; asOf?: undefined };

export function useListingHistory(id: number | null) {
  return useQuery({
    queryKey: listingKeys.history(id ?? 0),
    queryFn: () => api.get<{ items: HistoryEntry[] }>(`/listings/${id}/history`).then((r) => r.items),
    enabled: id !== null,
    staleTime: 0,
  });
}

export const userLabel = (u: UserRef | null | undefined) => (u ? (u.name ?? u.email) : '-');
