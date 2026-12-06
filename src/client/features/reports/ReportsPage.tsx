import { formatPeriod, formatTimestamp } from '@shared/format';
import { REPORT_TYPES } from '@shared/reports';
import { REPORT_STATUSES, type ReportListItem, type ReportListQuery } from '@shared/reports-api';
import { Plus, Trash2, X } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataTable, LoadError, MessageRow, SkeletonRows, plural, useDialogTarget } from '@/features/catalog/shared';
import { DeleteReportDialog } from './DeleteReportDialog';
import { shortTimestamp, userName } from '@/features/periods/parts';
import { useDocumentTitle } from '@/lib/document-title';
import { STATUS_LABEL, TYPE_LABEL, isReportType, useAccounts, useBrands, usePeriods, useReports } from './api';
import { StatusBadge, TypeBadge, linkClass } from './parts';

const COLS = 7;
const ALL = 'all';

function posInt(v: string | null): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export default function ReportsPage() {
  useDocumentTitle('Reports');
  const [params, setParams] = useSearchParams();
  const query: ReportListQuery = useMemo(() => {
    const type = params.get('type');
    const status = params.get('status');
    return {
      type: isReportType(type) ? type : undefined,
      brandId: posInt(params.get('brandId')),
      accountId: posInt(params.get('accountId')),
      periodId: posInt(params.get('periodId')),
      status: status === 'draft' || status === 'final' ? status : undefined,
    };
  }, [params]);
  const filtered = Object.values(query).some((v) => v !== undefined);

  const reports = useReports(query);
  const brands = useBrands();
  const accounts = useAccounts();
  const periods = usePeriods();
  const del = useDialogTarget<ReportListItem>();

  const set = (patch: Record<string, string | undefined>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined || v === ALL) next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );
  };

  const scopeValue = query.brandId ? `b:${query.brandId}` : query.accountId ? `s:${query.accountId}` : ALL;
  const items = reports.data;

  return (
    <>
      <PageHeader
        title="Reports"
        description="Drafts recalculate from the latest imports and master data. Final reports keep the numbers frozen when they were marked as final."
        actions={
          <Button asChild>
            <Link to="/reports/new">
              <Plus />
              New report
            </Link>
          </Button>
        }
      />

      <div className="mb-3 flex flex-wrap items-end gap-2" role="group" aria-label="Filter reports">
        <FilterSelect id="f-type" label="Type" value={query.type ?? ALL} onChange={(v) => set({ type: v })}>
          <SelectItem value={ALL}>All types</SelectItem>
          {REPORT_TYPES.map((t) => (
            <SelectItem key={t} value={t}>
              {TYPE_LABEL[t]}
            </SelectItem>
          ))}
        </FilterSelect>
        <FilterSelect
          id="f-scope"
          label="Brand or store"
          value={scopeValue}
          className="w-56"
          onChange={(v) =>
            set({
              brandId: v.startsWith('b:') ? v.slice(2) : undefined,
              accountId: v.startsWith('s:') ? v.slice(2) : undefined,
            })
          }
        >
          <SelectItem value={ALL}>All brands and stores</SelectItem>
          {brands.data && brands.data.items.length > 0 ? (
            <SelectGroup>
              <SelectLabel>Brands</SelectLabel>
              {brands.data.items.map((b) => (
                <SelectItem key={b.id} value={`b:${b.id}`}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null}
          {accounts.data && accounts.data.items.length > 0 ? (
            <SelectGroup>
              <SelectLabel>Stores</SelectLabel>
              {accounts.data.items.map((a) => (
                <SelectItem key={a.id} value={`s:${a.id}`}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null}
        </FilterSelect>
        <FilterSelect
          id="f-period"
          label="Period"
          value={query.periodId ? String(query.periodId) : ALL}
          className="w-60"
          onChange={(v) => set({ periodId: v })}
        >
          <SelectItem value={ALL}>All periods</SelectItem>
          {periods.data?.map((p) => (
            <SelectItem key={p.id} value={String(p.id)}>
              <span className="tabular-nums">{formatPeriod(p.startDate, p.endDate)}</span>
            </SelectItem>
          ))}
        </FilterSelect>
        <FilterSelect id="f-status" label="Status" value={query.status ?? ALL} onChange={(v) => set({ status: v })}>
          <SelectItem value={ALL}>Any status</SelectItem>
          {REPORT_STATUSES.map((s) => (
            <SelectItem key={s} value={s}>
              {STATUS_LABEL[s]}
            </SelectItem>
          ))}
        </FilterSelect>
        {filtered ? (
          <Button variant="ghost" size="sm" className="mb-0.5" onClick={() => setParams({}, { replace: true })}>
            <X />
            Clear filters
          </Button>
        ) : null}
      </div>

      <DataTable label="Reports" className="min-h-0">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[30%] min-w-48 pl-3">Report</TableHead>
            <TableHead>Period</TableHead>
            <TableHead>Comparison</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Updated</TableHead>
            <TableHead>Created by</TableHead>
            <TableHead className="right-0 z-20 pr-3 shadow-[inset_1px_0_0_var(--border),inset_0_-1px_0_var(--border)]">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={reports.isPending}>
          {reports.isPending ? (
            <SkeletonRows cols={COLS} rows={6} />
          ) : !items ? (
            <LoadError cols={COLS} what="reports" onRetry={() => void reports.refetch()} />
          ) : items.length === 0 ? (
            <MessageRow cols={COLS}>
              {filtered ? (
                <>
                  <span>No reports match these filters.</span>
                  <Button size="sm" variant="outline" onClick={() => setParams({}, { replace: true })}>
                    Clear filters
                  </Button>
                </>
              ) : (
                <>
                  <span>No reports yet. Create one: pick the type, the brand or store, and the period it covers.</span>
                  <Button size="sm" variant="outline" asChild>
                    <Link to="/reports/new">
                      <Plus />
                      New report
                    </Link>
                  </Button>
                </>
              )}
            </MessageRow>
          ) : (
            items.map((r) => <ReportRow key={r.id} r={r} onDelete={() => del.show(r)} />)
          )}
        </TableBody>
      </DataTable>
      {items && items.length > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
          {plural(items.length, 'report')}
          {filtered ? (items.length === 1 ? ' matches the filters' : ' match the filters') : ''}
        </p>
      ) : null}

      <DeleteReportDialog report={del.target} open={del.open} onClose={del.hide} />
    </>
  );
}

function FilterSelect({
  id,
  label,
  value,
  onChange,
  children,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} size="sm" className={className ?? 'w-36'}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
    </div>
  );
}

function ReportRow({ r, onDelete }: { r: ReportListItem; onDelete: () => void }) {
  const label = `${r.scope.name} ${TYPE_LABEL[r.type]} report, ${formatPeriod(r.periodStart, r.periodEnd)}, ${STATUS_LABEL[r.status].toLowerCase()}`;
  return (
    <TableRow className="group/row tabular-nums">
      <TableCell className="max-w-0 py-1.5 pl-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link to={`/reports/${r.id}`} className={`${linkClass} min-w-0 truncate font-medium`} title={r.scope.name} aria-label={label}>
            {r.scope.name}
          </Link>
          <TypeBadge type={r.type} />
        </div>
      </TableCell>
      <TableCell className="py-1.5 whitespace-nowrap">
        {formatPeriod(r.periodStart, r.periodEnd)}
        {r.periodId === null ? <span className="ml-1.5 text-xs text-destructive">(deleted)</span> : null}
      </TableCell>
      <TableCell className="py-1.5 whitespace-nowrap text-muted-foreground">
        {r.compareStart && r.compareEnd ? formatPeriod(r.compareStart, r.compareEnd) : 'None'}
      </TableCell>
      <TableCell className="py-1.5">
        <StatusBadge status={r.status} />
      </TableCell>
      <TableCell className="py-1.5 whitespace-nowrap text-muted-foreground">
        <time dateTime={r.updatedAt} title={formatTimestamp(r.updatedAt)}>
          {shortTimestamp(r.updatedAt)}
        </time>
      </TableCell>
      <TableCell className="py-1.5 whitespace-nowrap text-muted-foreground" title={r.createdBy?.email}>
        {userName(r.createdBy)}
      </TableCell>
      <TableCell className="sticky right-0 bg-card py-1 pr-3 shadow-[inset_1px_0_0_var(--border)] group-hover/row:bg-[color-mix(in_oklch,var(--muted)_50%,var(--card))]">
        <div className="flex justify-end">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Delete ${label}`}
            title="Delete report"
            className="hover:bg-destructive-soft hover:text-destructive"
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}
