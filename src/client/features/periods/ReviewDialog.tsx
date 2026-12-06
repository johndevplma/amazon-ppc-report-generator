import type { Period } from '@shared/api-types';
import { formatInt, formatPeriod } from '@shared/format';
import { analyzeFile, type BatchItem, type FileAnalysis } from '@shared/imports';
import { IMPORT_LIMITS, type ChecklistRow, type ReplaceConflictDetails } from '@shared/imports-api';
import { useMutation } from '@tanstack/react-query';
import { CircleCheck, FileX, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormError, plural } from '@/features/catalog/shared';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { isStale, periodsApi, replaceConflicts, useApplyRow } from './api';
import { importLabel, noAdsForItem, planReview, rowImports, saveLabel, shortRange, toExisting, toSaveRequest } from './logic';
import { UploadMeta } from './parts';

type Conflicts = ReplaceConflictDetails['conflicts'];

interface Props {
  period: Period;
  /** The store's live checklist row (updates when the checklist refetches). */
  row: ChecklistRow;
  files: File[];
  open: boolean;
  onClose: () => void;
  /** Refetch the checklist (after a stale save). */
  onReload: () => Promise<unknown>;
}

/** Yield to the browser so the "Reading…" state paints before a heavy synchronous parse. */
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 16));

export function ReviewDialog({ period, row: liveRow, files, open, onClose, onReload }: Props) {
  // After a successful save the row is frozen, so the closing dialog doesn't re-plan against its own new files.
  const [frozenRow, setFrozenRow] = useState<ChecklistRow | null>(null);
  const row = frozenRow ?? liveRow;
  const [analyses, setAnalyses] = useState<FileAnalysis[] | null>(null);
  const [progress, setProgress] = useState(0);
  const [conflicts, setConflicts] = useState<Conflicts | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const applyRow = useApplyRow(period.id);

  // Parse once per drop. The listed ASINs and period are fixed while the dialog is open; replacements are re-planned
  // from the live row below, so a reload after a stale save only re-plans.
  const listedKey = row.listedAsins.join(',');
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const out: FileAnalysis[] = [];
      for (const [i, file] of files.entries()) {
        if (cancelled) return;
        setProgress(i);
        await nextFrame();
        let data: ArrayBuffer;
        try {
          data = await file.arrayBuffer();
        } catch {
          data = new ArrayBuffer(0);
        }
        out.push(
          analyzeFile(
            { data, filename: file.name },
            { periodStart: period.startDate, periodEnd: period.endDate, listedAsins: listedKey ? listedKey.split(',') : [], existing: [] },
          ),
        );
      }
      if (!cancelled) setAnalyses(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [files, period.startDate, period.endDate, listedKey]);

  const existing = useMemo(() => toExisting(row), [row]);
  const plan = useMemo(() => (analyses ? planReview(analyses, existing) : null), [analyses, existing]);
  const byId = useMemo(() => new Map(rowImports(row).map((i) => [i.id, i])), [row]);

  const replaces = conflicts ? conflicts.map((c) => c.id) : (plan?.replaces ?? []);
  const replacing = replaces.length > 0;

  const save = useMutation({
    mutationFn: () => periodsApi.save(period.id, row.accountId, toSaveRequest(plan!, replaces)),
    onSuccess: (r) => {
      setFrozenRow(row);
      applyRow(r.row);
      const n = r.createdImportIds.length;
      const rep = r.replacedImportIds.length;
      toast.success(`Saved ${plural(n, 'file')} for ${row.accountName}${rep ? `, replaced ${rep}` : ''}`);
      onClose();
    },
    onError: async (e) => {
      const c = replaceConflicts(e);
      if (c) {
        setConflicts(c);
        setNotice('Someone else saved files for this store meanwhile, and saving would replace them. Check them below, then confirm.');
        await onReload();
        return;
      }
      if (isStale(e)) {
        setConflicts(null);
        setNotice("Someone else changed this store's files while you were reviewing. The review below is updated; check what will be replaced, then save again.");
        await onReload();
      }
    },
  });

  const parsing = !plan;
  const tooMany = !!plan && plan.toImport.length > IMPORT_LIMITS.maxFilesPerSave;
  const saveError = save.error && !replaceConflicts(save.error) && !isStale(save.error) ? errorMessage(save.error) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="border-b px-6 pt-5 pb-4">
          <DialogTitle className="pr-6 break-words">Review {plural(files.length, 'file')} for {row.accountName}</DialogTitle>
          <DialogDescription>
            Period {formatPeriod(period.startDate, period.endDate)}. Only totals per listed ASIN are saved; the files stay on your
            computer.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4" aria-busy={parsing}>
          {parsing ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Reading {files.length > 1 ? `file ${progress + 1} of ${files.length}: ` : ''}
              <span className="min-w-0 truncate font-medium text-foreground">{files[progress]?.name}</span>…
            </div>
          ) : (
            <div className="grid gap-4">
              {notice ? (
                <div role="alert" className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
                  <RefreshCw className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span className="min-w-0">{notice}</span>
                </div>
              ) : null}
              {plan.warnings.length ? (
                <ul className="grid gap-1 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
                  {plan.warnings.map((w) => (
                    <li key={w} className="flex items-start gap-2">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 break-words">{w}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <ol className="grid divide-y rounded-md border">
                {plan.items.map((item, i) => (
                  <FileReview
                    key={i}
                    item={item}
                    noAds={noAdsForItem(plan, i)}
                    replaced={item.replaces.map((id) => byId.get(id)).filter((x) => !!x)}
                    hasOtherApr={row.apr.some((x) => !replaces.includes(x.id))}
                  />
                ))}
              </ol>
              {conflicts && conflicts.length ? (
                <section className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
                  <h3 className="font-medium text-warning">Saving replaces {plural(conflicts.length, 'file')}</h3>
                  <ul className="mt-1 grid gap-0.5">
                    {conflicts.map((c) => (
                      <li key={c.id} className="flex flex-wrap gap-x-2">
                        <span className="font-medium">{importLabel(c)}</span>
                        <UploadMeta by={c.uploadedBy} at={c.uploadedAt} className="text-muted-foreground" />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )}
        </div>

        <div className="grid gap-3 border-t px-6 py-4">
          {saveError ? <FormError>{saveError}</FormError> : null}
          {tooMany ? (
            <FormError>
              {plan.toImport.length} files can't be saved at once (at most {IMPORT_LIMITS.maxFilesPerSave}). Cancel and upload them in
              smaller groups.
            </FormError>
          ) : null}
          {plan && replacing && plan.toImport.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {replaces.length === 1
                ? '1 saved import is replaced and removed with its totals.'
                : `${replaces.length} saved imports are replaced and removed with their totals.`}{' '}
              Draft reports recalculate; finalized
              reports keep their frozen numbers.
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="button" disabled={!plan || plan.toImport.length === 0 || tooMany || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : plan ? saveLabel(plan, replacing) : 'Reading…'}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const KIND: Record<string, string> = { apr: 'APR', br: 'BR' };

function FileReview({
  item,
  noAds,
  replaced,
  hasOtherApr,
}: {
  item: BatchItem;
  noAds: string[];
  replaced: Array<ReturnType<typeof rowImports>[number]>;
  hasOtherApr: boolean;
}) {
  const a = item.analysis;
  const skipped = item.action === 'skip';
  const status = skipped ? 'blocked' : a.status;
  const Icon = status === 'blocked' ? FileX : status === 'warning' ? TriangleAlert : CircleCheck;
  const tone = status === 'blocked' ? 'text-destructive' : status === 'warning' ? 'text-warning' : 'text-success';
  const statusText = skipped
    ? 'Not saved'
    : status === 'warning'
      ? `${plural(a.warnings.length, 'warning')}${a.wrongStoreSuspected ? ": wrong store's file?" : ''}`
      : 'Ready';

  return (
    <li className="grid gap-2 px-3 py-3 text-sm">
      <div className="flex min-w-0 items-start gap-2">
        <Icon className={cn('mt-0.5 size-4 shrink-0', tone)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{a.kind ? KIND[a.kind] : 'Not an APR or BR export'}</span>
            {a.kind && a.coveredStart && a.coveredEnd ? (
              <span className="tabular-nums">{shortRange(a.coveredStart, a.coveredEnd, true)}</span>
            ) : null}
            <span className={cn('text-xs font-medium', tone)}>{statusText}</span>
          </div>
          <p className="truncate text-xs text-muted-foreground" title={a.filename}>
            {a.filename}
          </p>
        </div>
      </div>

      {skipped ? (
        <p className="ml-6 rounded-md bg-destructive-soft px-2.5 py-1.5 text-destructive break-words">{item.skipReason}</p>
      ) : null}

      {a.kind && a.rowCount > 0 && a.status !== 'blocked' ? (
        <dl className="ml-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs tabular-nums">
          <dt className="text-muted-foreground">Rows used</dt>
          <dd>
            {formatInt(a.usedRowCount)} of {formatInt(a.rowCount)}
          </dd>
          <dt className="text-muted-foreground">ASINs</dt>
          <dd>
            {formatInt(a.totals.length)} listed of {formatInt(a.distinctAsins)} in the file
          </dd>
          {!skipped ? (
            <>
              <dt className="text-muted-foreground">Saving</dt>
              <dd className="break-words">
                {replaced.length ? (
                  <span className="text-warning">
                    Replaces{' '}
                    {replaced.map((r, i) => (
                      <span key={r.id}>
                        {i > 0 ? '; ' : ''}
                        <span className="font-medium">{r.type === 'no_ads' ? 'the "No ads this period" mark' : importLabel(r)}</span> (<UploadMeta by={r.uploadedBy} at={r.uploadedAt} />)
                      </span>
                    ))}
                  </span>
                ) : a.kind === 'apr' && hasOtherApr ? (
                  'Added alongside the saved APR files (their totals add up)'
                ) : (
                  'New file'
                )}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {!skipped && a.warnings.length ? (
        <ul className="ml-6 grid gap-1 text-warning">
          {a.warnings.map((w) => (
            <li key={w} className="line-clamp-4 break-words" title={w.length > 300 ? w : undefined}>
              {w}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="ml-6 grid gap-1 empty:hidden">
        {!skipped && a.excludedAsins.length ? (
          <AsinList summary={`${plural(a.excludedAsins.length, 'unlisted ASIN')} left out`} asins={a.excludedAsins} />
        ) : null}
        {!skipped && a.duplicateAsins.length ? (
          <AsinList
            summary={`${plural(a.duplicateAsins.length, 'child ASIN')} on more than one row; their rows were summed`}
            asins={a.duplicateAsins}
          />
        ) : null}
        {!skipped && noAds.length ? (
          <AsinList
            summary={`${plural(noAds.length, 'listed ASIN')} not in this file: No ads this period${hasOtherApr ? ' (unless another saved APR has them)' : ''}`}
            asins={noAds}
          />
        ) : null}
      </div>
    </li>
  );
}

function AsinList({ summary, asins }: { summary: ReactNode; asins: string[] }) {
  return (
    <details className="group text-xs">
      <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground select-none hover:text-foreground">
        {summary}
      </summary>
      <p className="mt-1 max-h-32 overflow-y-auto font-mono text-[11px] leading-5 break-words text-foreground">{asins.join(', ')}</p>
    </details>
  );
}
