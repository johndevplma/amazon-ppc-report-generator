import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { UserOption } from '@shared/api-types';
import { formatTimestamp } from '@shared/format';
import { ArrowRight, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { entityLabel, fieldLabel, inlineValue, prettyValue, type AuditPage, type AuditRow } from './types';

const PAGE_SIZE = 50;
const ALL = '__all';
const FILTER_KEYS = ['entity', 'entityId', 'user', 'from', 'to'] as const;

/** Local calendar day -> the UTC instant of its start (the server compares ISO instants). */
function localDayStart(day: string, plusDays = 0): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(y, m - 1, d + plusDays);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

export default function HistoryPage() {
  const [params, setParams] = useSearchParams();
  const filters = {
    entity: params.get('entity') ?? '',
    entityId: params.get('entityId') ?? '',
    user: params.get('user') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const hasFilters = FILTER_KEYS.some((k) => filters[k]);

  const setFilter = useCallback(
    (patch: Partial<Record<(typeof FILTER_KEYS)[number], string>>) =>
      setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    ),
    [setParams],
  );

  const apiQuery = useMemo(() => {
    const q = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (filters.entity) q.set('entity', filters.entity);
    if (filters.entityId) q.set('entityId', filters.entityId);
    if (/^\d+$/.test(filters.user)) q.set('userId', filters.user);
    const from = localDayStart(filters.from);
    const to = localDayStart(filters.to, 1);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return q.toString();
  }, [filters.entity, filters.entityId, filters.user, filters.from, filters.to]);

  const log = useInfiniteQuery({
    queryKey: ['audit', apiQuery],
    queryFn: ({ pageParam }) => api.get<AuditPage>(`/audit?${apiQuery}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    staleTime: 0,
  });
  const rows = useMemo(() => log.data?.pages.flatMap((p) => p.items) ?? [], [log.data]);

  return (
    <>
      <PageHeader
        title="History"
        description="Every create, update and delete, newest first: who changed what, and the value before and after."
      />

      <Filters filters={filters} setFilter={setFilter} onClear={() => setParams(new URLSearchParams(), { replace: true })} hasFilters={hasFilters} />

      {log.isError ? (
        <div role="alert" className="flex items-center justify-between gap-4 rounded-md border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive">
          <span>Could not load history: {errorMessage(log.error)}</span>
          <Button variant="outline" size="sm" onClick={() => log.refetch()}>
            <RotateCcw />
            Try again
          </Button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table className="min-w-[760px] table-fixed tabular-nums">
            <colgroup>
              <col className="w-[128px]" />
              <col className="w-[14%]" />
              <col className="w-[84px]" />
              <col className="w-[15%]" />
              <col className="w-[13%]" />
              <col />
            </colgroup>
            <TableHeader className="bg-chrome">
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Record</TableHead>
                <TableHead>Field</TableHead>
                <TableHead className="pr-4">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {log.isPending ? (
                Array.from({ length: 8 }, (_, i) => (
                  <TableRow key={i} className="hover:bg-transparent">
                    <TableCell colSpan={6} className="px-4">
                      <Skeleton className="h-5 w-full" />
                      {i === 0 ? <span className="sr-only" aria-live="polite">Loading…</span> : null}
                    </TableCell>
                  </TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="px-4 py-10 text-center whitespace-normal text-muted-foreground">
                    {hasFilters ? (
                      <>
                        No changes match these filters.{' '}
                        <button type="button" className="text-primary underline-offset-4 hover:underline" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                          Clear filters
                        </button>
                      </>
                    ) : (
                      'No changes recorded yet. Every create, update and delete in the app appears here.'
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => <AuditTableRow key={r.id} row={r} onRecord={(entity, entityId) => setFilter({ entity, entityId })} />)
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {rows.length > 0 ? (
        <div className="mt-3 flex items-center justify-between gap-4">
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {rows.length === 1 ? '1 change' : `${rows.length.toLocaleString('en-US')} changes`}
            {log.hasNextPage ? ' shown' : ''}
          </p>
          {log.hasNextPage ? (
            <Button variant="outline" size="sm" onClick={() => log.fetchNextPage()} disabled={log.isFetchingNextPage}>
              {log.isFetchingNextPage ? 'Loading…' : `Load ${PAGE_SIZE} more`}
            </Button>
          ) : null}
        </div>
      ) : null}
      {log.isFetchNextPageError ? (
        <p role="alert" className="mt-2 text-right text-sm text-destructive">
          Could not load more: {errorMessage(log.error)}
        </p>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- filters

type FilterState = Record<(typeof FILTER_KEYS)[number], string>;

function Filters({
  filters,
  setFilter,
  onClear,
  hasFilters,
}: {
  filters: FilterState;
  setFilter: (p: Partial<FilterState>) => void;
  onClear: () => void;
  hasFilters: boolean;
}) {
  const id = useId();
  const entities = useQuery({ queryKey: ['audit-entities'], queryFn: () => api.get<{ items: string[] }>('/audit/entities') });
  const people = useQuery({ queryKey: ['user-options'], queryFn: () => api.get<{ items: UserOption[] }>('/users/options') });

  // Typing in the record id updates the URL after a short pause, not on every keystroke.
  const [entityId, setEntityId] = useState(filters.entityId);
  const [syncedId, setSyncedId] = useState(filters.entityId);
  if (filters.entityId !== syncedId) {
    setSyncedId(filters.entityId);
    setEntityId(filters.entityId);
  }
  useEffect(() => {
    if (entityId.trim() === filters.entityId) return;
    const t = setTimeout(() => setFilter({ entityId: entityId.trim() }), 350);
    return () => clearTimeout(t);
  }, [entityId, filters.entityId, setFilter]);

  const entityOptions = useMemo(() => {
    const list = new Set(entities.data?.items ?? []);
    if (filters.entity) list.add(filters.entity);
    return [...list].sort();
  }, [entities.data, filters.entity]);

  return (
    <div role="search" aria-label="Filter history" className="mb-4 flex flex-wrap items-end gap-3">
      <div className="grid gap-1">
        <Label htmlFor={`${id}-entity`} className="text-xs text-muted-foreground">
          Record type
        </Label>
        <Select value={filters.entity || ALL} onValueChange={(v) => setFilter({ entity: v === ALL ? '' : v })}>
          <SelectTrigger id={`${id}-entity`} size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All records</SelectItem>
            {entityOptions.map((e) => (
              <SelectItem key={e} value={e}>
                {entityLabel(e)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-1">
        <Label htmlFor={`${id}-entity-id`} className="text-xs text-muted-foreground">
          Record ID
        </Label>
        <Input
          id={`${id}-entity-id`}
          name="entityId"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. 42…"
          className="h-8 w-28"
          value={entityId}
          onChange={(e) => setEntityId(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setFilter({ entityId: entityId.trim() });
          }}
        />
      </div>

      <div className="grid gap-1">
        <Label htmlFor={`${id}-user`} className="text-xs text-muted-foreground">
          Changed by
        </Label>
        <Select value={filters.user || ALL} onValueChange={(v) => setFilter({ user: v === ALL ? '' : v })}>
          <SelectTrigger id={`${id}-user`} size="sm" className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-80">
            <SelectItem value={ALL}>Anyone</SelectItem>
            {filters.user && !people.data?.items.some((p) => String(p.id) === filters.user) ? (
              <SelectItem value={filters.user}>User #{filters.user}</SelectItem>
            ) : null}
            {people.data?.items.map((p) => (
              <SelectItem key={p.id} value={String(p.id)}>
                <span className="max-w-64 truncate">{p.name ?? p.email}</span>
                {p.active ? null : <span className="text-xs text-muted-foreground">(deactivated)</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-1">
        <Label htmlFor={`${id}-from`} className="text-xs text-muted-foreground">
          From
        </Label>
        <Input
          id={`${id}-from`}
          name="from"
          type="date"
          className="h-8 w-36"
          value={filters.from}
          max={filters.to || undefined}
          onChange={(e) => setFilter({ from: e.target.value })}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`${id}-to`} className="text-xs text-muted-foreground">
          To
        </Label>
        <Input
          id={`${id}-to`}
          name="to"
          type="date"
          className="h-8 w-36"
          value={filters.to}
          min={filters.from || undefined}
          onChange={(e) => setFilter({ to: e.target.value })}
        />
      </div>

      {hasFilters ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X />
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- rows

const ACTION: Record<AuditRow['action'], { label: string; className: string }> = {
  create: { label: 'Created', className: 'bg-success-soft text-success' },
  update: { label: 'Updated', className: 'bg-secondary text-secondary-foreground' },
  delete: { label: 'Deleted', className: 'bg-destructive-soft text-destructive' },
};

function AuditTableRow({ row: r, onRecord }: { row: AuditRow; onRecord: (entity: string, entityId: string) => void }) {
  const action = ACTION[r.action];
  const who = r.actor ? (r.actor.name ?? r.actor.email) : 'System';
  return (
    <TableRow className="h-9 [content-visibility:auto] [contain-intrinsic-size:auto_36px]">
      <TableCell className="pl-4 text-muted-foreground">
        <time dateTime={r.at} title={formatTimestamp(r.at)}>
          {shortTimestamp(r.at)}
        </time>
      </TableCell>
      <TableCell className="truncate" title={r.actor ? `${r.actor.name ?? ''} ${r.actor.email}`.trim() : 'System action (e.g. the sysad script)'}>
        <span className={cn(!r.actor && 'text-muted-foreground italic')}>{who}</span>
      </TableCell>
      <TableCell>
        <span className={cn('inline-flex h-5 items-center rounded-full px-2 text-xs font-medium', action.className)}>{action.label}</span>
      </TableCell>
      <TableCell className="truncate">
        {r.entityId ? (
          <button
            type="button"
            className="max-w-full truncate rounded-sm text-left underline-offset-4 hover:text-primary hover:underline focus-visible:-outline-offset-2"
            title={`Show the history of ${entityLabel(r.entity)} #${r.entityId}`}
            onClick={() => onRecord(r.entity, r.entityId!)}
          >
            {entityLabel(r.entity)} <span className="text-muted-foreground">#{r.entityId}</span>
          </button>
        ) : (
          entityLabel(r.entity)
        )}
      </TableCell>
      <TableCell className="truncate" title={r.field ?? undefined}>
        {r.field ? fieldLabel(r.field) : <span className="text-muted-foreground">-</span>}
      </TableCell>
      <TableCell className="pr-4">
        <Change row={r} />
      </TableCell>
    </TableRow>
  );
}

function Change({ row: r }: { row: AuditRow }) {
  if (r.action === 'update') {
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        <Value value={r.oldValue} muted className="max-w-[45%] min-w-0 shrink-[2]" />
        <ArrowRight aria-label="changed to" className="size-3.5 shrink-0 text-muted-foreground" />
        <Value value={r.newValue} className="min-w-0 shrink" />
      </div>
    );
  }
  return <Value value={r.action === 'delete' ? (r.oldValue ?? r.newValue) : r.newValue} className="max-w-full" />;
}

const sameYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const otherYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Compact "Dec 6, 6:23 PM" this year, "Nov 3, 2025" for older entries; the full stamp is in the title. */
function shortTimestamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return formatTimestamp(iso);
  return (d.getFullYear() === new Date().getFullYear() ? sameYear : otherYear).format(d);
}

const SHORT = 40;

/** A value cell: short values inline; long ones truncated with the full text one click away. */
function Value({ value, muted, className }: { value: string | null; muted?: boolean; className?: string }) {
  if (value === null || value === '') return <span className={cn('text-muted-foreground', className)}>-</span>;
  const line = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? formatTimestamp(value) : inlineValue(value);
  if (line.length <= SHORT && !line.includes('\n')) {
    return (
      <span className={cn('truncate', muted && 'text-muted-foreground', className)} title={line}>
        {line}
      </span>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'min-w-0 truncate rounded-sm text-left underline decoration-dotted decoration-muted-foreground/60 underline-offset-4 hover:decoration-foreground focus-visible:-outline-offset-2',
            muted && 'text-muted-foreground',
            className,
          )}
          aria-label={`Show full value: ${line.slice(0, 80)}`}
        >
          {line}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(36rem,calc(100vw-2rem))] p-0">
        <pre className="max-h-80 overflow-auto p-3 font-sans text-sm break-words whitespace-pre-wrap">{prettyValue(value)}</pre>
      </PopoverContent>
    </Popover>
  );
}
