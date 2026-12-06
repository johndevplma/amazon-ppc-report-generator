import type { UserRef } from '@shared/api-types';
import { formatTimestamp } from '@shared/format';

/** "Maria Va" (or the email when there is no name). */
export function userName(u: UserRef | null): string {
  if (!u) return 'Deleted user';
  return u.name?.trim() || u.email;
}

const shortFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const shortYearFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Dec 6" this year, "Dec 6, 2025" otherwise (viewer's timezone). */
export function shortTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return (d.getFullYear() === new Date().getFullYear() ? shortFmt : shortYearFmt).format(d);
}

/** Uploader + date line: "Maria Va · Dec 6", full timestamp on hover. */
export function UploadMeta({ by, at, className }: { by: UserRef | null; at: string; className?: string }) {
  return (
    <span className={className} title={`${userName(by)}, ${formatTimestamp(at)}`}>
      {userName(by)} · <time dateTime={at}>{shortTimestamp(at)}</time>
    </span>
  );
}
