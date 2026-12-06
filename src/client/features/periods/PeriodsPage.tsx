import type { PeriodListItem } from '@shared/imports-api';
import { formatInt, formatPeriod } from '@shared/format';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  DataTable,
  FieldError,
  FormError,
  LoadError,
  MessageRow,
  SkeletonRows,
  fieldErrors,
  plural,
  useDialogTarget,
} from '@/features/catalog/shared';
import { ApiError, errorMessage } from '@/lib/api';
import { useDocumentTitle } from '@/lib/document-title';
import { isStale, periodKeys, periodsApi, usePeriods } from './api';
import { addDays, rangeDays } from './logic';

const COLS = 5;

export default function PeriodsPage() {
  useDocumentTitle('Imports');
  const periods = usePeriods();
  const create = useDialogTarget<'new'>();
  const del = useDialogTarget<PeriodListItem>();
  const items = periods.data;

  return (
    <>
      <PageHeader
        title="Imports"
        description="Each period is a date range. Open one to upload every store's APR and BR for it."
        actions={
          <Button onClick={() => create.show('new')}>
            <Plus />
            New period
          </Button>
        }
      />
      <DataTable label="Periods" className="max-w-4xl">
        <TableHeader>
          <TableRow>
            <TableHead className="w-full pl-3">Period</TableHead>
            <TableHead className="text-right">Days</TableHead>
            <TableHead className="text-right">Stores done</TableHead>
            <TableHead className="text-right">Imports</TableHead>
            <TableHead className="pr-3">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={periods.isPending}>
          {periods.isPending ? (
            <SkeletonRows cols={COLS} rows={6} />
          ) : !items ? (
            <LoadError cols={COLS} what="periods" onRetry={() => void periods.refetch()} />
          ) : items.length === 0 ? (
            <MessageRow cols={COLS}>
              <span>No periods yet. Create the first one with the dates your reports cover, then upload each store's APR and BR.</span>
              <Button size="sm" variant="outline" onClick={() => create.show('new')}>
                <Plus />
                New period
              </Button>
            </MessageRow>
          ) : (
            items.map((p) => {
              const complete = p.storesTotal > 0 && p.storesDone === p.storesTotal;
              return (
                <TableRow key={p.id} className="tabular-nums">
                  <TableCell className="py-1.5 pl-3 font-medium whitespace-nowrap">
                    <Link
                      to={`/periods/${p.id}`}
                      className="rounded-sm underline-offset-4 hover:underline"
                    >
                      {formatPeriod(p.startDate, p.endDate)}
                    </Link>
                  </TableCell>
                  <TableCell className="py-1.5 text-right text-muted-foreground">{formatInt(rangeDays(p.startDate, p.endDate))}</TableCell>
                  <TableCell className="py-1.5 text-right whitespace-nowrap">
                    <span className={complete ? 'inline-flex items-center gap-1.5 text-success' : undefined}>
                      {complete ? <CircleCheck className="size-4" aria-hidden /> : null}
                      {formatInt(p.storesDone)} of {formatInt(p.storesTotal)}
                    </span>
                  </TableCell>
                  <TableCell className="py-1.5 text-right">{formatInt(p.importCount)}</TableCell>
                  <TableCell className="py-1 pr-3">
                    <div className="flex justify-end">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete period ${formatPeriod(p.startDate, p.endDate)}`}
                        title="Delete period"
                        className="hover:bg-destructive-soft hover:text-destructive"
                        onClick={() => del.show(p)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </DataTable>
      {items && items.length > 0 ? <p className="mt-2 text-xs text-muted-foreground">{plural(items.length, 'period')}</p> : null}

      <NewPeriodDialog key={create.key} open={create.open} onClose={create.hide} periods={items ?? []} />
      <DeletePeriodDialog period={del.target} open={del.open} onClose={del.hide} />
    </>
  );
}

function NewPeriodDialog({ open, onClose, periods }: { open: boolean; onClose: () => void; periods: PeriodListItem[] }) {
  const latest = periods[0];
  // Suggest the range right after the newest period, with the same length.
  const suggestedStart = latest ? addDays(latest.endDate, 1) : '';
  const suggestedEnd = latest ? addDays(suggestedStart, rangeDays(latest.startDate, latest.endDate) - 1) : '';
  const [startDate, setStart] = useState(suggestedStart);
  const [endDate, setEnd] = useState(suggestedEnd);
  const [localError, setLocalError] = useState<{ startDate?: string; endDate?: string }>({});
  const qc = useQueryClient();
  const navigate = useNavigate();
  const save = useMutation({
    mutationFn: () => periodsApi.create({ startDate, endDate }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: periodKeys.all });
      toast.success(`Created ${formatPeriod(p.startDate, p.endDate)}`);
      onClose();
      void navigate(`/periods/${p.id}`);
    },
    onError: (e) => {
      const f = fieldErrors(e);
      document.getElementById(f.startDate || !f.endDate ? 'period-start' : 'period-end')?.focus();
    },
  });
  const server = fieldErrors(save.error);
  const errs = { startDate: localError.startDate ?? server.startDate, endDate: localError.endDate ?? server.endDate };
  const formError = save.error && !server.startDate && !server.endDate ? errorMessage(save.error) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof localError = {};
    if (!startDate) next.startDate = 'Pick the first day of the period.';
    if (!endDate) next.endDate = 'Pick the last day of the period.';
    else if (startDate && startDate > endDate) next.endDate = 'The end date must be on or after the start date.';
    setLocalError(next);
    if (next.startDate || next.endDate) {
      document.getElementById(next.startDate ? 'period-start' : 'period-end')?.focus();
      return;
    }
    save.mutate();
  }

  const duplicate = server.startDate ? periods.find((p) => p.startDate === startDate && p.endDate === endDate) : undefined;
  const days = startDate && endDate && startDate <= endDate ? rangeDays(startDate, endDate) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>New period</DialogTitle>
            <DialogDescription>Any length. Periods may overlap, but each exact date range exists once.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="period-start">Start date</Label>
              <Input
                id="period-start"
                name="startDate"
                type="date"
                autoComplete="off"
                value={startDate}
                onChange={(e) => {
                  setStart(e.target.value);
                  setLocalError({});
                  save.reset();
                }}
                aria-invalid={!!errs.startDate}
                aria-describedby={errs.startDate ? 'period-start-error' : undefined}
                autoFocus
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="period-end">End date</Label>
              <Input
                id="period-end"
                name="endDate"
                type="date"
                autoComplete="off"
                min={startDate || undefined}
                value={endDate}
                onChange={(e) => {
                  setEnd(e.target.value);
                  setLocalError({});
                  save.reset();
                }}
                aria-invalid={!!errs.endDate}
                aria-describedby={errs.endDate ? 'period-end-error' : undefined}
              />
            </div>
            <div className="col-span-2 grid gap-1">
              <FieldError id="period-start-error">
                {errs.startDate}
                {duplicate ? (
                  <>
                    {' '}
                    <Link to={`/periods/${duplicate.id}`} onClick={onClose} className="font-medium underline underline-offset-4">
                      Open it
                    </Link>
                  </>
                ) : null}
              </FieldError>
              <FieldError id="period-end-error">{errs.endDate}</FieldError>
              {!errs.startDate && !errs.endDate ? (
                <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
                  {days ? `${plural(days, 'day')}, ${formatPeriod(startDate, endDate)}` : 'Both dates are included.'}
                </p>
              ) : null}
            </div>
          </div>
          <FormError>{formError}</FormError>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Creating…' : 'Create period'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeletePeriodDialog({ period, open, onClose }: { period: PeriodListItem | null; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (p: PeriodListItem) => periodsApi.remove(p.id),
    onSuccess: (r, p) => {
      void qc.invalidateQueries({ queryKey: periodKeys.all });
      toast.success(`Deleted ${formatPeriod(p.startDate, p.endDate)} and ${plural(r.deletedImportIds.length, 'import')}`);
      onClose();
    },
    onError: (e, p) => {
      void qc.invalidateQueries({ queryKey: periodKeys.all });
      toast.error(
        isStale(e)
          ? `Someone changed the imports of ${formatPeriod(p.startDate, p.endDate)} meanwhile, so nothing was deleted. The list is updated; check it and try again.`
          : e instanceof ApiError && e.status === 404
            ? 'That period was already deleted. The list is updated.'
            : errorMessage(e),
      );
      onClose();
    },
  });
  const label = period ? formatPeriod(period.startDate, period.endDate) : 'period';
  const n = period?.importCount ?? 0;
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {label}?</AlertDialogTitle>
          <AlertDialogDescription>
            {n > 0
              ? `The period and all ${plural(n, 'import')} saved for it, across every store, are removed. `
              : 'The period is removed. It has no imports. '}
            Draft reports for it lose their numbers; finalized reports keep their frozen numbers. The delete is logged.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={del.isPending}
            onClick={(e) => {
              e.preventDefault();
              if (period) del.mutate(period);
            }}
          >
            {del.isPending ? 'Deleting…' : 'Delete period'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
