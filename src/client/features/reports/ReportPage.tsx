import { Link, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useDocumentTitle } from '@/lib/document-title';
import { useReport } from './api';
import { ReportWorkspace } from './ReportWorkspace';

export default function ReportPage() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const q = useReport(id);
  useDocumentTitle(q.data ? `${q.data.report.scope.name} report` : 'Report');

  if (!Number.isInteger(id) || id <= 0 || (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 400))) {
    return (
      <div className="grid max-w-md gap-3 py-10">
        <h1 className="text-xl font-semibold tracking-tight">Report not found</h1>
        <p className="text-sm text-muted-foreground">It may have been deleted. Every delete is logged in History.</p>
        <div>
          <Button variant="outline" asChild>
            <Link to="/reports">Back to reports</Link>
          </Button>
        </div>
      </div>
    );
  }
  if (q.isPending) {
    return (
      <div aria-busy="true" className="grid gap-3">
        <span className="sr-only" aria-live="polite">
          Loading report…
        </span>
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-7 w-72" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <Skeleton className="mt-4 h-9 w-full" />
        <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-5">
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      </div>
    );
  }
  if (!q.data) {
    return (
      <div role="alert" className="grid max-w-md gap-3 py-10">
        <h1 className="text-xl font-semibold tracking-tight">Could not load the report</h1>
        <p className="text-sm text-muted-foreground">Check your connection and try again.</p>
        <div>
          <Button variant="outline" onClick={() => void q.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  return <ReportWorkspace key={id} data={q.data} refetch={q.refetch} />;
}
