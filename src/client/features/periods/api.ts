import type { Period } from '@shared/api-types';
import type {
  ChecklistRow,
  CreatePeriodRequest,
  DeleteImportsResponse,
  DeletePeriodResponse,
  PeriodChecklist,
  PeriodListItem,
  ReplaceConflictDetails,
  SaveImportsRequest,
  SaveImportsResponse,
} from '@shared/imports-api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api, ApiError } from '@/lib/api';

export const periodKeys = {
  all: ['periods'] as const,
  list: ['periods', 'list'] as const,
  checklist: (id: number) => ['periods', id, 'checklist'] as const,
};

export function usePeriods() {
  return useQuery({
    queryKey: periodKeys.list,
    queryFn: () => api.get<{ items: PeriodListItem[] }>('/periods').then((r) => r.items),
  });
}

export function useChecklist(id: number) {
  return useQuery({
    queryKey: periodKeys.checklist(id),
    queryFn: () => api.get<PeriodChecklist>(`/periods/${id}/checklist`),
    enabled: Number.isInteger(id) && id > 0,
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
}

/** Write a fresh row into the checklist cache right away, then refetch every period query. */
export function useApplyRow(periodId: number) {
  const qc = useQueryClient();
  return useCallback(
    (row: ChecklistRow | null, accountId?: number) => {
      qc.setQueryData<PeriodChecklist>(periodKeys.checklist(periodId), (old) => {
        if (!old) return old;
        const rows = row
          ? old.rows.map((r) => (r.accountId === row.accountId ? row : r))
          : old.rows.filter((r) => r.accountId !== accountId);
        return { ...old, rows };
      });
      void qc.invalidateQueries({ queryKey: periodKeys.all });
    },
    [qc, periodId],
  );
}

export const periodsApi = {
  create: (body: CreatePeriodRequest) => api.post<Period>('/periods', body),
  remove: (id: number) => api.del<DeletePeriodResponse>(`/periods/${id}`),
  save: (periodId: number, accountId: number, body: SaveImportsRequest) =>
    api.post<SaveImportsResponse>(`/periods/${periodId}/accounts/${accountId}/imports`, body),
  markNoAds: (periodId: number, accountId: number, replaces: number[]) =>
    api.post<SaveImportsResponse>(`/periods/${periodId}/accounts/${accountId}/no-ads`, { replaces }),
  deleteStore: (periodId: number, accountId: number) =>
    api.del<DeleteImportsResponse>(`/periods/${periodId}/accounts/${accountId}/imports`),
  deleteImport: (id: number) => api.del<DeleteImportsResponse>(`/imports/${id}`),
};

/** The conflicts of a 409 needs_confirmation, else null. */
export function replaceConflicts(e: unknown): ReplaceConflictDetails['conflicts'] | null {
  if (e instanceof ApiError && e.status === 409 && e.code === 'needs_confirmation') {
    const d = e.details as ReplaceConflictDetails | undefined;
    return Array.isArray(d?.conflicts) ? d.conflicts : [];
  }
  return null;
}

/**
 * The save was based on an outdated checklist: 409 `stale`, or a 400 whose `details.replaces` names imports that are
 * no longer this store's (someone deleted or replaced them meanwhile). Reload and re-plan.
 */
export function isStale(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 409 && e.code === 'stale') return true;
  const d = e.details as { replaces?: unknown } | undefined;
  return e.status === 400 && !!d && typeof d === 'object' && Array.isArray(d.replaces);
}
