/** Browser download of a generated PDF. Nothing is uploaded or stored. */
import { pdf, type DocumentProps } from '@react-pdf/renderer';
import type { ReactElement } from 'react';

/** Renders the document to a Blob in the browser. */
export async function reportPdfBlob(element: ReactElement<DocumentProps>): Promise<Blob> {
  return pdf(element).toBlob();
}

/** Renders the document and saves it as `filename` (use `reportFileName(...)`). */
export async function downloadReportPdf(element: ReactElement<DocumentProps>, filename: string): Promise<void> {
  const blob = await reportPdfBlob(element);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Give the browser a moment to start the download before the URL is revoked.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
