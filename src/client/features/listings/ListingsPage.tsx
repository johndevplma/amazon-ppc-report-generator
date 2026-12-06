import type { ListingRow } from '@shared/api-types';
import { Search, X } from 'lucide-react';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SyncedNote } from '@/features/sync/parts';
import { errorMessage } from '@/lib/api';
import { useListings } from './api';
import { brandValue, filterListings, optionsOf, statusValue, storeValue, vaValue } from './filters';
import { HistoryDialog } from './HistoryDialog';
import { MultiFilter } from './MultiFilter';
import { ListingsTable, ListingsTableSkeleton, listingColumns, sortRows, type SortDir } from './ListingsTable';

/** URL params of the multi-value filters (repeated, e.g. ?store=3&store=7). */
type FilterKey = 'brand' | 'store' | 'va' | 'status';

export default function ListingsPage() {
  const listings = useListings();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  // Repeated params, joined so the memos below depend on stable strings rather than fresh arrays.
  const brandKey = params.getAll('brand').join('\n');
  // `account` is the pre-multi-select name of the store param; still read so old links keep working.
  const storeKey = [...params.getAll('store'), ...params.getAll('account')].join('\n');
  const vaKey = params.getAll('va').join('\n');
  const statusKey = params.getAll('status').join('\n');
  const brands = useMemo(() => (brandKey ? brandKey.split('\n') : []), [brandKey]);
  const stores = useMemo(() => (storeKey ? storeKey.split('\n') : []), [storeKey]);
  const vas = useMemo(() => (vaKey ? vaKey.split('\n') : []), [vaKey]);
  const statuses = useMemo(() => (statusKey ? statusKey.split('\n') : []), [statusKey]);
  const sortKey = params.get('sort') ?? 'account';
  const dir: SortDir = params.get('dir') === 'desc' ? 'desc' : 'asc';

  const setParam = useCallback(
    (key: string, value: string | null) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  /** Toggles one value of a multi-value filter, from the current URL (see MultiFilter's onToggle). */
  const toggleMulti = useCallback(
    (key: FilterKey, value: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const legacy = key === 'store' ? prev.getAll('account') : [];
          const current = [...prev.getAll(key), ...legacy];
          const values = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
          next.delete(key);
          if (key === 'store') next.delete('account');
          for (const v of values) next.append(key, v);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const clearMulti = useCallback(
    (key: FilterKey) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete(key);
          if (key === 'store') next.delete('account');
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const onSort = useCallback(
    (key: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const same = (prev.get('sort') ?? 'account') === key;
          const nextDir = same && prev.get('dir') !== 'desc' ? 'desc' : 'asc';
          if (key === 'account' && nextDir === 'asc') next.delete('sort');
          else next.set('sort', key);
          if (nextDir === 'asc') next.delete('dir');
          else next.set('dir', 'desc');
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const all = useMemo(() => listings.data?.items ?? [], [listings.data]);
  const campaignTypes = useMemo(() => listings.data?.campaignTypes ?? [], [listings.data]);
  const columns = useMemo(() => listingColumns(campaignTypes), [campaignTypes]);
  const deferredQ = useDeferredValue(q);
  const rows = useMemo(
    () => sortRows(filterListings(all, { q: deferredQ, brands, stores, vas, statuses }), columns, sortKey, dir),
    [all, columns, deferredQ, brands, stores, vas, statuses, sortKey, dir],
  );

  const brandOptions = useMemo(() => optionsOf(all, brandValue, (r) => r.brandName, 'No brand'), [all]);
  const storeOptions = useMemo(() => optionsOf(all, storeValue, (r) => r.accountName, 'No store'), [all]);
  // PPC VA and status are text from the sheet (e.g. "N/A", "On Hold"); matched case-insensitively.
  const vaOptions = useMemo(() => optionsOf(all, vaValue, (r) => r.ppcVa?.name, 'No PPC VA'), [all]);
  const statusOptions = useMemo(() => optionsOf(all, statusValue, (r) => r.status?.value, 'No status'), [all]);

  // The row is kept after close so the exit animation has content.
  const [hist, setHist] = useState<{ row: ListingRow; open: boolean; seq: number } | null>(null);
  const onHistory = useCallback((row: ListingRow) => setHist((h) => ({ row, open: true, seq: (h?.seq ?? 0) + 1 })), []);

  const filtered = q !== '' || brands.length + stores.length + vas.length + statuses.length > 0;
  const clearFilters = () => setParams(new URLSearchParams(sortKey !== 'account' || dir !== 'asc' ? { sort: sortKey, ...(dir === 'desc' ? { dir } : {}) } : {}), { replace: true });

  return (
    <>
      <PageHeader
        title="Campaign Listings"
        description={
          <>
            One row per store and ASIN, with the latest status, PPC VA, campaigns, inventory and notes from the sheet.
            <SyncedNote className="mt-1.5" />
          </>
        }
        actions={
          <Button variant="ghost" size="sm" asChild>
            <Link to="/listings/deleted">Deleted campaign listings</Link>
          </Button>
        }
      />

      {all.length === 0 ? null : (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-72 min-w-48 flex-1 sm:flex-none">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              name="q"
              aria-label="Search campaign listings"
              placeholder="Search ASIN, description, brand, store…"
              autoComplete="off"
              spellCheck={false}
              value={q}
              onChange={(e) => setParam('q', e.target.value)}
              className="h-8 bg-card pl-8 [&::-webkit-search-cancel-button]:hidden"
            />
          </div>
          <MultiFilter label="Filter by brand" allLabel="All brands" pluralLabel="Brands" options={brandOptions} selected={brands} onToggle={(v) => toggleMulti('brand', v)} onClear={() => clearMulti('brand')} />
          <MultiFilter label="Filter by store" allLabel="All stores" pluralLabel="Stores" options={storeOptions} selected={stores} onToggle={(v) => toggleMulti('store', v)} onClear={() => clearMulti('store')} />
          <MultiFilter label="Filter by PPC VA" allLabel="All PPC VAs" pluralLabel="PPC VAs" options={vaOptions} selected={vas} onToggle={(v) => toggleMulti('va', v)} onClear={() => clearMulti('va')} />
          <MultiFilter label="Filter by status" allLabel="All statuses" pluralLabel="Statuses" options={statusOptions} selected={statuses} onToggle={(v) => toggleMulti('status', v)} onClear={() => clearMulti('status')} />
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="text-muted-foreground">
              <X />
              Clear
            </Button>
          ) : null}
          <p className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {listings.data
              ? filtered
                ? `${rows.length} of ${all.length} campaign listings`
                : `${all.length} campaign listing${all.length === 1 ? '' : 's'}`
              : null}
          </p>
        </div>
      )}

      {listings.isPending ? (
        <ListingsTableSkeleton />
      ) : listings.isError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive">
          <span>Could not load campaign listings. {errorMessage(listings.error)}</span>
          <Button size="sm" variant="outline" onClick={() => void listings.refetch()}>
            Try again
          </Button>
        </div>
      ) : all.length === 0 ? (
        <div className="grid place-items-center rounded-md border border-dashed bg-card px-6 py-16 text-center">
          <h2 className="text-base font-semibold">No campaign listings yet</h2>
          <p className="mt-1 max-w-[52ch] text-sm text-muted-foreground">
            A campaign listing is one ASIN sold by one store, as a row of the sheet’s PL ASINs Monitoring tab. Sync the
            sheet to bring them in.
          </p>
          <Button size="sm" className="mt-4" asChild>
            <Link to="/sync">Go to Sheet sync</Link>
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="grid place-items-center rounded-md border border-dashed bg-card px-6 py-14 text-center">
          <h2 className="text-base font-semibold">No campaign listings match</h2>
          <p className="mt-1 max-w-[52ch] text-sm break-words text-muted-foreground">
            {q ? <>Nothing matches “{q}” with the current filters. </> : 'Nothing matches the current filters. '}
            Search looks at ASIN, description, brand, store, PPC VA and status.
          </p>
          <Button size="sm" variant="outline" className="mt-4" onClick={clearFilters}>
            Clear search and filters
          </Button>
        </div>
      ) : (
        <ListingsTable
          rows={rows}
          columns={columns}
          campaignTypes={campaignTypes}
          sortKey={sortKey}
          dir={dir}
          onSort={onSort}
          onHistory={onHistory}
        />
      )}

      {hist ? (
        <HistoryDialog
          key={hist.seq}
          row={hist.row}
          open={hist.open}
          onOpenChange={(open) => setHist((h) => (h ? { ...h, open } : h))}
          returnFocus={() =>
            document.querySelector<HTMLElement>(`[data-row-id="${hist.row.id}"] button[title="View history"]`) ??
            document.querySelector<HTMLElement>('[role="region"][aria-label="Campaign Listings"]')
          }
        />
      ) : null}
    </>
  );
}
