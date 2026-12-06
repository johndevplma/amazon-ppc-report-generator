import { formatTimestamp } from '@shared/format';
import type { SheetSyncRecord, SheetSyncStatus } from '@shared/sheet-sync/types';
import { RefreshCw, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/relative-time';
import { cn } from '@/lib/utils';
import { useSyncStatus } from './api';
import {
  SheetIssuesList,
  SheetWarnings,
  SourceIcon,
  SyncBusy,
  SyncConfirmDialog,
  SyncFailed,
  SyncSummary,
  SyncUnchanged,
  countPhrases,
  sourceLabel,
} from './parts';
import { useSheetSync, type SyncPhase } from './useSheetSync';

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

export default function SyncPage() {
  const status = useSyncStatus();
  const sync = useSheetSync();
  const { phase, busy } = sync;
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const configured = status.data?.googleConfigured ?? false;

  // A file dropped beside the drop zone must not navigate the tab away.
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  const upload = (files: FileList | File[] | null) => {
    const file = files ? Array.from(files)[0] : undefined;
    if (file && !busy) void sync.run({ source: 'upload', file });
  };

  return (
    <>
      <PageHeader
        title="Sheet sync"
        description="The Google Sheet is the source of truth for stores, brands, ASINs, campaign listings and pricing. A sync copies it into the app; reports read the app."
        actions={
          <>
            <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
              <Upload />
              Upload .xlsx
            </Button>
            <Button
              disabled={busy || !configured}
              aria-describedby={!configured && status.data ? 'sync-not-configured' : undefined}
              onClick={() => void sync.run({ source: 'google' })}
            >
              <RefreshCw className={cn(busy && phase.kind === 'reading' && phase.source === 'google' && 'animate-spin motion-reduce:animate-none')} />
              Sync from Sheet
            </Button>
          </>
        }
      />
      <input
        ref={fileInput}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        hidden
        tabIndex={-1}
        aria-hidden
        data-testid="sync-file-input"
        onChange={(e) => {
          const files = e.target.files;
          upload(files ? Array.from(files) : null);
          e.target.value = '';
        }}
      />

      <div className="grid max-w-5xl gap-6">
        {status.isError ? (
          <SyncFailed message={`Could not load the sync status. ${errorMessage(status.error)}`}>
            <Button size="sm" variant="outline" onClick={() => void status.refetch()}>
              Try again
            </Button>
          </SyncFailed>
        ) : (
          <LastSync status={status.data} pending={status.isPending} />
        )}

        {status.data ? <GoogleAccess status={status.data} /> : null}

        <div
          className={cn(
            'grid place-items-center gap-2 rounded-md border border-dashed bg-card px-6 py-6 text-center transition-colors duration-150',
            dragOver && 'border-primary bg-info-soft',
            busy && 'opacity-60',
          )}
          onDragEnter={(e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragOver={(e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
          }}
          onDrop={(e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
            upload(e.dataTransfer.files);
          }}
        >
          <p className="text-sm">
            <span className="font-medium">{dragOver ? 'Drop to read the file' : 'Drop an .xlsx export of the sheet here'}</span>
            {dragOver ? null : (
              <>
                {' '}
                or{' '}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                  className="rounded-sm font-medium text-primary underline-offset-2 hover:underline disabled:pointer-events-none"
                >
                  choose a file
                </button>
              </>
            )}
          </p>
          <p className="max-w-[60ch] text-xs text-muted-foreground">
            In Google Sheets: File &gt; Download &gt; Microsoft Excel (.xlsx). The file is read in this browser and only the
            parsed rows are sent; the file itself is not stored.
          </p>
        </div>

        <div aria-live="polite" className="grid gap-4 empty:hidden">
          <PhaseView phase={phase} onRetry={sync.reset} />
        </div>

        <RecentSyncs status={status.data} pending={status.isPending} />
      </div>

      <SyncConfirmDialog
        open={phase.kind === 'confirm'}
        confirmations={phase.kind === 'confirm' ? phase.preview.confirmations : null}
        restarted={phase.kind === 'confirm' && phase.restarted}
        warnings={phase.kind === 'confirm' ? phase.ctx.warnings : []}
        firstSync={!status.data?.lastSync}
        onConfirm={sync.confirm}
        onCancel={sync.reset}
      />
    </>
  );
}

function PhaseView({ phase, onRetry }: { phase: SyncPhase; onRetry: () => void }) {
  switch (phase.kind) {
    case 'idle':
    case 'confirm':
      return null;
    case 'reading':
    case 'checking':
    case 'applying':
      return <SyncBusy phase={phase} />;
    case 'invalid':
      return (
        <>
          <SheetIssuesList errors={phase.errors}>
            <Button size="sm" variant="outline" onClick={onRetry}>
              Dismiss
            </Button>
          </SheetIssuesList>
          <SheetWarnings warnings={phase.warnings} />
        </>
      );
    case 'failed':
      return (
        <SyncFailed message={phase.message}>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Dismiss
          </Button>
        </SyncFailed>
      );
    case 'unchanged':
      return (
        <SyncUnchanged
          source={phase.ctx.source}
          filename={phase.ctx.filename}
          stats={phase.ctx.snapshot.stats}
          warnings={phase.ctx.warnings}
        />
      );
    case 'done':
      return <SyncSummary sync={phase.sync} stats={phase.ctx.snapshot.stats} warnings={phase.ctx.warnings} />;
  }
}

function By({ rec }: { rec: SheetSyncRecord }) {
  return <>{rec.by ? (rec.by.name ?? rec.by.email) : '-'}</>;
}

function LastSync({ status, pending }: { status: SheetSyncStatus | undefined; pending: boolean }) {
  if (pending || !status) {
    return (
      <section aria-busy="true" className="grid gap-2 rounded-md border bg-card px-4 py-3">
        <span className="sr-only">Loading the last sync…</span>
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-3.5 w-72" />
      </section>
    );
  }
  const last = status.lastSync;
  if (!last) {
    return (
      <section aria-labelledby="last-sync-title" className="rounded-md border border-dashed bg-card px-4 py-4">
        <h2 id="last-sync-title" className="text-base font-semibold">
          Never synced
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
          Campaign Listings, the ASIN catalog, stores and brands stay empty until the first sync, and reports can’t be
          created. {status.googleConfigured ? 'Sync from the sheet' : 'Upload an .xlsx export of the sheet'} to start.
        </p>
      </section>
    );
  }
  const phrases = countPhrases(last.counts);
  return (
    <section aria-labelledby="last-sync-title" className="grid gap-1 rounded-md border bg-card px-4 py-3">
      <h2 id="last-sync-title" className="text-xs font-medium text-muted-foreground">
        Last sync
      </h2>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <time dateTime={last.at} title={formatTimestamp(last.at)} className="text-base font-semibold">
          {formatRelative(last.at)}
        </time>
        <span className="text-muted-foreground tabular-nums">{formatTimestamp(last.at)}</span>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <span>
          by <By rec={last} />
        </span>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <SourceIcon source={last.source} />
          <span className="truncate" title={sourceLabel(last.source, last.filename)}>
            {sourceLabel(last.source, last.filename)}
          </span>
        </span>
      </p>
      <p className="text-xs text-muted-foreground">{phrases.length ? phrases.join(' · ') : 'No changes: the app already matched the sheet.'}</p>
      {status.campaignTypes.length ? (
        <p className="text-xs text-muted-foreground">
          Campaign types, in sheet order: <span className="text-foreground">{status.campaignTypes.join(', ')}</span>
        </p>
      ) : null}
    </section>
  );
}

function GoogleAccess({ status }: { status: SheetSyncStatus }) {
  if (status.googleConfigured) {
    return status.googleVia === 'service_account' && status.serviceAccountEmail ? (
      <p className="-mt-3 text-xs text-muted-foreground">
        Sync from Sheet reads the sheet as <span className="font-medium break-all text-foreground">{status.serviceAccountEmail}</span>. If
        Google refuses access, share the sheet with that address (Viewer).
      </p>
    ) : null;
  }
  return (
    <div id="sync-not-configured" className="-mt-3 rounded-md border bg-chrome px-4 py-3 text-sm">
      <p className="font-medium">Sync from Sheet is off for this environment</p>
      <p className="mt-0.5 text-muted-foreground">
        The connection to the sheet (an Apps Script web app in the sheet) is not set up, so the app can’t read the sheet
        directly. Upload an .xlsx export instead, or ask the sysad to set it up (docs/SETUP.md, “Sheet sync”).
      </p>
    </div>
  );
}

function RecentSyncs({ status, pending }: { status: SheetSyncStatus | undefined; pending: boolean }) {
  if (pending || !status || status.recent.length === 0) return null;
  return (
    <section aria-labelledby="recent-syncs-title" className="grid gap-2">
      <h2 id="recent-syncs-title" className="text-base font-semibold">
        Recent syncs
      </h2>
      <div className="overflow-x-auto rounded-md border bg-card">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="h-9 border-b bg-chrome px-3 text-left font-medium">When</th>
              <th scope="col" className="border-b bg-chrome px-3 text-left font-medium">By</th>
              <th scope="col" className="border-b bg-chrome px-3 text-left font-medium">Source</th>
              <th scope="col" className="border-b bg-chrome px-3 text-left font-medium">Changes</th>
            </tr>
          </thead>
          <tbody>
            {status.recent.map((r) => {
              const phrases = countPhrases(r.counts);
              return (
                <tr key={r.id} className="align-top [&:last-child>td]:border-b-0">
                  <td className="border-b px-3 py-2 whitespace-nowrap tabular-nums">
                    <time dateTime={r.at}>{formatTimestamp(r.at)}</time>
                  </td>
                  <td className="max-w-44 border-b px-3 py-2">
                    <span className="block truncate">
                      <By rec={r} />
                    </span>
                  </td>
                  <td className="max-w-56 border-b px-3 py-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <SourceIcon source={r.source} />
                      <span className="truncate" title={sourceLabel(r.source, r.filename)}>
                        {sourceLabel(r.source, r.filename)}
                      </span>
                    </span>
                  </td>
                  <td className="min-w-64 border-b px-3 py-2 text-muted-foreground">
                    {phrases.length ? phrases.join(' · ') : 'No changes'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
