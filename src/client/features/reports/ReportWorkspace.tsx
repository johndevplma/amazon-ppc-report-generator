/**
 * The report workspace: header (scope, type, periods, status, actions), banners, and the four steps
 * (Coverage, Summary, Insights, PDF) kept in the URL as `?step=`.
 *
 * Numbers: drafts run `computeReport(inputs)` on live inputs in the browser. Finals render the model the Worker
 * computed and stored at finalize (`data.model`); finals from before models were stored compute from frozen inputs.
 * Mark as final sends `inputsDigest(inputs)` so the server can refuse (409 inputs_changed) when the numbers changed
 * since this page loaded.
 * Text: local state, autosaved (useAutosave). The server enforces the final lock; this screen mirrors it.
 */
import { formatTimestamp } from '@shared/format';
import { computeReport, inputsDigest, normalizeContent, type ReportContent } from '@shared/reports';
import type { ReportResponse } from '@shared/reports-api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CircleCheck,
  CloudAlert,
  Copy,
  Download,
  Ellipsis,
  Loader2,
  Lock,
  Radio,
  Snowflake,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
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
import { plural } from '@/features/catalog/shared';
import { userName } from '@/features/periods/parts';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { isConflict, reportKeys, reportsApi } from './api';
import { CoverageStep } from './CoverageStep';
import { DeleteReportDialog } from './DeleteReportDialog';
import { InsightsStep } from './InsightsStep';
import { coverageRows } from './logic';
import { Notice, StatusBadge, TypeBadge, linkClass } from './parts';
import { PdfStep, usePdfGenerator } from './PdfStep';
import { SummaryStep } from './SummaryStep';
import { useAutosave, type SaveStatus } from './useAutosave';

const STEPS = [
  { id: 'coverage', label: 'Coverage' },
  { id: 'summary', label: 'Summary' },
  { id: 'insights', label: 'Insights' },
  { id: 'pdf', label: 'PDF' },
] as const;
type StepId = (typeof STEPS)[number]['id'];

export function ReportWorkspace({ data, refetch }: { data: ReportResponse; refetch: () => Promise<{ data?: ReportResponse }> }) {
  const { report, inputs } = data;
  const id = report.id;
  const final = report.status === 'final';
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const frozenModel = data.model;
  const model = useMemo(() => frozenModel ?? computeReport(inputs), [frozenModel, inputs]);

  // ---- content + autosave
  const [content, setContent] = useState<ReportContent>(() => normalizeContent(report.type, data.content, inputs.compare));
  const [editorKey, setEditorKey] = useState(0);
  const initial = useRef(content);
  const reloadRef = useRef<(quiet: boolean) => Promise<void>>(() => Promise.resolve());
  const onLocked = useCallback(() => {
    toast.error('This report was marked as final elsewhere. It is read-only now; edits made since then were not saved.');
    void reloadRef.current(true);
  }, []);
  const autosave = useAutosave(id, report.updatedAt, onLocked);
  const { schedule } = autosave;
  useEffect(() => {
    if (content === initial.current || final) return;
    schedule(content);
  }, [content, final, schedule]);
  const update = useCallback((fn: (c: ReportContent) => ReportContent) => setContent((c) => fn(c)), []);

  const reloadFromServer = useCallback(async (quiet = false) => {
    const r = await refetch();
    if (!r.data) {
      toast.error('Could not reload the report. Check your connection and try again.');
      return;
    }
    const next = normalizeContent(r.data.report.type, r.data.content, r.data.inputs.compare);
    initial.current = next;
    setContent(next);
    setEditorKey((k) => k + 1);
    autosave.reset(r.data.report.updatedAt);
    if (!quiet) toast.success('Loaded the latest saved version');
  }, [refetch, autosave]);
  useEffect(() => {
    reloadRef.current = reloadFromServer;
  }, [reloadFromServer]);

  // ---- leaving with unsaved edits
  useEffect(() => {
    if (!autosave.dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [autosave.dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => autosave.dirty && currentLocation.pathname !== nextLocation.pathname);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const { flush } = autosave;
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let cancelled = false;
    void flush().then((ok) => {
      if (cancelled) return;
      if (ok) blocker.proceed();
      else setLeaveOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [blocker, flush]);

  // ---- steps
  const stepParam = params.get('step');
  const step: StepId = STEPS.some((s) => s.id === stepParam) ? (stepParam as StepId) : final ? 'summary' : 'coverage';
  const hrefFor = (s: StepId) => {
    const p = new URLSearchParams(params);
    p.set('step', s);
    return `?${p.toString()}`;
  };
  const goTo = (s: StepId) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('step', s);
        return p;
      },
      { replace: false },
    );

  const pdf = usePdfGenerator(model, content, () => goTo('insights'), final ? report.finalizedAt : null);

  // ---- finalize / duplicate / delete
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const finalize = useMutation({
    mutationFn: async () => {
      const ok = await autosave.flush();
      if (!ok) throw new Error('Your latest text is not saved yet. Fix the save problem shown at the top, then try again');
      // The digest of the numbers on screen: the server refuses when the live inputs differ.
      return reportsApi.finalize(id, { inputsDigest: await inputsDigest(inputs) });
    },
    onSuccess: async () => {
      setFinalizeOpen(false);
      await refetch();
      void qc.invalidateQueries({ queryKey: reportKeys.all });
      toast.success('Marked as final. Numbers and text are frozen.');
    },
    onError: (e) => {
      setFinalizeOpen(false);
      if (isConflict(e, 'locked')) {
        toast.info('This report was already final.');
        void refetch();
      } else if (isConflict(e, 'inputs_changed')) {
        // New imports or master data since this page loaded: show the new numbers and let the user confirm again.
        void refetch().then(() => {
          goTo('summary');
          toast.warning('The numbers changed since you opened this report. Review the updated Summary, then mark it as final again.', {
            duration: 10_000,
          });
        });
      } else if (isConflict(e, 'period_deleted') || isConflict(e, 'compare_period_deleted')) {
        toast.error(errorMessage(e));
        void refetch();
      } else toast.error(errorMessage(e));
    },
  });
  const duplicate = useMutation({
    mutationFn: () => reportsApi.duplicate(id),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: reportKeys.all });
      toast.success('Created a new draft with the same text');
      void navigate(`/reports/${r.id}?step=coverage`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const missingStores = coverageRows(inputs, 'current').filter((r) => !r.complete).length +
    (inputs.compare ? coverageRows(inputs, 'previous').filter((r) => !r.complete).length : 0);
  const warningCount = model.warnings.filter((w) => w.severity === 'warning').length;
  const counts: Partial<Record<StepId, { n: number; label: string }>> = {
    coverage: missingStores > 0 ? { n: missingStores, label: plural(missingStores, 'incomplete store') } : undefined,
    summary: warningCount > 0 ? { n: warningCount, label: plural(warningCount, 'warning') } : undefined,
    insights: !final && pdf.empty.length > 0 ? { n: pdf.empty.length, label: plural(pdf.empty.length, 'empty section') } : undefined,
  };
  const finalizeBlocked = report.periodDeleted
    ? 'The report period was deleted: this report cannot be finalized'
    : report.compareDeleted
      ? 'The comparison period was deleted: this report cannot be finalized'
      : null;

  const periodLine = (
    <span className="tabular-nums">
      {model.periodLabel}
      <span className="text-muted-foreground"> vs </span>
      {model.compareLabel ?? <span className="text-muted-foreground">no comparison</span>}
    </span>
  );

  return (
    <div className="grid gap-5">
      {/* Header */}
      <header className="grid gap-3">
        <nav aria-label="Breadcrumb" className="text-xs text-muted-foreground">
          <Link to="/reports" className={linkClass}>
            Reports
          </Link>
        </nav>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight" title={report.scope.name}>
                {report.scope.name}
              </h1>
              <TypeBadge type={report.type} />
              <StatusBadge status={report.status} />
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              {periodLine}
              <DataSource final={final} at={final ? report.finalizedAt : inputs.generatedAt} />
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!final ? <SaveIndicator status={autosave.status} onRetry={autosave.retry} /> : null}
            <Button variant={final ? 'default' : 'outline'} onClick={pdf.request} disabled={!pdf.supported || pdf.generating}>
              {pdf.generating ? <Loader2 className="animate-spin" /> : <Download />}
              {pdf.generating ? 'Generating…' : final ? 'Download PDF' : 'Generate PDF'}
            </Button>
            {final ? (
              <Button variant="outline" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>
                <Copy />
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate as new draft'}
              </Button>
            ) : (
              <Button
                onClick={() => setFinalizeOpen(true)}
                disabled={finalizeBlocked !== null || autosave.status === 'stale' || autosave.status === 'locked'}
                title={finalizeBlocked ?? undefined}
              >
                <Lock />
                Mark as final
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="More actions">
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {final ? (
                  <DropdownMenuItem onSelect={() => duplicate.mutate()}>
                    <Copy />
                    Duplicate as new draft
                  </DropdownMenuItem>
                ) : null}
                {final ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                  <Trash2 />
                  Delete report
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Banners */}
      {final ? (
        <Notice icon={Lock} tone="success" title={`Finalized on ${formatTimestamp(report.finalizedAt)} by ${userName(report.finalizedBy)}`}>
          Numbers, master values and text are frozen. Later imports and edits do not change this report. You can download the
          PDF again at any time, or duplicate it to start a new draft with the same text.
        </Notice>
      ) : null}
      {report.periodDeleted ? (
        <Notice icon={AlertCircle} tone="destructive" role="alert" title="The report period was deleted">
          {final
            ? 'The numbers shown are the frozen ones.'
            : 'Its imports are gone, so the current numbers are empty and every store shows as missing. This draft cannot be marked as final. Create a new report for an existing period instead.'}
        </Notice>
      ) : null}
      {report.compareDeleted && !final ? (
        <Notice icon={AlertCircle} tone="warning" title="The comparison period was deleted">
          Previous values and changes are empty, so this draft cannot be marked as final. Create a new report to compare
          against another period.
        </Notice>
      ) : null}
      {autosave.status === 'stale' ? (
        <Notice
          icon={CloudAlert}
          tone="warning"
          role="alert"
          title="This report was changed in another tab or by someone else"
          actions={
            <>
              <Button size="sm" onClick={() => void reloadFromServer(false)}>
                Reload their version
              </Button>
              <Button size="sm" variant="outline" onClick={() => void autosave.overwrite()}>
                Keep mine
              </Button>
            </>
          }
        >
          Your latest edits here are not saved. Reload to see the saved text (your unsaved edits here are discarded), or keep
          yours and overwrite theirs.
        </Notice>
      ) : null}
      {autosave.status === 'too_large' ? (
        <Notice icon={CloudAlert} tone="destructive" role="alert" title="The text is too long to save">
          Shorten some sections; changes save again automatically.
        </Notice>
      ) : null}

      {/* Steps */}
      <nav aria-label="Report steps" className="-mb-px overflow-x-auto border-b">
        <ul className="flex min-w-max gap-1">
          {STEPS.map((s) => {
            const current = s.id === step;
            const c = counts[s.id];
            return (
              <li key={s.id}>
                <Link
                  to={hrefFor(s.id)}
                  aria-current={current ? 'step' : undefined}
                  aria-label={c ? `${s.label}, ${c.label}` : undefined}
                  className={cn(
                    'relative inline-flex h-9 items-center gap-1.5 rounded-t-md px-3 text-sm font-medium transition-colors duration-150 ease-(--ease-out)',
                    current
                      ? 'text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {s.label}
                  {c ? (
                    <span className="rounded-full bg-warning-soft px-1.5 text-xs text-warning tabular-nums" aria-hidden>
                      {c.n}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="pb-10">
        {step === 'coverage' ? <CoverageStep inputs={inputs} model={model} frozen={final} sheetSyncAt={report.sheetSyncAt} /> : null}
        {step === 'summary' ? <SummaryStep model={model} /> : null}
        {step === 'insights' ? (
          <InsightsStep
            key={editorKey}
            content={content}
            update={update}
            model={model}
            disabled={final || autosave.status === 'locked'}
          />
        ) : null}
        {step === 'pdf' ? (
          <PdfStep model={model} pdf={pdf} final={final} insightsHref={hrefFor('insights')} summaryHref={hrefFor('summary')} />
        ) : null}
      </div>

      {pdf.dialog}

      <AlertDialog open={finalizeOpen} onOpenChange={(o) => !finalize.isPending && setFinalizeOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark this report as final?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-2">
                <p>
                  This freezes the numbers, the master values from the sheet (inventory, campaigns, pricing, Buy Box) and the text
                  exactly as they are now, forever. Later imports or syncs will not change it, and it cannot be edited again.
                </p>
                <p>You can still download the PDF at any time, or duplicate it into a new draft.</p>
                {warningCount > 0 || pdf.empty.length > 0 ? (
                  <p className="text-foreground">
                    Still open: {[warningCount > 0 ? plural(warningCount, 'data warning') : null, pdf.empty.length > 0 ? plural(pdf.empty.length, 'empty section') : null]
                      .filter(Boolean)
                      .join(' and ')}
                    .
                  </p>
                ) : null}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={finalize.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={finalize.isPending}
              onClick={(e) => {
                e.preventDefault();
                finalize.mutate();
              }}
            >
              {finalize.isPending ? 'Finalizing…' : 'Mark as final'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DeleteReportDialog
        report={report}
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => {
          autosave.reset(report.updatedAt);
          void navigate('/reports', { replace: true });
        }}
      />

      <AlertDialog
        open={leaveOpen}
        onOpenChange={(o) => {
          if (!o) {
            setLeaveOpen(false);
            if (blocker.state === 'blocked') blocker.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your latest edits to this report could not be saved. If you leave now they are lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay on this report</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setLeaveOpen(false);
                if (blocker.state === 'blocked') blocker.proceed();
              }}
            >
              Leave anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function DataSource({ final, at }: { final: boolean; at: string | null }) {
  return final ? (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title="Numbers no longer follow imports or master data">
      <Snowflake className="size-3.5" aria-hidden />
      Frozen on {formatTimestamp(at)}
    </span>
  ) : (
    <span
      className="inline-flex items-center gap-1 text-xs text-muted-foreground"
      title="Recalculated from the latest imports and master data every time this page loads"
    >
      <Radio className="size-3.5 text-success" aria-hidden />
      Live data · as of {formatTimestamp(at)}
    </span>
  );
}

function SaveIndicator({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  const base = 'inline-flex h-9 items-center gap-1.5 px-1 text-xs whitespace-nowrap';
  return (
    <span aria-live="polite" className="contents">
      {status === 'saved' ? (
        <span className={cn(base, 'text-muted-foreground')}>
          <CircleCheck className="size-3.5" aria-hidden />
          Saved
        </span>
      ) : status === 'pending' || status === 'saving' ? (
        <span className={cn(base, 'text-muted-foreground')}>
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Saving…
        </span>
      ) : status === 'error' ? (
        <span className={cn(base, 'text-destructive')}>
          <CloudAlert className="size-3.5" aria-hidden />
          Couldn't save ·
          <button type="button" onClick={onRetry} className={cn(linkClass, 'font-medium underline')}>
            Retry
          </button>
        </span>
      ) : status === 'stale' ? (
        <span className={cn(base, 'text-warning')}>
          <CloudAlert className="size-3.5" aria-hidden />
          Not saved: changed elsewhere
        </span>
      ) : status === 'too_large' ? (
        <span className={cn(base, 'text-destructive')}>
          <CloudAlert className="size-3.5" aria-hidden />
          Not saved: too long
        </span>
      ) : null}
    </span>
  );
}
