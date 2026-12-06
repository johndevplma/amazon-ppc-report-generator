import { formatPeriod, formatTimestamp } from '@shared/format';
import { REPORT_ERROR } from '@shared/reports-api';
import { REPORT_TYPES, type ReportType } from '@shared/reports';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FieldError, FormError } from '@/features/catalog/shared';
import { useSyncStatus } from '@/features/sync/api';
import { SheetIssuesList, SheetWarnings, SyncConfirmDialog, SyncFailed } from '@/features/sync/parts';
import { busyLabel, useSheetSync } from '@/features/sync/useSheetSync';
import { errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/relative-time';
import { useDocumentTitle } from '@/lib/document-title';
import { cn } from '@/lib/utils';
import { TYPE_HINT, TYPE_LABEL, isConflict, reportKeys, reportsApi, useAccounts, useBrands, usePeriods } from './api';
import { previousPeriod } from './logic';
import { linkClass } from './parts';

const NONE = 'none';

type Errors = Partial<Record<'scope' | 'period' | 'compare', string>>;

export default function NewReportPage() {
  useDocumentTitle('New report');
  const brands = useBrands();
  const accounts = useAccounts();
  const periods = usePeriods();
  const [type, setType] = useState<ReportType>('v2_brand');
  const [brandId, setBrandId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [periodId, setPeriodId] = useState('');
  /** undefined = follow the default (previous period); 'none' or an id once the user picks. */
  const [compareChoice, setCompareChoice] = useState<string | undefined>(undefined);
  const [errors, setErrors] = useState<Errors>({});
  const qc = useQueryClient();
  const navigate = useNavigate();

  const isStore = type === 'v2_store';
  const periodList = periods.data ?? [];
  const period = periodList.find((p) => String(p.id) === periodId);
  const suggested = previousPeriod(periodList, period);
  const compareValue = compareChoice ?? (suggested ? String(suggested.id) : NONE);

  const status = useSyncStatus();
  const configured = status.data?.googleConfigured ?? false;
  const lastSync = status.data?.lastSync ?? null;

  const create = useMutation({
    mutationFn: () =>
      reportsApi.create({
        type,
        ...(isStore ? { accountId: Number(accountId) } : { brandId: Number(brandId) }),
        periodId: Number(periodId),
        comparePeriodId: compareValue === NONE ? null : Number(compareValue),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: reportKeys.all });
      toast.success(`Created the ${r.scope.name} report`);
      void navigate(`/reports/${r.id}?step=coverage`);
    },
    onError: (e) => {
      if (isConflict(e, REPORT_ERROR.noSync)) void status.refetch();
    },
  });

  // Gate: when Google is configured, sync the sheet before creating so the report reads the latest master data.
  // onApplied also runs (with null) when the sheet had no changes: the last sync stands and creation goes on.
  const sync = useSheetSync({ onApplied: () => create.mutate() });
  const syncPhase = sync.phase;
  const neverSynced = status.isSuccess && !lastSync && !configured;
  const working = sync.busy || create.isPending;
  /** Creation waits for the sync status: without it the gate can't tell whether to sync first. */
  const statusReady = status.isSuccess;

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: Errors = {};
    if (isStore ? !accountId : !brandId) next.scope = isStore ? 'Pick the store this report covers.' : 'Pick the brand this report covers.';
    if (!periodId) next.period = 'Pick the period this report covers.';
    if (periodId && compareValue === periodId) next.compare = 'Compare against a different period, or pick None.';
    setErrors(next);
    const first = (['scope', 'period', 'compare'] as const).find((k) => next[k]);
    if (first) {
      document.getElementById(`new-${first}`)?.focus();
      return;
    }
    if (!statusReady || neverSynced) return;
    create.reset();
    if (configured) void sync.run({ source: 'google' });
    else create.mutate();
  }

  // Inactive stores (no longer in the sheet) are not offered for new store reports.
  const scopeOptions = isStore
    ? (accounts.data?.items ?? []).filter((a) => !a.inactiveAt).map((a) => ({ id: a.id, name: a.name }))
    : (brands.data?.items ?? []).map((b) => ({ id: b.id, name: b.name }));
  const scopeLoading = isStore ? accounts.isPending : brands.isPending;

  return (
    <>
      <PageHeader
        title="New report"
        description="Pick what the report covers. The text starts empty; nothing is copied from earlier reports."
      />
      <form onSubmit={submit} noValidate className="grid max-w-xl gap-6">
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Report type</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {REPORT_TYPES.map((t) => (
              <label
                key={t}
                className={cn(
                  'flex cursor-pointer flex-col gap-1 rounded-md border bg-card px-3 py-2.5 transition-[border-color,background-color,box-shadow] duration-150 ease-(--ease-out) has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                  type === t ? 'border-primary bg-accent' : 'hover:bg-muted',
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="radio"
                    name="type"
                    value={t}
                    checked={type === t}
                    onChange={() => {
                      setType(t);
                      setErrors({});
                      create.reset();
                    }}
                    className="size-3.5 accent-primary"
                  />
                  {TYPE_LABEL[t]}
                </span>
                <span className="text-xs text-muted-foreground">{TYPE_HINT[t]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-1.5">
          <Label htmlFor="new-scope">{isStore ? 'Store' : 'Brand'}</Label>
          <Select
            value={isStore ? accountId : brandId}
            onValueChange={(v) => {
              if (isStore) setAccountId(v);
              else setBrandId(v);
              setErrors((x) => ({ ...x, scope: undefined }));
              create.reset();
            }}
            disabled={scopeLoading}
          >
            <SelectTrigger
              id="new-scope"
              className="w-full"
              aria-invalid={!!errors.scope}
              aria-describedby={errors.scope ? 'new-scope-error' : undefined}
            >
              <SelectValue placeholder={scopeLoading ? 'Loading…' : isStore ? 'Pick a store…' : 'Pick a brand…'} />
            </SelectTrigger>
            <SelectContent>
              {scopeOptions.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">{isStore ? 'No stores yet.' : 'No brands yet.'}</p>
              ) : (
                scopeOptions.map((o) => (
                  <SelectItem key={o.id} value={String(o.id)}>
                    {o.name}
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
          <FieldError id="new-scope-error">{errors.scope}</FieldError>
          {!errors.scope ? (
            <p className="text-xs text-muted-foreground">
              {isStore
                ? 'Every campaign listing of this store, whatever its brand.'
                : 'Every campaign listing of every ASIN of this brand, across all stores.'}
            </p>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label htmlFor="new-period">Period</Label>
            <Select
              value={periodId}
              onValueChange={(v) => {
                setPeriodId(v);
                setErrors((x) => ({ ...x, period: undefined, compare: undefined }));
                if (compareChoice === v) setCompareChoice(undefined);
                create.reset();
              }}
              disabled={periods.isPending}
            >
              <SelectTrigger
                id="new-period"
                className="w-full tabular-nums"
                aria-invalid={!!errors.period}
                aria-describedby={errors.period ? 'new-period-error' : undefined}
              >
                <SelectValue placeholder={periods.isPending ? 'Loading…' : 'Pick a period…'} />
              </SelectTrigger>
              <SelectContent>
                {periodList.length === 0 ? (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">No periods yet.</p>
                ) : (
                  periodList.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)} className="tabular-nums">
                      {formatPeriod(p.startDate, p.endDate)}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            <FieldError id="new-period-error">{errors.period}</FieldError>
            {!periods.isPending && periodList.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Create a period first in{' '}
                <Link to="/periods" className={cn(linkClass, 'text-primary underline')}>
                  Imports
                </Link>
                .
              </p>
            ) : null}
          </div>

          <div className="grid content-start gap-1.5">
            <Label htmlFor="new-compare">Compare against</Label>
            <Select
              value={compareValue}
              onValueChange={(v) => {
                setCompareChoice(v);
                setErrors((x) => ({ ...x, compare: undefined }));
                create.reset();
              }}
              disabled={periods.isPending}
            >
              <SelectTrigger
                id="new-compare"
                className="w-full tabular-nums"
                aria-invalid={!!errors.compare}
                aria-describedby={errors.compare ? 'new-compare-error' : 'new-compare-hint'}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None</SelectItem>
                {periodList
                  .filter((p) => String(p.id) !== periodId)
                  .map((p) => (
                    <SelectItem key={p.id} value={String(p.id)} className="tabular-nums">
                      {formatPeriod(p.startDate, p.endDate)}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <FieldError id="new-compare-error">{errors.compare}</FieldError>
            {!errors.compare ? (
              <p id="new-compare-hint" className="text-xs text-muted-foreground">
                {compareValue === NONE
                  ? 'No previous values or changes; the comparison note starts empty.'
                  : 'Shown as "Prev. report" and the change on every card.'}
              </p>
            ) : null}
          </div>
        </div>

        {masterDataNote()}

        {syncPhase.kind === 'invalid' ? (
          <div className="grid gap-2">
            <SheetIssuesList errors={syncPhase.errors} />
            <SheetWarnings warnings={syncPhase.warnings} />
            <p className="text-sm">
              The report was not created.{' '}
              <Link to="/sync" className={cn(linkClass, 'text-primary underline')}>
                Open Sheet sync
              </Link>{' '}
              after fixing the sheet, or fix it and create again.
            </p>
          </div>
        ) : syncPhase.kind === 'failed' ? (
          <SyncFailed message={syncPhase.message}>
            {lastSync ? (
              <Button type="button" size="sm" variant="outline" onClick={() => {
                sync.reset();
                create.mutate();
              }}>
                Create with the sync of {formatTimestamp(lastSync.at)}
              </Button>
            ) : null}
          </SyncFailed>
        ) : null}

        {isConflict(create.error, REPORT_ERROR.noSync) ? (
          <FormError>
            The sheet was never synced, so there is no master data to report on.{' '}
            <Link to="/sync" className="underline">
              Sync the sheet first
            </Link>
            .
          </FormError>
        ) : (
          <FormError>{create.error ? errorMessage(create.error) : null}</FormError>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={working || neverSynced || !statusReady}>
            {sync.busy ? (busyLabel(syncPhase) ?? 'Syncing…') : create.isPending ? 'Creating…' : 'Create report'}
          </Button>
          {working ? (
            // A sync or create in flight can't be called back: Cancel waits for it.
            <Button type="button" variant="outline" disabled>
              Cancel
            </Button>
          ) : (
            <Button type="button" variant="outline" asChild>
              <Link to="/reports">Cancel</Link>
            </Button>
          )}
        </div>
      </form>

      <SyncConfirmDialog
        open={syncPhase.kind === 'confirm'}
        confirmations={syncPhase.kind === 'confirm' ? syncPhase.preview.confirmations : null}
        restarted={syncPhase.kind === 'confirm' && syncPhase.restarted}
        warnings={syncPhase.kind === 'confirm' ? syncPhase.ctx.warnings : []}
        firstSync={!lastSync}
        confirmLabel="Sync and create report"
        onConfirm={sync.confirm}
        onCancel={sync.reset}
      />
    </>
  );

  /** Which master data the report will use: a fresh sync, the last sync, or none (blocks creation). */
  function masterDataNote() {
    if (status.isPending) {
      return <p className="text-sm text-muted-foreground">Checking the sheet sync…</p>;
    }
    if (status.isError) {
      return (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/25 bg-destructive-soft px-3 py-2.5 text-sm">
          <p>
            <span className="font-medium text-destructive">Could not check the sheet sync.</span>{' '}
            <span className="text-foreground/80">Reports can be created once it loads. {errorMessage(status.error)}</span>
          </p>
          <Button type="button" size="sm" variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>
            {status.isFetching ? 'Retrying…' : 'Try again'}
          </Button>
        </div>
      );
    }
    if (configured) {
      return (
        <p className="text-sm text-muted-foreground">
          Creating the report syncs the sheet first, so it uses the latest master data
          {lastSync ? <> (last sync {formatRelative(lastSync.at)})</> : null}.
        </p>
      );
    }
    if (lastSync) {
      return (
        <p className="text-sm text-muted-foreground">
          Using the sheet sync of{' '}
          <time dateTime={lastSync.at} className="font-medium text-foreground tabular-nums">
            {formatTimestamp(lastSync.at)}
          </time>{' '}
          ({formatRelative(lastSync.at)}). For newer data, upload an export on{' '}
          <Link to="/sync" className={cn(linkClass, 'text-primary underline')}>
            Sheet sync
          </Link>{' '}
          first.
        </p>
      );
    }
    return (
      <div role="alert" className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2.5 text-sm">
        <p className="font-medium">Sync the sheet first</p>
        <p className="mt-0.5 text-foreground/80">
          Reports read stores, ASINs, campaigns and pricing from the sheet sync, and the sheet was never synced.{' '}
          <Link to="/sync" className={cn(linkClass, 'text-primary underline')}>
            Go to Sheet sync
          </Link>
        </p>
      </div>
    );
  }
}
