import type {
  SheetFetchResult,
  SheetSyncApplyRequest,
  SheetSyncPreview,
  SheetSyncRequest,
  SheetSyncResult,
  SheetSyncStatus,
} from '@shared/sheet-sync/types';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const syncKeys = {
  status: ['sheet-sync'] as const,
};

/** GET /api/sheet-sync: configured?, last sync, recent syncs, current campaign types. */
export function useSyncStatus() {
  return useQuery({
    queryKey: syncKeys.status,
    queryFn: () => api.get<SheetSyncStatus>('/sheet-sync'),
    staleTime: 30_000,
  });
}

export const syncApi = {
  fetch: () => api.post<SheetFetchResult>('/sheet-sync/fetch'),
  preview: (body: SheetSyncRequest) => api.post<SheetSyncPreview>('/sheet-sync/preview', body),
  apply: (body: SheetSyncApplyRequest) => api.post<SheetSyncResult>('/sheet-sync/apply', body),
};

/** Every cache that shows data written by a sync (master data, report inputs, the sync status itself). */
export const SYNCED_QUERY_KEYS = [
  syncKeys.status,
  ['listings'],
  ['accounts'],
  ['brands'],
  ['asins'],
  ['reports'],
  ['periods'],
  ['audit'],
] as const;
