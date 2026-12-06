/**
 * PDF generation (in the browser). `usePdfGenerator` owns the flow shared by the header button and the PDF
 * step: warn about empty sections first (they are left out, never printed as placeholders), then load the
 * react-pdf module lazily and download the file named by `reportFileName`.
 */
import { reportFileName, type ReportContent, type ReportModel } from '@shared/reports';
import { AlertTriangle, CircleCheck, Download, FileText, Loader2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link } from 'react-router';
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
import { plural } from '@/features/catalog/shared';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { sectionsToWarn } from './logic';
import { linkClass } from './parts';


/** `finalizedAt` (final reports) becomes the PDF's creation date, so every download of a final report is the same file. */
export function usePdfGenerator(
  model: ReportModel,
  content: ReportContent,
  onGoToInsights: () => void,
  finalizedAt: string | null = null,
) {
  const [generating, setGenerating] = useState(false);
  const [warnOpen, setWarnOpen] = useState(false);
  const empty = sectionsToWarn(model.type, content, model);
  const fileName = reportFileName(model.type, model.scope.name, model.period.start, model.period.end);

  const generate = useCallback(async () => {
    setGenerating(true);
    try {
      const pdf = await import('./pdf');
      const opts = { finalizedAt };
      const element = content.kind === 'v1' ? pdf.renderV1Pdf(model, content, opts) : pdf.renderV2Pdf(model, content, opts);
      await pdf.downloadReportPdf(element, fileName);
      toast.success(`Downloaded ${fileName}`);
    } catch (e) {
      toast.error(`Could not generate the PDF: ${errorMessage(e)}. Try again; if it keeps failing, reload the page.`);
    } finally {
      setGenerating(false);
    }
  }, [model, content, fileName, finalizedAt]);

  const request = useCallback(() => {
    if (generating) return;
    if (empty.length > 0) setWarnOpen(true);
    else void generate();
  }, [generating, empty.length, generate]);

  const dialog = (
    <AlertDialog open={warnOpen} onOpenChange={setWarnOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{plural(empty.length, 'section is', 'sections are')} still empty</AlertDialogTitle>
          <AlertDialogDescription>Empty sections are left out of the PDF. Fill them in first, or generate it without them.</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 list-disc overflow-auto pl-5 text-sm">
          {empty.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onGoToInsights}>Go to Insights</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              setWarnOpen(false);
              void generate();
            }}
          >
            Generate anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { generating, request, dialog, empty, fileName, supported: true };
}

export function PdfStep({
  model,
  pdf,
  final,
  insightsHref,
  summaryHref,
}: {
  model: ReportModel;
  pdf: ReturnType<typeof usePdfGenerator>;
  final: boolean;
  insightsHref: string;
  summaryHref: string;
}) {
  const warnings = model.warnings.filter((w) => w.severity === 'warning').length;
  return (
    <div className="grid max-w-2xl gap-6">
      <p className="text-sm text-muted-foreground">
        {final
          ? 'This report is final. The PDF is built from its frozen numbers and text, so you can download it again at any time and get the same file.'
          : 'The PDF is built in your browser from the numbers on the Summary step and the text on the Insights step. Nothing is uploaded.'}
      </p>

      <div className="grid gap-3 rounded-md border bg-card p-4">
        <div className="flex min-w-0 items-start gap-3">
          <FileText className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">File name</p>
            <p className="font-medium break-words">{pdf.fileName}</p>
          </div>
        </div>
        <ul className="grid gap-1.5 border-t pt-3 text-sm">
          <CheckLine ok={pdf.empty.length === 0}>
            {pdf.empty.length === 0 ? (
              'Every section has text.'
            ) : (
              <>
                {plural(pdf.empty.length, 'empty section')} will be left out: {pdf.empty.slice(0, 6).join(', ')}
                {pdf.empty.length > 6 ? ` and ${pdf.empty.length - 6} more` : ''}.{' '}
                {!final ? (
                  <Link to={insightsHref} className={cn(linkClass, 'text-primary underline')}>
                    Write them
                  </Link>
                ) : null}
              </>
            )}
          </CheckLine>
          <CheckLine ok={warnings === 0}>
            {warnings === 0 ? (
              'No data warnings.'
            ) : (
              <>
                {plural(warnings, 'data warning')} on the numbers.{' '}
                <Link to={summaryHref} className={cn(linkClass, 'text-primary underline')}>
                  Review them
                </Link>
              </>
            )}
          </CheckLine>
        </ul>
        <div className="flex flex-wrap items-center gap-3 border-t pt-3">
          <Button onClick={pdf.request} disabled={!pdf.supported || pdf.generating}>
            {pdf.generating ? <Loader2 className="animate-spin" /> : <Download />}
            {pdf.generating ? 'Generating…' : final ? 'Download PDF' : 'Generate PDF'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function CheckLine({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      {ok ? (
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
      ) : (
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      )}
      <span className="min-w-0 text-pretty">{children}</span>
    </li>
  );
}
