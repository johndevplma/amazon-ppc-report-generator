import { formatInt, formatTimestamp } from '@shared/format';
import {
  MONITORING_TAB,
  PRICING_TAB,
  type SheetIssue,
  type SheetSyncConfirmations,
  type SheetSyncCounts,
  type SheetSyncRecord,
  type SheetSyncSource,
} from '@shared/sheet-sync/types';
import { AlertTriangle, CircleCheck, CircleX, FileSpreadsheet, LoaderCircle, Sheet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { formatRelative } from '@/lib/relative-time';
import { cn } from '@/lib/utils';
import { useSyncStatus } from './api';
import { busyLabel, type SyncPhase } from './useSheetSync';

export const plural = (n: number, one: string, many = `${one}s`) => `${formatInt(n)} ${n === 1 ? one : many}`;

export function sourceLabel(source: SheetSyncSource, filename: string | null): string {
  return source === 'google' ? 'Google Sheet' : (filename ?? 'Uploaded file');
}

export function SourceIcon({ source, className }: { source: SheetSyncSource; className?: string }) {
  const Icon = source === 'google' ? Sheet : FileSpreadsheet;
  return <Icon aria-hidden className={cn('size-4 shrink-0 text-muted-foreground', className)} />;
}

// ---------------------------------------------------------------- "From the sheet" line on read-only screens

/** "From the sheet · synced 3 hours ago · Sheet sync" under the header of every master-data screen. */
export function SyncedNote({ className }: { className?: string }) {
  const status = useSyncStatus();
  const last = status.data?.lastSync ?? null;
  return (
    <span className={cn('flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground', className)}>
      <Sheet aria-hidden className="size-3.5" />
      <span>From the sheet</span>
      <span aria-hidden>·</span>
      {status.isPending ? (
        <span>checking the last sync…</span>
      ) : last ? (
        <time dateTime={last.at} title={formatTimestamp(last.at)}>
          synced {formatRelative(last.at)}
        </time>
      ) : (
        <span className="text-warning">never synced</span>
      )}
      <span aria-hidden>·</span>
      <Link to="/sync" className="rounded-sm font-medium text-primary underline-offset-2 hover:underline">
        {last ? 'Sheet sync' : 'Sync the sheet'}
      </Link>
    </span>
  );
}

// ---------------------------------------------------------------- blocking errors

const TABS = [MONITORING_TAB, PRICING_TAB] as const;

/** Every blocking problem, grouped by tab, in sheet order. */
export function SheetIssuesList({ errors, children }: { errors: SheetIssue[]; children?: ReactNode }) {
  const byTab = TABS.map((tab) => ({
    tab,
    items: errors
      .filter((e) => e.tab === tab)
      .sort((a, b) => (a.row ?? 0) - (b.row ?? 0)),
  })).filter((g) => g.items.length > 0);
  return (
    <section aria-labelledby="sheet-issues-title" className="overflow-hidden rounded-md border border-destructive/30 bg-card">
      <div role="alert" className="flex items-start gap-3 border-b border-destructive/20 bg-destructive-soft px-4 py-3">
        <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1">
          <h2 id="sheet-issues-title" className="text-sm font-semibold text-destructive">
            The sheet has {plural(errors.length, 'problem')}. Nothing was synced.
          </h2>
          <p className="mt-0.5 text-sm text-foreground/80">Fix the sheet and sync again. Every problem is listed, not just the first.</p>
        </div>
        {children ? <div className="shrink-0">{children}</div> : null}
      </div>
      <div className="max-h-[min(60dvh,36rem)] overflow-auto">
        {byTab.map((g) => (
          <div key={g.tab}>
            <h3 className="sticky top-0 z-10 flex items-baseline gap-2 border-b bg-chrome px-4 py-1.5 text-xs font-semibold">
              {g.tab}
              <span className="font-normal text-muted-foreground tabular-nums">{plural(g.items.length, 'problem')}</span>
            </h3>
            <table className="w-full border-separate border-spacing-0 text-sm">
              <caption className="sr-only">Problems on the {g.tab} tab</caption>
              <thead>
                <tr className="text-xs text-muted-foreground">
                  <th scope="col" className="w-16 border-b px-4 py-1.5 text-right font-medium">Row</th>
                  <th scope="col" className="w-44 border-b px-3 py-1.5 text-left font-medium">Column</th>
                  <th scope="col" className="w-44 border-b px-3 py-1.5 text-left font-medium">Value</th>
                  <th scope="col" className="border-b px-3 py-1.5 text-left font-medium">Problem</th>
                </tr>
              </thead>
              <tbody>
                {g.items.map((e, i) => (
                  <tr key={i} className="align-top">
                    <td className="border-b px-4 py-1.5 text-right tabular-nums">
                      {e.row ?? <span className="text-muted-foreground">Header</span>}
                    </td>
                    <td className="max-w-44 border-b px-3 py-1.5">
                      <span className="block truncate" title={e.column ?? undefined}>
                        {e.column ?? <span className="text-muted-foreground">-</span>}
                      </span>
                    </td>
                    <td className="max-w-44 border-b px-3 py-1.5">
                      {e.value ? (
                        <span className="block truncate font-medium" title={e.value}>
                          {e.value}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{e.value === '' ? '(blank)' : '-'}</span>
                      )}
                    </td>
                    <td className="min-w-56 border-b px-3 py-1.5 break-words">{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SheetWarnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-warning/25 bg-warning-soft px-4 py-3 text-sm">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <ul className="grid gap-1">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- confirmation

function NameList({ title, names, note }: { title: string; names: string[]; note?: string }) {
  if (names.length === 0) return null;
  return (
    <section className="grid gap-1.5">
      <h3 className="text-sm font-medium">
        {title} <span className="font-normal text-muted-foreground tabular-nums">({formatInt(names.length)})</span>
      </h3>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      <ul className="max-h-36 overflow-y-auto rounded-md border bg-card px-3 py-1.5 text-sm">
        {names.map((n) => (
          <li key={n} className="truncate py-0.5" title={n}>
            {n}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Asks before a sync that adds or removes stores or campaign types, or removes many campaign listings (always on the very first sync). */
export function SyncConfirmDialog({
  open,
  confirmations,
  restarted,
  firstSync,
  warnings = [],
  confirmLabel = 'Sync these changes',
  onConfirm,
  onCancel,
}: {
  open: boolean;
  confirmations: SheetSyncConfirmations | null;
  restarted: boolean;
  firstSync: boolean;
  /** Parser warnings of the sheet being confirmed (e.g. more campaign types than the PDFs are designed for). */
  warnings?: string[];
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const c = confirmations ?? {
    storesAdded: [],
    storesRemoved: [],
    campaignTypesAdded: [],
    campaignTypesRemoved: [],
    listingsRemoved: [],
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{firstSync ? 'First sync from the sheet' : 'Check these changes before syncing'}</AlertDialogTitle>
          <AlertDialogDescription>
            {firstSync
              ? 'Everything in the sheet is new to the app. Check the stores and campaign types, then sync.'
              : 'Check these changes before they reach the app. Nothing is saved until you sync.'}
          </AlertDialogDescription>
          {restarted ? (
            <p role="status" className="rounded-md bg-info-soft px-3 py-2 text-sm text-accent-foreground">
              Someone else synced while you were reviewing. These lists are compared with their sync.
            </p>
          ) : null}
        </AlertDialogHeader>
        <div className="-mx-6 grid min-h-0 gap-4 overflow-y-auto px-6">
          <SheetWarnings warnings={warnings} />
          <NameList title="Stores added" names={c.storesAdded} />
          <NameList
            title="Stores no longer in the sheet"
            names={c.storesRemoved}
            note="They become inactive: their imports and reports stay, but they are not offered for new uploads or store reports."
          />
          <NameList title="Campaign types added" names={c.campaignTypesAdded} note="Each becomes a column in Campaign Listings and new reports." />
          <NameList
            title="Campaign types no longer in the sheet"
            names={c.campaignTypesRemoved}
            note="Their columns leave Campaign Listings and new reports. Finalized reports keep them."
          />
          <NameList
            title="Campaign listings no longer in the sheet"
            names={c.listingsRemoved.map((l) => `${l.asin} · ${l.store}`)}
            note="Many campaign listings would be removed (rows deleted, or their PPC VA cleared). If one comes back later it starts without its history. Cancel and check the sheet if this is not intended."
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------- summary

const COUNT_LABELS: [keyof SheetSyncCounts, string, string][] = [
  ['storesCreated', 'store added', 'stores added'],
  ['storesReactivated', 'store active again', 'stores active again'],
  ['storesDeactivated', 'store made inactive', 'stores made inactive'],
  ['brandsCreated', 'brand added', 'brands added'],
  ['asinsCreated', 'ASIN added', 'ASINs added'],
  ['asinsUpdated', 'ASIN updated', 'ASINs updated'],
  ['listingsCreated', 'campaign listing added', 'campaign listings added'],
  ['listingsRemoved', 'campaign listing removed', 'campaign listings removed'],
  ['listingsChanged', 'campaign listing with new values', 'campaign listings with new values'],
  ['pricingChanged', 'ASIN with new pricing', 'ASINs with new pricing'],
  ['campaignTypesAdded', 'campaign type added', 'campaign types added'],
  ['campaignTypesRemoved', 'campaign type removed', 'campaign types removed'],
];

/** Non-zero counts as short phrases ("3 stores added"); empty when the sync changed nothing. */
export function countPhrases(counts: SheetSyncCounts): string[] {
  return COUNT_LABELS.filter(([k]) => (counts[k] ?? 0) > 0).map(([k, one, many]) => `${formatInt(counts[k])} ${counts[k] === 1 ? one : many}`);
}

export function SyncSummary({
  sync,
  stats,
  warnings,
}: {
  sync: SheetSyncRecord;
  stats?: { monitoringRows: number; skippedNoPpcVa: number; pricingRows: number };
  warnings: string[];
}) {
  const phrases = countPhrases(sync.counts);
  return (
    <section aria-labelledby="sync-summary-title" className="grid gap-3 rounded-md border border-success/25 bg-card px-4 py-3">
      <div role="status" className="flex items-start gap-3">
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <div className="min-w-0">
          <h2 id="sync-summary-title" className="text-sm font-semibold">
            {phrases.length ? 'Synced from the sheet' : 'Synced: the app already matched the sheet'}
          </h2>
          <p className="text-xs text-muted-foreground">
            {sourceLabel(sync.source, sync.filename)} · {formatTimestamp(sync.at)}
            {stats
              ? ` · ${plural(stats.monitoringRows, 'row')} read${stats.skippedNoPpcVa ? `, ${formatInt(stats.skippedNoPpcVa)} skipped (no PPC VA)` : ''}`
              : ''}
          </p>
        </div>
      </div>
      {phrases.length ? (
        <ul className="grid gap-x-6 gap-y-1 pl-7 text-sm tabular-nums sm:grid-cols-2">
          {phrases.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <SheetWarnings warnings={warnings} />
    </section>
  );
}

/** The sheet matched the app: nothing was applied and no sync was recorded. */
export function SyncUnchanged({
  source,
  filename,
  stats,
  warnings,
}: {
  source: SheetSyncRecord['source'];
  filename: string | null;
  stats: { monitoringRows: number };
  warnings: string[];
}) {
  return (
    <section aria-labelledby="sync-unchanged-title" className="grid gap-3 rounded-md border bg-card px-4 py-3">
      <div role="status" className="flex items-start gap-3">
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <div className="min-w-0">
          <h2 id="sync-unchanged-title" className="text-sm font-semibold">
            The app already matches the sheet
          </h2>
          <p className="text-xs text-muted-foreground">
            {sourceLabel(source, filename)} · {plural(stats.monitoringRows, 'row')} read · nothing to sync, the last sync
            stands
          </p>
        </div>
      </div>
      <SheetWarnings warnings={warnings} />
    </section>
  );
}

// ---------------------------------------------------------------- phase view (busy / failed)

export function SyncBusy({ phase }: { phase: SyncPhase }) {
  const label = busyLabel(phase);
  if (!label) return null;
  return (
    <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
      {label}
    </p>
  );
}

export function SyncFailed({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-start gap-3 rounded-md border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm">
      <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-destructive">The sync did not run</p>
        <p className="mt-0.5 break-words text-foreground/80">{message}</p>
      </div>
      {children}
    </div>
  );
}
