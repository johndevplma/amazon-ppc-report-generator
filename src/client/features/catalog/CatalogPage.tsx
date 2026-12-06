import type { AsinRecord, Brand } from '@shared/api-types';
import { formatCents, formatDate, formatInt } from '@shared/format';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { History, Search, X } from 'lucide-react';
import { memo, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SyncedNote } from '@/features/sync/parts';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { OwnerLabel, PricingHistoryDialog } from './PricingHistoryDialog';
import { DataTable, LoadError, MessageRow, SkeletonRows, plural, qk, useDebounced, useDialogTarget } from './shared';

const COLS = 10;
/** Opaque, pinned last column (row actions) so it stays reachable while the table scrolls sideways. */
const pinRight = 'sticky right-0 bg-card shadow-[inset_1px_0_0_var(--border)]';
/** Pinned first column (ASIN), so the row stays identifiable while scrolled sideways. */
const pinLeft = 'sticky left-0 bg-card shadow-[inset_-1px_0_0_var(--border)]';
const rowHoverPinned = 'group-hover:bg-[color-mix(in_oklch,var(--card),var(--muted)_50%)]';

export default function CatalogPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const brandParam = params.get('brandId') ?? '';
  const brandId = /^\d+$/.test(brandParam) ? brandParam : '';
  const debouncedQ = useDebounced(q.trim(), 200);

  const brands = useQuery({ queryKey: qk.brands, queryFn: () => api.get<{ items: Brand[] }>('/brands') });
  const asins = useQuery({
    queryKey: [...qk.asins, { q: debouncedQ, brandId }],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (debouncedQ) sp.set('q', debouncedQ);
      if (brandId) sp.set('brandId', brandId);
      const qs = sp.toString();
      return api.get<{ items: AsinRecord[] }>(`/asins${qs ? `?${qs}` : ''}`);
    },
    placeholderData: keepPreviousData,
  });

  const setParam = useCallback(
    (key: string, value: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const pricing = useDialogTarget<AsinRecord>();
  const onHistory = pricing.show;

  const items = asins.data?.items;
  const filtered = !!(q.trim() || brandId);
  const brandName = brands.data?.items.find((b) => String(b.id) === brandId)?.name;

  return (
    <>
      <PageHeader
        title="ASIN catalog"
        description={
          <>
            Each ASIN once, with its brand and latest pricing from the sheet’s Pricing Position tab.
            <SyncedNote className="mt-1.5" />
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2" role="search">
        <div className="relative w-full max-w-xs min-w-48 flex-1 sm:flex-none">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            name="q"
            aria-label="Search ASIN or description"
            placeholder="Search ASIN or description…"
            autoComplete="off"
            spellCheck={false}
            className="h-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
            value={q}
            onChange={(e) => setParam('q', e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) {
                e.preventDefault();
                setParam('q', '');
              }
            }}
          />
          {q ? (
            <button
              type="button"
              aria-label="Clear search"
              className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:text-foreground"
              onClick={() => setParam('q', '')}
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        <Select value={brandId || 'all'} onValueChange={(v) => setParam('brandId', v === 'all' ? '' : v)}>
          <SelectTrigger size="sm" aria-label="Filter by brand" className="w-52 min-w-0">
            <SelectValue placeholder="All brands" />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-72">
            <SelectItem value="all">All brands</SelectItem>
            {brands.data?.items.length ? <SelectSeparator /> : null}
            {brands.data?.items.map((b) => (
              <SelectItem key={b.id} value={String(b.id)} className="max-w-[min(24rem,90vw)]">
                <span className="truncate">{b.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtered ? (
          <Button variant="ghost" size="sm" onClick={() => setParams({}, { replace: true })}>
            Clear filters
          </Button>
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {items ? plural(items.length, 'ASIN') : null}
          {asins.isFetching && !asins.isPending ? ' · Updating…' : null}
        </span>
      </div>

      <DataTable label="ASIN catalog">
        <TableHeader>
          <TableRow>
            <TableHead className={cn(pinLeft, 'z-20 pl-3')}>ASIN</TableHead>
            <TableHead className="min-w-56 pl-3">Description</TableHead>
            <TableHead>Brand</TableHead>
            <TableHead className="text-right">Campaign listings</TableHead>
            <TableHead className="text-right">Sellers</TableHead>
            <TableHead>Buy Box owner</TableHead>
            <TableHead className="text-right">Buy Box price</TableHead>
            <TableHead className="text-right">Our Price</TableHead>
            <TableHead>As of</TableHead>
            <TableHead className={cn(pinRight, 'z-20 pr-3')}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={asins.isPending} className={cn(asins.isPlaceholderData && 'opacity-60 transition-opacity')}>
          {asins.isPending ? (
            <SkeletonRows cols={COLS} rows={10} />
          ) : !items ? (
            <LoadError cols={COLS} what="the catalog" onRetry={() => void asins.refetch()} />
          ) : items.length === 0 ? (
            filtered ? (
              <MessageRow cols={COLS}>
                <span className="break-words">
                  No ASINs match
                  {q.trim() ? ` "${q.trim()}"` : ''}
                  {brandName ? ` in ${brandName}` : ''}.
                </span>
                <Button size="sm" variant="outline" onClick={() => setParams({}, { replace: true })}>
                  Clear filters
                </Button>
              </MessageRow>
            ) : (
              <MessageRow cols={COLS}>
                <span>The catalog is empty. ASINs come from the sheet: sync it to bring them in.</span>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/sync">Go to Sheet sync</Link>
                </Button>
              </MessageRow>
            )
          ) : (
            items.map((r) => <AsinRow key={r.id} rec={r} onHistory={onHistory} />)
          )}
        </TableBody>
      </DataTable>

      <PricingHistoryDialog key={`p${pricing.key}`} asin={pricing.target} open={pricing.open} onClose={pricing.hide} />
    </>
  );
}

const AsinRow = memo(function AsinRow({ rec, onHistory }: { rec: AsinRecord; onHistory: (r: AsinRecord) => void }) {
  const bb = rec.latestBuyBox;
  return (
    <TableRow className="group [content-visibility:auto] [contain-intrinsic-size:auto_2.25rem]">
      <TableCell className={cn(pinLeft, rowHoverPinned, 'py-1.5 pl-3 font-medium tracking-wide')}>{rec.asin}</TableCell>
      <TableCell className="max-w-[24rem] py-1.5 pl-3">
        <span className={cn('block truncate', !rec.description && 'text-muted-foreground')} title={rec.description || undefined}>
          {rec.description || '-'}
        </span>
      </TableCell>
      <TableCell className="max-w-40 py-1.5">
        <span className="block truncate" title={rec.brandName}>
          {rec.brandName}
        </span>
      </TableCell>
      <TableCell className={cn('py-1.5 text-right tabular-nums', rec.listingCount === 0 && 'text-muted-foreground')}>
        {formatInt(rec.listingCount)}
      </TableCell>
      <TableCell className="py-1.5 text-right tabular-nums">{formatInt(bb?.sellers)}</TableCell>
      <TableCell className="max-w-52 py-1.5">{bb ? <OwnerLabel obs={bb} /> : <span className="text-muted-foreground">-</span>}</TableCell>
      <TableCell className="py-1.5 text-right tabular-nums">{formatCents(bb?.priceCents)}</TableCell>
      <TableCell className="py-1.5 text-right tabular-nums">{formatCents(bb?.ourPriceCents)}</TableCell>
      <TableCell className="py-1.5 text-muted-foreground tabular-nums">{formatDate(bb?.asOf)}</TableCell>
      <TableCell className={cn(pinRight, rowHoverPinned, 'py-1 pr-3')}>
        <div className="flex justify-end">
          <Button
            size="icon-sm"
            variant="ghost"
            className="size-7 text-muted-foreground"
            title="Pricing history"
            aria-label={`Pricing history of ${rec.asin}`}
            onClick={() => onHistory(rec)}
          >
            <History />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
});
