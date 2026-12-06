import type { Account, Brand } from '@shared/api-types';
import type {
  CreateReportRequest,
  DeleteReportResponse,
  FinalizeReportRequest,
  ReportDetail,
  ReportListQuery,
  ReportListResponse,
  ReportResponse,
  ReportStatus,
  SaveReportContentRequest,
  SaveReportContentResponse,
} from '@shared/reports-api';
import { REPORT_TYPES, type ReportType } from '@shared/reports';
import { useQuery } from '@tanstack/react-query';
import { qk } from '@/features/catalog/shared';
import { api, ApiError } from '@/lib/api';

export const reportKeys = {
  all: ['reports'] as const,
  list: (q: ReportListQuery) => ['reports', 'list', q] as const,
  detail: (id: number) => ['reports', 'detail', id] as const,
};

export const TYPE_LABEL: Record<ReportType, string> = {
  v1_brand: 'v1 brand',
  v2_brand: 'v2 brand',
  v2_store: 'v2 store',
};
export const TYPE_HINT: Record<ReportType, string> = {
  v1_brand: 'One block per ASIN, with a per-store table.',
  v2_brand: 'Overall cards and one ASIN table for a brand.',
  v2_store: 'Overall cards and one ASIN table for one store.',
};
export const STATUS_LABEL: Record<ReportStatus, string> = { draft: 'Draft', final: 'Final' };

export function isReportType(v: string | null): v is ReportType {
  return !!v && (REPORT_TYPES as readonly string[]).includes(v);
}

function toQueryString(q: ReportListQuery): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function useReports(q: ReportListQuery) {
  return useQuery({
    queryKey: reportKeys.list(q),
    queryFn: () => api.get<ReportListResponse>(`/reports${toQueryString(q)}`).then((r) => r.items),
    placeholderData: (prev) => prev,
  });
}

export function useReport(id: number) {
  return useQuery({
    queryKey: reportKeys.detail(id),
    queryFn: () => api.get<ReportResponse>(`/reports/${id}`),
    enabled: Number.isInteger(id) && id > 0,
    retry: (n, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 400)) && n < 2,
  });
}

export function useBrands() {
  return useQuery({ queryKey: qk.brands, queryFn: () => api.get<{ items: Brand[] }>('/brands') });
}
export function useAccounts() {
  return useQuery({ queryKey: qk.accounts, queryFn: () => api.get<{ items: Account[] }>('/accounts') });
}
export { usePeriods } from '@/features/periods/api';

export const reportsApi = {
  create: (body: CreateReportRequest) => api.post<ReportDetail>('/reports', body),
  saveContent: (id: number, body: SaveReportContentRequest) =>
    api.put<SaveReportContentResponse>(`/reports/${id}/content`, body),
  finalize: (id: number, body: FinalizeReportRequest) => api.post<ReportDetail>(`/reports/${id}/finalize`, body),
  duplicate: (id: number) => api.post<ReportDetail>(`/reports/${id}/duplicate`),
  remove: (id: number) => api.del<DeleteReportResponse>(`/reports/${id}`),
};

export const isConflict = (e: unknown, code: string) => e instanceof ApiError && e.status === 409 && e.code === code;
