import type { AsinRecord, BuyBoxObservation } from '@shared/api-types';
import { formatCents, formatDate, formatInt, formatTimestamp } from '@shared/format';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { qk } from './shared';

/** Read-only pricing history of one ASIN (Pricing Position tab, one entry per sync that changed it). */
export function PricingHistoryDialog({ asin, open, onClose }: { asin: AsinRecord | null; open: boolean; onClose: () => void }) {
  const history = useQuery({
    queryKey: qk.buybox(asin?.id ?? 0),
    queryFn: () => api.get<{ items: BuyBoxObservation[] }>(`/asins/${asin!.id}/buybox`),
    enabled: open && !!asin,
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-[52rem]">
        <DialogHeader className="border-b px-6 pt-5 pb-4 pr-12">
          <DialogTitle>Pricing history</DialogTitle>
          <DialogDescription className="truncate" title={asin?.description}>
            <span className="font-medium text-foreground tabular-nums">{asin?.asin}</span>
            {asin?.description ? ` · ${asin.description}` : null}
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-y-auto px-6 pt-3 pb-6">
          <History query={history} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function History({ query }: { query: UseQueryResult<{ items: BuyBoxObservation[] }> }) {
  if (query.isPending) {
    return (
      <div aria-busy="true" className="mt-3 grid gap-2">
        <span className="sr-only">Loading…</span>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div role="alert" className="flex items-center justify-between gap-4 py-2 text-sm text-destructive">
        <span>Could not load the pricing history.</span>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  const items = query.data.items;
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">No pricing yet. The Pricing Position tab of the sheet fills it at the next sync.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-md border bg-card">
      <table className="w-full text-sm">
        <caption className="sr-only">Pricing entries, newest first</caption>
        <thead className="text-xs text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="h-8 px-2.5 text-left font-medium">As of</th>
            <th scope="col" className="px-2.5 text-left font-medium">Buy Box owner</th>
            <th scope="col" className="px-2.5 text-right font-medium">Buy Box price</th>
            <th scope="col" className="px-2.5 text-right font-medium">Our Price</th>
            <th scope="col" className="px-2.5 text-right font-medium">Sellers</th>
            <th scope="col" className="px-2.5 text-left font-medium">Recorded</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o, i) => (
            <tr key={o.id} className="border-b align-top last:border-0">
              <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums">
                {formatDate(o.asOf)}
                {i === 0 ? (
                  <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-2xs">
                    Latest
                  </Badge>
                ) : null}
              </td>
              <td className="max-w-48 px-2.5 py-1.5">
                <OwnerLabel obs={o} />
                {o.remark ? <p className="mt-0.5 text-xs break-words text-muted-foreground">{o.remark}</p> : null}
              </td>
              <td className="px-2.5 py-1.5 text-right whitespace-nowrap tabular-nums">{formatCents(o.priceCents)}</td>
              <td className="px-2.5 py-1.5 text-right whitespace-nowrap tabular-nums">{formatCents(o.ourPriceCents)}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{formatInt(o.sellers)}</td>
              <td className="px-2.5 py-1.5 text-xs whitespace-nowrap text-muted-foreground">
                {o.source === 'sheet' ? 'Sheet sync' : 'Entered'} · {o.author ? (o.author.name ?? o.author.email) : '-'}
                <div className="tabular-nums">{formatTimestamp(o.createdAt)}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Owner name with a quiet marker for our own stores vs competitors. */
export function OwnerLabel({ obs }: { obs: Pick<BuyBoxObservation, 'ownerAccountId' | 'ownerName'> }) {
  if (!obs.ownerName) return <span className="text-muted-foreground">-</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate" title={obs.ownerName}>
        {obs.ownerName}
      </span>
      {obs.ownerAccountId !== null ? (
        <Badge variant="outline" className="shrink-0 border-success/30 bg-success-soft px-1.5 py-0 text-2xs text-success">
          Ours
        </Badge>
      ) : null}
    </span>
  );
}
