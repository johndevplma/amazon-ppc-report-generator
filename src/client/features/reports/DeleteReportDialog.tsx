import { formatPeriod } from '@shared/format';
import type { ReportListItem } from '@shared/reports-api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
import { errorMessage } from '@/lib/api';
import { TYPE_LABEL, reportKeys, reportsApi } from './api';

export function DeleteReportDialog({
  report,
  open,
  onClose,
  onDeleted,
}: {
  report: Pick<ReportListItem, 'id' | 'scope' | 'type' | 'status' | 'periodStart' | 'periodEnd'> | null;
  open: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (id: number) => reportsApi.remove(id),
    onSuccess: (_r, id) => {
      qc.removeQueries({ queryKey: reportKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: reportKeys.all });
      toast.success(report ? `Deleted the ${report.scope.name} report` : 'Deleted the report');
      onClose();
      onDeleted?.();
    },
    onError: (e) => {
      void qc.invalidateQueries({ queryKey: reportKeys.all });
      toast.error(errorMessage(e));
      onClose();
    },
  });
  const isFinal = report?.status === 'final';
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this {isFinal ? 'final' : 'draft'} report?</AlertDialogTitle>
          <AlertDialogDescription>
            {report ? (
              <>
                <span className="font-medium text-foreground">{report.scope.name}</span> ({TYPE_LABEL[report.type]},{' '}
                {formatPeriod(report.periodStart, report.periodEnd)}).{' '}
              </>
            ) : null}
            {isFinal
              ? 'Its frozen numbers and text are removed; a PDF you already downloaded is not affected. '
              : 'Its insight text is removed. '}
            The delete is logged.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={del.isPending}
            onClick={(e) => {
              e.preventDefault();
              if (report) del.mutate(report.id);
            }}
          >
            {del.isPending ? 'Deleting…' : 'Delete report'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
