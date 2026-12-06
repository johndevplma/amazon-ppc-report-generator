import { LEGACY_CAMPAIGN_KEYS, LEGACY_CAMPAIGN_LABELS, type ListingRow } from '@shared/api-types';
import { formatCents, formatDate, formatInt, formatTimestamp } from '@shared/format';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { useListingHistory, userLabel, type HistoryEntry } from './api';
import { StatusBadge } from './parts';

export interface DialogProps {
  row: ListingRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where focus goes when the dialog closes, when the trigger is gone. */
  returnFocus?: () => HTMLElement | null;
}

/** Radix onCloseAutoFocus handler that sends focus back to a still-mounted element. */
function returnFocusHandler(returnFocus?: () => HTMLElement | null) {
  return (e: Event) => {
    const el = returnFocus?.();
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
}

const SOURCE_LABEL: Record<string, string> = { sheet: 'from the sheet', import: 'import', api: 'API', manual: 'entered in the app' };

/** Campaign counts of one fact as [label, value] pairs: sheet facts by type name, legacy facts by fixed key. */
function campaignPairs(data: Extract<HistoryEntry, { kind: 'campaigns' }>['data']): [string, number | null][] {
  const rest: [string, number | null][] = data.counts
    ? Object.entries(data.counts)
    : LEGACY_CAMPAIGN_KEYS.map((k) => [LEGACY_CAMPAIGN_LABELS[k], typeof data[k] === 'number' ? (data[k] as number) : null]);
  return [['Active', data.active ?? null], ...rest];
}

const KIND_LABEL: Record<HistoryEntry['kind'], string> = {
  created: 'Campaign listing added',
  deleted: 'Campaign listing removed',
  inventory: 'Inventory',
  campaigns: 'Campaigns',
  status: 'Status',
  ppcVa: 'PPC VA',
  price: 'Our price',
  notes: 'Notes',
};

function EntryBody({ e }: { e: HistoryEntry }) {
  switch (e.kind) {
    case 'created':
    case 'deleted':
      return null;
    case 'inventory':
      return (
        <p className="tabular-nums">
          {formatInt(e.data.quantity)}
          {e.data.remark ? <span className="text-muted-foreground"> · {e.data.remark}</span> : null}
        </p>
      );
    case 'campaigns':
      return (
        // Four per row so labels like "Catch All Auto" read in full; a label that still wraps (narrow
        // screens) keeps its value on the shared baseline of the row.
        <dl className="grid grid-cols-4 gap-x-4 gap-y-2 text-xs">
          {campaignPairs(e.data).map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col justify-between gap-0.5">
              <dt className="leading-tight break-words text-muted-foreground">{label}</dt>
              <dd className="text-sm tabular-nums">{formatInt(value)}</dd>
            </div>
          ))}
        </dl>
      );
    case 'status':
      return e.data.status ? <StatusBadge status={e.data.status} /> : <p className="text-muted-foreground">(cleared)</p>;
    case 'ppcVa':
      return e.data.user ? <p>{userLabel(e.data.user)}</p> : <p>{e.data.name || <span className="text-muted-foreground">(cleared)</span>}</p>;
    case 'price':
      return <p className="tabular-nums">{formatCents(e.data.cents)}</p>;
    case 'notes':
      return (
        <div className="grid gap-1.5">
          <p className="text-xs text-muted-foreground">Changed to</p>
          <p className="break-words whitespace-pre-wrap">{e.data.newText || <span className="text-muted-foreground">(cleared)</span>}</p>
          {e.data.oldText ? (
            <details className="text-xs text-muted-foreground">
              <summary className="w-fit cursor-pointer rounded-sm hover:text-foreground">Previous text</summary>
              <p className="mt-1 break-words whitespace-pre-wrap">{e.data.oldText}</p>
            </details>
          ) : null}
        </div>
      );
  }
}

export function HistoryDialog({ row, open, onOpenChange, returnFocus }: DialogProps) {
  const h = useListingHistory(open ? row.id : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="grid max-h-[85dvh] grid-rows-[auto_1fr] gap-0 p-0 sm:max-w-2xl"
        onCloseAutoFocus={returnFocusHandler(returnFocus)}
      >
        <DialogHeader className="min-w-0 gap-1.5 border-b px-6 pt-5 pb-4 pr-12">
          <DialogTitle className="text-base">History</DialogTitle>
          <DialogDescription className="min-w-0 truncate">
            <span className="font-medium text-foreground tabular-nums">{row.asin}</span> · {row.accountName}
            {row.deletedAt ? ' · removed' : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-6 py-2">
          {h.isPending ? (
            <div aria-busy="true" className="space-y-4 py-3">
              <span className="sr-only">Loading history…</span>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-3.5 w-40" />
                  <Skeleton className="h-3.5 w-64" />
                </div>
              ))}
            </div>
          ) : h.isError ? (
            <div role="alert" className="flex items-center justify-between gap-4 py-4 text-sm text-destructive">
              <span>Could not load the history. {errorMessage(h.error)}</span>
              <Button size="sm" variant="outline" onClick={() => void h.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <ol className="divide-y">
              {h.data.map((e, i) => (
                <li key={`${e.kind}-${e.at}-${i}`} className="grid gap-1.5 py-3 sm:grid-cols-[9rem_1fr] sm:gap-4">
                  <div className="text-xs text-muted-foreground">
                    <div className="font-medium text-foreground">{KIND_LABEL[e.kind]}</div>
                    {e.asOf ? <div className="tabular-nums">As of {formatDate(e.asOf)}</div> : null}
                  </div>
                  <div className="min-w-0 space-y-1 text-sm">
                    <EntryBody e={e} />
                    <p className="text-xs text-muted-foreground">
                      {userLabel(e.author)} · {formatTimestamp(e.at)}
                      {e.data && 'source' in e.data ? ` · ${SOURCE_LABEL[e.data.source] ?? e.data.source}` : ''}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
