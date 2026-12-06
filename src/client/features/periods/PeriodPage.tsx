import type { Period } from '@shared/api-types';
import { formatInt, formatPeriod } from '@shared/format';
import { noAdsMarkerReplaces } from '@shared/imports';
import type { ChecklistRow, ImportSummary, ReplaceConflictDetails } from '@shared/imports-api';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  Circle,
  CircleCheck,
  CircleDashed,
  Ellipsis,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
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
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataTable, InactiveMark, LoadError, MessageRow, SkeletonRows, plural, useDialogTarget } from '@/features/catalog/shared';
import { ApiError, errorMessage } from '@/lib/api';
import { useDocumentTitle } from '@/lib/document-title';
import { cn } from '@/lib/utils';
import { isStale, periodsApi, replaceConflicts, useApplyRow, useChecklist } from './api';
import { FILTERS, filterCounts, filterRows, importLabel, parseFilter, rowImports, shortRange, toExisting, type ChecklistFilter } from './logic';
import { UploadMeta } from './parts';
import { ReviewDialog } from './ReviewDialog';

const COLS = 4;
const ACCEPT = '.xlsx,.xls,.csv,.txt';
const FILTER_LABEL: Record<ChecklistFilter, string> = { all: 'All', missing: 'Missing', warnings: 'Warnings', done: 'Done' };

type Conflicts = ReplaceConflictDetails['conflicts'];

interface RowHandlers {
  upload: (row: ChecklistRow) => void;
  drop: (row: ChecklistRow, files: File[]) => void;
  dragOver: (accountId: number | null) => void;
  markNoAds: (row: ChecklistRow) => void;
  deleteStore: (row: ChecklistRow) => void;
  deleteImport: (row: ChecklistRow, imp: ImportSummary) => void;
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

export default function PeriodPage() {
  const { id: idParam } = useParams();
  const periodId = Number(idParam);
  const checklist = useChecklist(periodId);
  const titlePeriod = checklist.data?.period;
  useDocumentTitle(titlePeriod ? `Imports · ${formatPeriod(titlePeriod.startDate, titlePeriod.endDate)}` : 'Imports');
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get('filter'));
  const q = params.get('q') ?? '';
  const accountParam = Number(params.get('account'));
  const linkedId = Number.isInteger(accountParam) && accountParam > 0 ? accountParam : undefined;

  const setParam = useCallback(
    (key: string, value: string) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value && !(key === 'filter' && value === 'all')) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const data = checklist.data;
  const rows = data?.rows;
  const counts = useMemo(() => filterCounts(rows ?? []), [rows]);
  const visible = useMemo(() => (rows ? filterRows(rows, filter, q, linkedId) : []), [rows, filter, q, linkedId]);

  // ---------------------------------------------------------------- uploads (button + drop)
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<number | null>(null);
  const [review, setReview] = useState<{ accountId: number; files: File[]; key: number; open: boolean } | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);

  const startReview = useCallback((accountId: number, files: File[]) => {
    if (files.length === 0) return;
    setReview((r) => ({ accountId, files, key: (r?.key ?? 0) + 1, open: true }));
  }, []);

  // Files dropped outside a row must not navigate the tab away.
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
    };
    const clear = () => setDragId(null);
    const leaveWindow = (e: globalThis.DragEvent) => {
      if (!e.relatedTarget) setDragId(null);
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    window.addEventListener('drop', clear);
    window.addEventListener('dragend', clear);
    window.addEventListener('dragleave', leaveWindow);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
      window.removeEventListener('drop', clear);
      window.removeEventListener('dragend', clear);
      window.removeEventListener('dragleave', leaveWindow);
    };
  }, []);

  // ---------------------------------------------------------------- dialogs
  const delImport = useDialogTarget<{ row: ChecklistRow; imp: ImportSummary }>();
  const delStore = useDialogTarget<ChecklistRow>();
  const noAds = useDialogTarget<{ row: ChecklistRow; conflicts: Conflicts | null }>();
  const applyRow = useApplyRow(periodId);

  const markNoAds = useMutation({
    mutationFn: ({ row, replaces }: { row: ChecklistRow; replaces: number[] }) => periodsApi.markNoAds(periodId, row.accountId, replaces),
    onSuccess: (r, { row }) => {
      applyRow(r.row);
      toast.success(`Marked ${row.accountName}: No ads this period`);
      noAds.hide();
    },
    onError: (e, { row }) => {
      const c = replaceConflicts(e);
      if (c) {
        noAds.show({ row, conflicts: c });
        return;
      }
      if (isStale(e)) {
        void checklist.refetch();
        toast.error(`Someone else changed ${row.accountName} meanwhile. The list is updated; try again.`);
      } else toast.error(errorMessage(e));
      noAds.hide();
    },
  });

  const { show: showDelImport } = delImport;
  const { show: showDelStore } = delStore;
  const { show: showNoAds } = noAds;
  const { mutate: mutateNoAds } = markNoAds;
  const handlers = useMemo<RowHandlers>(
    () => ({
      upload: (row) => {
        uploadTarget.current = row.accountId;
        fileInput.current?.click();
      },
      drop: (row, files) => {
        setDragId(null);
        startReview(row.accountId, files);
      },
      dragOver: setDragId,
      markNoAds: (row) => {
        const replaces = noAdsMarkerReplaces(toExisting(row));
        if (replaces.length === 0) mutateNoAds({ row, replaces });
        else showNoAds({ row, conflicts: null });
      },
      deleteStore: (row) => showDelStore(row),
      deleteImport: (row, imp) => showDelImport({ row, imp }),
    }),
    [startReview, mutateNoAds, showNoAds, showDelStore, showDelImport],
  );

  // ---------------------------------------------------------------- ?account= deep link
  const scrolledTo = useRef<number | null>(null);
  useEffect(() => {
    if (!linkedId || !rows || scrolledTo.current === linkedId) return;
    const el = document.getElementById(`store-${linkedId}`);
    if (!el) return;
    scrolledTo.current = linkedId;
    el.scrollIntoView({ block: 'center' });
    el.querySelector<HTMLButtonElement>('button[data-upload]')?.focus({ preventScroll: true });
  }, [linkedId, rows]);

  const reviewRow = review ? rows?.find((r) => r.accountId === review.accountId) : undefined;

  if (checklist.error instanceof ApiError && checklist.error.status === 404) {
    return (
      <>
        <BackLink />
        <PageHeader title="Period not found" description="It may have been deleted. Pick another period from Imports." />
      </>
    );
  }

  const period = data?.period;
  const allDone = !!data && data.storesTotal > 0 && data.storesDone === data.storesTotal;
  const filtered = filter !== 'all' || !!q.trim();

  return (
    <>
      <BackLink />
      <PageHeader
        title={period ? formatPeriod(period.startDate, period.endDate) : 'Period'}
        description={
          data ? (
            <span className={cn('inline-flex items-center gap-1.5 tabular-nums', allDone && 'text-success')}>
              {allDone ? <CircleCheck className="size-4" aria-hidden /> : null}
              {formatInt(data.storesDone)} of {formatInt(data.storesTotal)} stores done. Drop a store's APR and BR files on its row,
              or use Upload.
            </span>
          ) : checklist.isPending ? (
            <span className="inline-block h-4 w-72 animate-pulse rounded-md bg-accent align-middle motion-reduce:animate-none" aria-hidden />
          ) : null
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2" role="search">
        <div role="group" aria-label="Show stores" className="inline-flex rounded-md border bg-chrome p-0.5">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setParam('filter', f)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow] duration-150 ease-(--ease-out) hover:text-foreground',
                filter === f && 'bg-card text-foreground shadow-xs',
              )}
            >
              {FILTER_LABEL[f]}
              <span className="text-muted-foreground tabular-nums">{rows ? formatInt(counts[f]) : ''}</span>
            </button>
          ))}
        </div>
        <div className="relative w-full max-w-xs min-w-48 flex-1 sm:flex-none">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            name="q"
            aria-label="Search stores"
            placeholder="Search stores…"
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
      </div>

      <DataTable label="Stores for this period">
        <TableHeader>
          <TableRow>
            <TableHead className="left-0 z-20 w-[28%] min-w-48 pl-3 shadow-[inset_-1px_-1px_0_var(--border)]!">Store</TableHead>
            <TableHead className="w-[36%] min-w-60">APR</TableHead>
            <TableHead className="w-[26%] min-w-48">BR</TableHead>
            <TableHead className="right-0 z-20 pr-3 shadow-[inset_1px_-1px_0_var(--border)]!">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={checklist.isPending}>
          {checklist.isPending ? (
            <SkeletonRows cols={COLS} rows={8} />
          ) : !rows ? (
            <LoadError cols={COLS} what="this period's stores" onRetry={() => void checklist.refetch()} />
          ) : rows.length === 0 ? (
            <MessageRow cols={COLS}>
              <span>No stores yet. Stores and their campaign listings come from the sheet: sync it on Sheet sync, then upload their files here.</span>
              <Button size="sm" variant="outline" asChild>
                <Link to="/accounts">Go to Accounts</Link>
              </Button>
            </MessageRow>
          ) : visible.length === 0 ? (
            <MessageRow cols={COLS}>
              <span>No stores match{q.trim() ? ` "${q.trim()}"` : ''} in {FILTER_LABEL[filter]}.</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setParams(
                    (prev) => {
                      const next = new URLSearchParams(prev);
                      next.delete('q');
                      next.delete('filter');
                      return next;
                    },
                    { replace: true },
                  )
                }
              >
                Show all stores
              </Button>
            </MessageRow>
          ) : (
            visible.map((row) => (
              <StoreRow
                key={row.accountId}
                row={row}
                dragOver={dragId === row.accountId}
                highlighted={linkedId === row.accountId}
                handlers={handlers}
              />
            ))
          )}
        </TableBody>
      </DataTable>
      {rows && rows.length > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground tabular-nums">
          {filtered ? `${formatInt(visible.length)} of ${plural(rows.length, 'store')}` : plural(rows.length, 'store')}
        </p>
      ) : null}

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        tabIndex={-1}
        aria-hidden
        data-testid="period-file-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (uploadTarget.current !== null) startReview(uploadTarget.current, files);
        }}
      />

      {review && period && reviewRow ? (
        <ReviewDialog
          key={review.key}
          period={period}
          row={reviewRow}
          files={review.files}
          open={review.open}
          onClose={() => setReview((r) => (r ? { ...r, open: false } : r))}
          onReload={() => checklist.refetch()}
        />
      ) : null}

      <DeleteImportDialog
        periodId={periodId}
        target={delImport.target}
        open={delImport.open}
        onClose={delImport.hide}
        onStale={() => void checklist.refetch()}
      />
      <DeleteStoreDialog
        periodId={periodId}
        row={delStore.target}
        open={delStore.open}
        onClose={delStore.hide}
        onStale={() => void checklist.refetch()}
      />
      <NoAdsDialog
        period={period}
        target={noAds.target}
        open={noAds.open}
        pending={markNoAds.isPending}
        onClose={noAds.hide}
        onConfirm={(row, replaces) => markNoAds.mutate({ row, replaces })}
      />
    </>
  );
}

function BackLink() {
  return (
    <Link
      to="/periods"
      className="mb-2 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-3.5" aria-hidden />
      Imports
    </Link>
  );
}

// ---------------------------------------------------------------- row

const STATUS = {
  done: { Icon: CircleCheck, tone: 'text-success', label: 'Done' },
  warning: { Icon: TriangleAlert, tone: 'text-warning', label: 'Done, with warnings' },
  partial: { Icon: CircleDashed, tone: 'text-muted-foreground', label: 'Partly uploaded' },
  missing: { Icon: Circle, tone: 'text-muted-foreground/60', label: 'Nothing uploaded' },
} as const;

/** The Store column stays visible when the table scrolls sideways; it repeats the row's state tints. */
const pinned = cn(
  'sticky left-0 z-[1] max-w-0 bg-card py-2 pl-3 shadow-[inset_-1px_0_0_var(--border)]',
  'group-hover:bg-[color-mix(in_oklch,var(--card),var(--muted)_50%)] group-data-highlight:bg-info-soft group-data-drop:bg-info-soft',
);

const pinnedRight = cn(
  'sticky right-0 z-[1] bg-card py-1.5 pr-3 pl-2 shadow-[inset_1px_0_0_var(--border)]',
  'group-hover:bg-[color-mix(in_oklch,var(--card),var(--muted)_50%)] group-data-highlight:bg-info-soft group-data-drop:bg-info-soft',
);

const StoreRow = memo(function StoreRow({
  row,
  dragOver,
  highlighted,
  handlers,
}: {
  row: ChecklistRow;
  dragOver: boolean;
  highlighted: boolean;
  handlers: RowHandlers;
}) {
  const s = STATUS[row.status];
  const anyImports = row.apr.length > 0 || !!row.br || !!row.noAds;
  const noListings = row.listedAsins.length === 0;
  const noListingsId = `store-${row.accountId}-no-listings`;
  // A store no longer in the sheet keeps the imports it has, but takes no new files.
  const locked = noListings || row.inactive;

  return (
    <TableRow
      id={`store-${row.accountId}`}
      data-drop={dragOver || undefined}
      data-highlight={highlighted || undefined}
      className={cn(
        'group align-top [content-visibility:auto] [contain-intrinsic-size:auto_2.75rem]',
        'data-highlight:bg-info-soft data-highlight:hover:bg-info-soft',
        // Drop target: a 2px primary frame drawn with inset shadows (the pinned cells are opaque, so a row outline would hide).
        'data-drop:bg-info-soft data-drop:hover:bg-info-soft',
        'data-drop:[&>td]:shadow-[inset_0_2px_0_var(--primary),inset_0_-2px_0_var(--primary)]',
        'data-drop:[&>td:first-child]:shadow-[inset_2px_0_0_var(--primary),inset_0_2px_0_var(--primary),inset_0_-2px_0_var(--primary)]',
        'data-drop:[&>td:last-child]:shadow-[inset_-2px_0_0_var(--primary),inset_0_2px_0_var(--primary),inset_0_-2px_0_var(--primary)]',
      )}
      onDragEnter={(e) => {
        if (!hasFiles(e) || locked) return;
        e.preventDefault();
        handlers.dragOver(row.accountId);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = locked ? 'none' : 'copy';
        if (locked) return;
        if (!dragOver) handlers.dragOver(row.accountId);
      }}
      onDragLeave={(e) => {
        if (dragOver && !e.currentTarget.contains(e.relatedTarget as Node | null)) handlers.dragOver(null);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (locked) return;
        handlers.drop(row, Array.from(e.dataTransfer.files));
      }}
    >
      <TableCell className={pinned}>
        <div className="flex min-w-0 items-center gap-2">
          <s.Icon className={cn('size-4 shrink-0', s.tone)} aria-hidden />
          <span className="sr-only">{s.label}: </span>
          <span className="truncate font-medium" title={row.accountName}>
            {row.accountName}
          </span>
          {row.inactive ? <InactiveMark /> : null}
        </div>
        {row.inactive ? (
          <p id={noListingsId} className="mt-0.5 pl-6 text-xs text-muted-foreground">
            No longer in the sheet: its files stay, new uploads are off
          </p>
        ) : noListings ? (
          <p id={noListingsId} className="mt-0.5 pl-6 text-xs text-muted-foreground">
            No campaign listings, so nothing can be imported
          </p>
        ) : null}
      </TableCell>
      <TableCell className="py-1.5 whitespace-normal">
        {dragOver ? (
          <DropHint name={row.accountName} />
        ) : row.noAds ? (
          <ImportLine row={row} imp={row.noAds} handlers={handlers} />
        ) : row.apr.length ? (
          <ul className="grid gap-0.5">
            {row.apr.map((imp) => (
              <li key={imp.id}>
                <ImportLine row={row} imp={imp} handlers={handlers} />
              </li>
            ))}
          </ul>
        ) : (
          <Missing />
        )}
      </TableCell>
      <TableCell className="py-1.5 whitespace-normal">
        {dragOver ? null : row.br ? <ImportLine row={row} imp={row.br} handlers={handlers} /> : <Missing />}
      </TableCell>
      <TableCell className={pinnedRight}>
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            data-upload
            aria-label={`Upload files for ${row.accountName}`}
            disabled={locked}
            aria-describedby={locked ? noListingsId : undefined}
            onClick={() => handlers.upload(row)}
          >
            <Upload />
            Upload
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" className="size-7" aria-label={`More actions for ${row.accountName}`}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!!row.noAds || row.inactive} onSelect={() => handlers.markNoAds(row)}>
                <Ban />
                Mark no ads this period
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!anyImports} onSelect={() => handlers.deleteStore(row)}>
                <Trash2 />
                Delete this store's files
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
});

function Missing() {
  return (
    <span className="inline-flex h-7 items-center text-muted-foreground">
      -<span className="sr-only">Not uploaded</span>
    </span>
  );
}

function DropHint({ name }: { name: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 text-sm font-medium text-primary">
      <Upload className="size-4" aria-hidden />
      <span className="truncate">Drop to review files for {name}</span>
    </span>
  );
}

function ImportLine({ row, imp, handlers }: { row: ChecklistRow; imp: ImportSummary; handlers: RowHandlers }) {
  const warn = imp.warnings.length > 0;
  const isNoAds = imp.type === 'no_ads';
  const Icon = isNoAds ? Ban : warn ? TriangleAlert : CircleCheck;
  const label = importLabel(imp);
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="-ml-1 inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 hover:bg-accent"
            aria-label={`${label}${warn ? `, ${plural(imp.warnings.length, 'warning')}` : ''}: details`}
          >
            <Icon className={cn('size-4 shrink-0', isNoAds ? 'text-muted-foreground' : warn ? 'text-warning' : 'text-success')} aria-hidden />
            <span className="truncate font-medium tabular-nums">{label}</span>
            {warn ? <span className="shrink-0 text-xs font-medium text-warning tabular-nums">{imp.warnings.length}</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)] p-0 text-sm">
          <ImportDetails imp={imp} />
        </PopoverContent>
      </Popover>
      <UploadMeta by={imp.uploadedBy} at={imp.uploadedAt} className="min-w-0 truncate text-xs text-muted-foreground" />
      <Button
        size="icon-xs"
        variant="ghost"
        className="ml-auto shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100 hover:bg-destructive-soft hover:text-destructive focus-visible:opacity-100"
        aria-label={`Delete ${label} for ${row.accountName}`}
        title={isNoAds ? 'Remove "No ads" mark' : 'Delete file'}
        onClick={() => handlers.deleteImport(row, imp)}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function ImportDetails({ imp }: { imp: ImportSummary }) {
  const isNoAds = imp.type === 'no_ads';
  return (
    <div className="grid gap-2 p-3">
      <div>
        <p className="font-medium">{importLabel(imp)}</p>
        {imp.filename ? (
          <p className="text-xs break-all text-muted-foreground" title={imp.filename}>
            {imp.filename}
          </p>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs tabular-nums">
        <dt className="text-muted-foreground">Uploaded</dt>
        <dd>
          <UploadMeta by={imp.uploadedBy} at={imp.uploadedAt} />
        </dd>
        {!isNoAds ? (
          <>
            <dt className="text-muted-foreground">Covers</dt>
            <dd>{imp.coveredStart && imp.coveredEnd ? shortRange(imp.coveredStart, imp.coveredEnd, true) : '-'}</dd>
            <dt className="text-muted-foreground">Rows used</dt>
            <dd>
              {formatInt(imp.usedRowCount)} of {formatInt(imp.rowCount)}
            </dd>
          </>
        ) : null}
      </dl>
      {isNoAds ? <p className="text-xs text-muted-foreground">This store's ad metrics count as 0 for the period.</p> : null}
      {imp.warnings.length ? (
        <ul className="grid max-h-40 gap-1 overflow-y-auto text-xs text-warning">
          {imp.warnings.map((w, i) => (
            <li key={i} className="break-words">
              {w}
            </li>
          ))}
        </ul>
      ) : null}
      {imp.excludedAsins.length ? (
        <details className="text-xs">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground">
            {plural(imp.excludedAsins.length, 'unlisted ASIN')} left out
          </summary>
          <p className="mt-1 max-h-24 overflow-y-auto font-mono text-[11px] leading-5 break-words">{imp.excludedAsins.join(', ')}</p>
        </details>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- confirm dialogs

const AFTER_DELETE = 'Draft reports recalculate without them; finalized reports keep their frozen numbers. The delete is logged.';

function DeleteImportDialog({
  periodId,
  target,
  open,
  onClose,
  onStale,
}: {
  periodId: number;
  target: { row: ChecklistRow; imp: ImportSummary } | null;
  open: boolean;
  onClose: () => void;
  onStale: () => void;
}) {
  const applyRow = useApplyRow(periodId);
  const del = useMutation({
    mutationFn: (t: { row: ChecklistRow; imp: ImportSummary }) => periodsApi.deleteImport(t.imp.id),
    onSuccess: (r, t) => {
      applyRow(r.row, t.row.accountId);
      toast.success(t.imp.type === 'no_ads' ? `Removed the "No ads" mark from ${t.row.accountName}` : `Deleted ${importLabel(t.imp)} for ${t.row.accountName}`);
      onClose();
    },
    onError: (e) => {
      onStale();
      toast.error(e instanceof ApiError && e.status === 404 ? 'That file was already deleted. The list is updated.' : errorMessage(e));
      onClose();
    },
  });
  const imp = target?.imp;
  const isNoAds = imp?.type === 'no_ads';
  const label = imp ? importLabel(imp) : '';
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">
            {isNoAds ? `Remove "No ads" from ${target?.row.accountName}?` : `Delete ${label} for ${target?.row.accountName}?`}
          </AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {isNoAds
              ? 'The store goes back to missing its APR for this period. Draft reports recalculate; finalized reports keep their frozen numbers. The change is logged.'
              : imp
                ? `This file's totals (${formatInt(imp.usedRowCount)} rows${imp.filename ? `, from ${imp.filename}` : ''}) leave the period. ${AFTER_DELETE}`
                : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={del.isPending}
            onClick={(e) => {
              e.preventDefault();
              if (target) del.mutate(target);
            }}
          >
            {del.isPending ? 'Deleting…' : isNoAds ? 'Remove mark' : 'Delete file'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteStoreDialog({
  periodId,
  row,
  open,
  onClose,
  onStale,
}: {
  periodId: number;
  row: ChecklistRow | null;
  open: boolean;
  onClose: () => void;
  onStale: () => void;
}) {
  const applyRow = useApplyRow(periodId);
  const del = useMutation({
    mutationFn: (r: ChecklistRow) => periodsApi.deleteStore(periodId, r.accountId),
    onSuccess: (res, r) => {
      applyRow(res.row, r.accountId);
      toast.success(`Deleted ${plural(res.deletedImportIds.length, 'import')} for ${r.accountName}`);
      onClose();
    },
    onError: (e, r) => {
      onStale();
      toast.error(
        isStale(e)
          ? `Someone changed ${r.accountName}'s files meanwhile, so nothing was deleted. The list is updated; check it and try again.`
          : errorMessage(e),
      );
      onClose();
    },
  });
  const items = row ? rowImports(row) : [];
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Delete {row?.accountName}'s files for this period?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm text-muted-foreground">
              <p>{items.length === 1 ? 'This import and its totals are' : `These ${items.length} imports and their totals are`} removed:</p>
              <ul className="grid gap-0.5 text-foreground">
                {items.map((i) => (
                  <li key={i.id} className="flex flex-wrap gap-x-2">
                    <span className="font-medium tabular-nums">{importLabel(i)}</span>
                    <UploadMeta by={i.uploadedBy} at={i.uploadedAt} className="text-muted-foreground" />
                  </li>
                ))}
              </ul>
              <p>{AFTER_DELETE}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={del.isPending}
            onClick={(e) => {
              e.preventDefault();
              if (row) del.mutate(row);
            }}
          >
            {del.isPending ? 'Deleting…' : `Delete ${plural(items.length, 'file')}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function NoAdsDialog({
  period,
  target,
  open,
  pending,
  onClose,
  onConfirm,
}: {
  period: Period | undefined;
  target: { row: ChecklistRow; conflicts: Conflicts | null } | null;
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onConfirm: (row: ChecklistRow, replaces: number[]) => void;
}) {
  const row = target?.row;
  const replaced: ImportSummary[] = target?.conflicts ?? (row ? rowImports(row).filter((i) => i.type === 'apr' || i.type === 'no_ads') : []);
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Mark {row?.accountName}: no ads this period?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm text-muted-foreground">
              <p>
                Its ad metrics count as 0 for {period ? formatPeriod(period.startDate, period.endDate) : 'this period'}. This replaces{' '}
                {plural(replaced.length, 'saved file')}:
              </p>
              <ul className="grid gap-0.5 text-foreground">
                {replaced.map((i) => (
                  <li key={i.id} className="flex flex-wrap gap-x-2">
                    <span className="font-medium tabular-nums">{importLabel(i)}</span>
                    <UploadMeta by={i.uploadedBy} at={i.uploadedAt} className="text-muted-foreground" />
                  </li>
                ))}
              </ul>
              <p>{AFTER_DELETE}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              if (row) onConfirm(row, replaced.map((i) => i.id));
            }}
          >
            {pending ? 'Saving…' : 'Replace and mark no ads'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
