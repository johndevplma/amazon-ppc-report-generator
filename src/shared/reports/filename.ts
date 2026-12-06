/**
 * PDF file names, matching the old Drive convention:
 *   v1:  "Ads Performance Report - Acme Home (Oct 16, 2026 - Oct 29, 2026).pdf"
 *   v2:  "v2 Ads Performance Report - Acme Home (Oct 16, 2026 - Oct 29, 2026).pdf" (brand and store alike)
 * Characters illegal in file names (/ \ : * ? " < > | and control characters) are removed and
 * whitespace collapsed; an empty scope name drops the " - {name}" part.
 */
import { formatPeriod } from '../format';
import type { ReportType } from './inputs';

// eslint-disable-next-line no-control-regex
const ILLEGAL = /[/\\:*?"<>|\u0000-\u001f\u007f]/g;

export function sanitizeFileNamePart(s: string): string {
  return s.replace(ILLEGAL, '').replace(/\s+/g, ' ').trim();
}

export function reportFileName(type: ReportType, scopeName: string, start: string, end: string): string {
  const prefix = type === 'v1_brand' ? '' : 'v2 ';
  const name = sanitizeFileNamePart(scopeName);
  const period = sanitizeFileNamePart(formatPeriod(start, end));
  return `${prefix}Ads Performance Report${name ? ` - ${name}` : ''} (${period}).pdf`;
}
