/**
 * Report PDF entry point. Load it lazily so @react-pdf/renderer and the fonts stay out of the main
 * bundle:
 *
 *   const { renderV2Pdf, downloadReportPdf, reportPdfFileName } = await import('./pdf');
 *   await downloadReportPdf(renderV2Pdf(model, content), reportPdfFileName(model));
 */
import type { DocumentProps } from '@react-pdf/renderer';
import { reportFileName, type ReportModel, type V1Content, type V2Content } from '@shared/reports';
import { createElement, type ReactElement } from 'react';
import type { PdfDocOptions } from './common';
import { V1ReportDocument } from './V1ReportDocument';
import { V2ReportDocument } from './V2ReportDocument';
import { registerBrowserPdfFonts } from './fonts';

export { downloadReportPdf, reportPdfBlob } from './download';
export { V1ReportDocument } from './V1ReportDocument';
export { V2ReportDocument } from './V2ReportDocument';
export type { PdfDocOptions } from './common';

/** The v2 brand / v2 store PDF document element (registers the fonts on first use). */
export function renderV2Pdf(model: ReportModel, content: V2Content, opts: PdfDocOptions = {}): ReactElement<DocumentProps> {
  registerBrowserPdfFonts();
  return createElement(V2ReportDocument, { model, content, ...opts }) as ReactElement<DocumentProps>;
}

/** The v1 brand PDF document element (registers the fonts on first use). */
export function renderV1Pdf(model: ReportModel, content: V1Content, opts: PdfDocOptions = {}): ReactElement<DocumentProps> {
  registerBrowserPdfFonts();
  return createElement(V1ReportDocument, { model, content, ...opts }) as ReactElement<DocumentProps>;
}

/**
 * File name for the model's report type:
 * v1 "Ads Performance Report - Acme Home (Oct 16, 2026 - Oct 29, 2026).pdf", v2 the same with a "v2 " prefix.
 */
export function reportPdfFileName(model: ReportModel): string {
  return reportFileName(model.type, model.scope.name, model.period.start, model.period.end);
}
export const v1PdfFileName = reportPdfFileName;
export const v2PdfFileName = reportPdfFileName;
