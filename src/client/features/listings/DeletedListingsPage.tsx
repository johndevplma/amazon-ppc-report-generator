import type { ListingRow } from '@shared/api-types';
import { formatTimestamp } from '@shared/format';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { useDeletedListings } from './api';
import { HistoryDialog } from './HistoryDialog';
import { TableFrame } from './ListingsTable';

const th = 'sticky top-0 z-10 h-10 border-b bg-chrome px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground';
const td = 'h-10 border-b px-3 align-middle whitespace-nowrap';

export default function DeletedListingsPage() {
  const q = useDeletedListings();
  const [hist, setHist] = useState<{ row: ListingRow; open: boolean; seq: number } | null>(null);
  return (
    <>
      <PageHeader
        title="Deleted campaign listings"
        description="Campaign listings a sync removed because their row left the sheet (or lost its PPC VA). Their history is kept; if the row comes back, the next sync starts a fresh campaign listing."
        actions={
          <Button variant="ghost" size="sm" asChild>
            <Link to="/listings">
              <ArrowLeft />
              Back to Campaign Listings
            </Link>
          </Button>
        }
      />
      {q.isPending ? (
        <div aria-busy="true" className="space-y-px overflow-hidden rounded-md border bg-card">
          <span className="sr-only">Loading deleted campaign listings…</span>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex h-10 items-center gap-6 px-3">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-64" />
              <Skeleton className="h-3.5 w-32" />
            </div>
          ))}
        </div>
      ) : q.isError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive">
          <span>Could not load deleted campaign listings. {errorMessage(q.error)}</span>
          <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
            Try again
          </Button>
        </div>
      ) : q.data.length === 0 ? (
        <div className="grid place-items-center rounded-md border border-dashed bg-card px-6 py-14 text-center">
          <h2 className="text-base font-semibold">No deleted campaign listings</h2>
          <p className="mt-1 max-w-[52ch] text-sm text-muted-foreground">
            When a row leaves the sheet, the next sync removes its campaign listing and it shows up here with its full history.
          </p>
        </div>
      ) : (
        <TableFrame label="Deleted campaign listings">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <caption className="sr-only">Deleted campaign listings, most recently removed first</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>Store</th>
                <th scope="col" className={th}>ASIN</th>
                <th scope="col" className={th}>Description</th>
                <th scope="col" className={th}>Brand</th>
                <th scope="col" className={th}>Removed</th>
                <th scope="col" className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.id} className="hover:bg-accent/50">
                  <th scope="row" className={`${td} max-w-[220px] text-left font-medium`}>
                    <span className="block truncate" title={r.accountName}>{r.accountName}</span>
                  </th>
                  <td className={`${td} tabular-nums`}>{r.asin}</td>
                  <td className={`${td} max-w-[360px] min-w-[200px]`}>
                    <span className="block truncate" title={r.description}>{r.description || '-'}</span>
                  </td>
                  <td className={`${td} max-w-[180px]`}>
                    <span className="block truncate" title={r.brandName}>{r.brandName}</span>
                  </td>
                  <td className={`${td} tabular-nums`}>{formatTimestamp(r.deletedAt)}</td>
                  <td className={`${td} w-px text-right`}>
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`View history of ${r.asin} (${r.accountName})`}
                      onClick={() => setHist((h) => ({ row: r, open: true, seq: (h?.seq ?? 0) + 1 }))}
                    >
                      View history
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
      {hist ? (
        <HistoryDialog key={hist.seq} row={hist.row} open={hist.open} onOpenChange={(open) => setHist((h) => (h ? { ...h, open } : h))} />
      ) : null}
    </>
  );
}
