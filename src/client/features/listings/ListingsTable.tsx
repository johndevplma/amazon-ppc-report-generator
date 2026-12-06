import type { ListingRow } from '@shared/api-types';
import { formatDate, formatInt } from '@shared/format';
import { ArrowDown, ArrowUp, ChevronsUpDown, History } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { InactiveMark } from '@/features/catalog/shared';
import { cn } from '@/lib/utils';
import { StatusBadge } from './parts';

export type SortDir = 'asc' | 'desc';

interface Column {
  key: string;
  header: string;
  numeric?: boolean;
  sort: (r: ListingRow) => string | number | null;
  /** Header can wrap onto two lines (long labels over narrow numbers). */
  wrap?: boolean;
  thClass?: string;
}

const lower = (s: string) => s.toLocaleLowerCase();

/** Sort key of a campaign-type column (by name, so a link keeps working when the sheet reorders its types). */
export const campaignKey = (type: string) => `ct:${type}`;

/** Columns in the sheet's order; the campaign-type columns come from the last sync. */
export function listingColumns(campaignTypes: readonly string[]): Column[] {
  return [
    { key: 'account', header: 'Account', sort: (r) => lower(r.accountName) },
    { key: 'asin', header: 'ASIN', sort: (r) => r.asin },
    { key: 'description', header: 'Description', sort: (r) => lower(r.description) || null },
    { key: 'brand', header: 'Brand', sort: (r) => lower(r.brandName) },
    { key: 'status', header: 'Status', sort: (r) => (r.status?.value ? lower(r.status.value) : null) },
    { key: 'ppcVa', header: 'PPC VA', sort: (r) => (r.ppcVa?.name ? lower(r.ppcVa.name) : null) },
    {
      key: 'active',
      header: 'No. of active Campaigns',
      numeric: true,
      wrap: true,
      thClass: 'w-[108px] min-w-[108px]',
      sort: (r) => r.campaigns?.active ?? null,
    },
    ...campaignTypes.map((type, i) => ({
      key: campaignKey(type),
      header: type,
      numeric: true,
      wrap: true,
      thClass: 'w-[72px] min-w-[72px] max-w-[96px]',
      sort: (r: ListingRow) => r.campaigns?.counts[i] ?? null,
    })),
    { key: 'inventory', header: 'Total Inventory', numeric: true, wrap: true, thClass: 'w-[84px] min-w-[84px]', sort: (r) => r.inventory?.quantity ?? null },
    { key: 'notes', header: 'Notes', sort: (r) => (r.notes ? lower(r.notes) : null) },
  ];
}

/** Missing values sort last in both directions. */
export function sortRows(rows: ListingRow[], columns: Column[], key: string, dir: SortDir): ListingRow[] {
  const col = columns.find((c) => c.key === key);
  if (!col) return rows;
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((r) => ({ r, v: col.sort(r) }))
    .sort((a, b) => {
      if (a.v === null && b.v === null) return 0;
      if (a.v === null) return 1;
      if (b.v === null) return -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v));
      return c * sign || a.r.id - b.r.id;
    })
    .map((x) => x.r);
}

// Pinned geometry. From `sm` (640px) up: Account + ASIN stick left, actions stick right. Widths are fixed so the
// offsets hold. Below `sm` only a narrower Account sticks, so ASIN and the actions scroll into view (at 375px the
// three pinned columns left under 100px of scroll area and ASIN could never be seen).
const ACCOUNT_W = 200;
const ASIN_W = 120;
const pinLeftA =
  'sticky left-0 z-10 w-[112px] min-w-[112px] max-w-[112px] sm:w-[200px] sm:min-w-[200px] sm:max-w-[200px]';
const pinLeftB = 'sm:sticky sm:left-[200px] sm:z-10 w-[120px] min-w-[120px] max-w-[120px]';
const pinRight = 'sm:sticky sm:right-0 sm:z-10 w-[48px] min-w-[48px]';
/** Edge shadow on the last pinned left column: Account on narrow screens, ASIN from `sm`. */
const edgeLeftNarrow =
  'border-r border-r-transparent max-sm:group-data-[scrolled-x]/scroll:shadow-[6px_0_8px_-6px_var(--edge-shadow)] max-sm:group-data-[scrolled-x]/scroll:border-r-border sm:border-r-0';
const edgeLeft =
  'sm:border-r sm:border-r-transparent sm:group-data-[scrolled-x]/scroll:shadow-[6px_0_8px_-6px_var(--edge-shadow)] sm:group-data-[scrolled-x]/scroll:border-r-border';
const edgeRight =
  'sm:border-l sm:border-l-transparent sm:group-data-[more-right]/scroll:shadow-[-6px_0_8px_-6px_var(--edge-shadow)] sm:group-data-[more-right]/scroll:border-l-border';

/** Opaque cell backgrounds so pinned cells cover the scrolling ones; the hover tint is opaque too. */
const cellBg = 'bg-card group-hover/row:bg-(--row-hover) group-has-[[aria-expanded=true]]/row:bg-(--row-hover)';
const td = cn('h-10 border-b px-3 align-middle whitespace-nowrap', cellBg);
const num = 'text-right tabular-nums';
const dash = <span className="text-muted-foreground">-</span>;

const scrollVars = {
  '--row-hover': 'color-mix(in oklch, var(--accent) 55%, var(--card))',
  '--edge-shadow': 'oklch(0.235 0.018 262 / 0.2)',
} as CSSProperties;

function useScrollEdges() {
  const ref = useRef<HTMLDivElement>(null);
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.toggleAttribute('data-scrolled-x', el.scrollLeft > 0);
    el.toggleAttribute('data-more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [update]);
  return ref;
}

/** `pinned`: keep focused cells clear of the sticky header and pinned columns (scroll-padding). */
export function TableFrame({ children, label, pinned }: { children: ReactNode; label: string; pinned?: boolean }) {
  const ref = useScrollEdges();
  return (
    <div
      ref={ref}
      role="region"
      aria-label={label}
      tabIndex={0}
      style={scrollVars}
      className={cn(
        'group/scroll relative max-h-[calc(100dvh-15rem)] scroll-pt-12 overflow-auto overscroll-x-contain rounded-md border bg-card',
        pinned && 'scroll-pl-[112px] sm:scroll-pr-[48px] sm:scroll-pl-[320px]',
      )}
    >
      {children}
    </div>
  );
}

function SortHeader({
  col,
  sortKey,
  dir,
  onSort,
  className,
}: {
  col: Column;
  sortKey: string;
  dir: SortDir;
  onSort: (key: string) => void;
  className?: string;
}) {
  const active = sortKey === col.key;
  const Icon = !active ? ChevronsUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={cn(
        'sticky top-0 z-20 h-12 border-b bg-chrome px-3 py-1.5 text-left align-middle text-xs font-medium text-muted-foreground',
        col.numeric && 'text-right',
        col.thClass,
        className,
      )}
    >
      <button
        type="button"
        onClick={() => onSort(col.key)}
        className={cn(
          'group/sort -mx-1 inline-flex items-center gap-1 rounded-sm px-1 py-0.5 hover:text-foreground focus-visible:outline-offset-0',
          col.numeric && 'flex-row-reverse text-right',
          col.wrap ? 'leading-tight whitespace-normal' : 'whitespace-nowrap',
          active && 'text-foreground',
        )}
      >
        {col.header}
        <Icon
          aria-hidden
          className={cn('size-3.5 shrink-0', active ? 'opacity-100' : 'opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60')}
        />
      </button>
    </th>
  );
}

const Row = memo(function Row({
  r,
  campaignTypes,
  onHistory,
}: {
  r: ListingRow;
  campaignTypes: readonly string[];
  onHistory: (r: ListingRow) => void;
}) {
  return (
    <tr className="group/row" data-row-id={r.id}>
      <th scope="row" className={cn(td, pinLeftA, edgeLeftNarrow, 'text-left font-medium')}>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate" title={r.accountName}>
            {r.accountName}
          </span>
          {r.accountInactive ? <InactiveMark /> : null}
        </span>
      </th>
      <td className={cn(td, pinLeftB, edgeLeft, 'tabular-nums')}>{r.asin}</td>
      <td className={cn(td, 'max-w-[320px] min-w-[220px]')}>
        {r.description ? (
          <span className="block truncate" title={r.description}>
            {r.description}
          </span>
        ) : (
          dash
        )}
      </td>
      <td className={cn(td, 'max-w-[180px]')}>
        <span className="block truncate" title={r.brandName}>
          {r.brandName}
        </span>
      </td>
      <td className={td} title={r.status ? `As of ${formatDate(r.status.asOf)}` : undefined}>
        {r.status?.value ? <StatusBadge status={r.status.value} /> : dash}
      </td>
      <td className={cn(td, 'max-w-[180px]')}>
        {r.ppcVa?.name ? (
          <span className="block truncate" title={r.ppcVa.name}>
            {r.ppcVa.name}
          </span>
        ) : (
          dash
        )}
      </td>
      <td className={cn(td, num)} title={r.campaigns ? `As of ${formatDate(r.campaigns.asOf)}` : undefined}>
        {r.campaigns?.active != null ? formatInt(r.campaigns.active) : dash}
      </td>
      {campaignTypes.map((type, i) => {
        const v = r.campaigns?.counts[i];
        return (
          <td key={type} className={cn(td, num)}>
            {v != null ? formatInt(v) : dash}
          </td>
        );
      })}
      <td className={cn(td, num)} title={r.inventory ? `As of ${formatDate(r.inventory.asOf)}` : undefined}>
        {r.inventory?.quantity != null ? formatInt(r.inventory.quantity) : dash}
      </td>
      <td className={cn(td, 'max-w-[260px] min-w-[160px]')}>{r.notes ? <NotesCell row={r} /> : dash}</td>
      <td className={cn(td, pinRight, edgeRight, 'px-1.5')}>
        <div className="flex items-center justify-end">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`History of ${r.asin} (${r.accountName})`}
            title="View history"
            className="text-muted-foreground"
            onClick={() => onHistory(r)}
          >
            <History />
          </Button>
        </div>
      </td>
    </tr>
  );
});

/** Notes are read-only (they come from the sheet); the full text opens in a popover. */
function NotesCell({ row }: { row: ListingRow }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={row.notes.length > 40 ? row.notes : undefined}
          aria-label={`Notes for ${row.asin} (${row.accountName}): ${row.notes.length > 80 ? `${row.notes.slice(0, 80)}…` : row.notes}`}
          className="block w-full truncate rounded-sm text-left hover:underline focus-visible:outline-offset-0"
        >
          {row.notes}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(28rem,calc(100vw-2rem))] p-3 text-sm">
        <p className="mb-1.5 text-xs text-muted-foreground">
          Notes · <span className="tabular-nums">{row.asin}</span> · {row.accountName}
        </p>
        <p className="max-h-64 overflow-y-auto break-words whitespace-pre-wrap">{row.notes}</p>
      </PopoverContent>
    </Popover>
  );
}

export function ListingsTable({
  rows,
  columns,
  campaignTypes,
  sortKey,
  dir,
  onSort,
  onHistory,
}: {
  rows: ListingRow[];
  columns: Column[];
  campaignTypes: readonly string[];
  sortKey: string;
  dir: SortDir;
  onSort: (key: string) => void;
  onHistory: (r: ListingRow) => void;
}) {
  return (
    <TableFrame label="Campaign Listings" pinned>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <caption className="sr-only">Campaign Listings, one row per store and ASIN, with the latest values from the sheet</caption>
        <thead>
          <tr>
            {columns.map((col, i) => (
              <SortHeader
                key={col.key}
                col={col}
                sortKey={sortKey}
                dir={dir}
                onSort={onSort}
                className={cn(
                  i === 0 && cn('left-0 z-30 w-[112px] min-w-[112px] sm:w-[200px] sm:min-w-[200px]', edgeLeftNarrow),
                  i === 1 && cn('w-[120px] min-w-[120px] sm:left-[200px] sm:z-30', edgeLeft),
                )}
              />
            ))}
            <th
              scope="col"
              className={cn('sticky top-0 z-20 h-12 border-b bg-chrome px-3 sm:right-0 sm:z-30', edgeRight)}
            >
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Row key={r.id} r={r} campaignTypes={campaignTypes} onHistory={onHistory} />
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

export function ListingsTableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-live="polite" className="overflow-hidden rounded-md border bg-card">
      <span className="sr-only">Loading campaign listings…</span>
      <div className="flex h-10 items-center gap-6 border-b bg-chrome px-3">
        {[120, 80, 200, 90, 70, 90, 60, 60, 60].map((w, i) => (
          <Skeleton key={i} className="h-3 bg-border/70" style={{ width: w }} />
        ))}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-6 border-b px-3 last:border-0">
          <Skeleton className="h-3.5" style={{ width: ACCOUNT_W - 40 }} />
          <Skeleton className="h-3.5" style={{ width: ASIN_W - 30 }} />
          <Skeleton className="h-3.5" style={{ width: 160 + ((i * 37) % 90) }} />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-8" />
          <Skeleton className="h-3.5 w-8" />
        </div>
      ))}
    </div>
  );
}
