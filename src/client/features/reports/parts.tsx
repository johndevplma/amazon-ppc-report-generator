/** Small presentational pieces shared by the report screens. */
import type { ReportStatus } from '@shared/reports-api';
import type { ReportType } from '@shared/reports';
import { CircleCheck, FilePen, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { TYPE_LABEL } from './api';

export function TypeBadge({ type, className }: { type: ReportType; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-2xs font-medium whitespace-nowrap text-muted-foreground',
        className,
      )}
    >
      {TYPE_LABEL[type]}
    </span>
  );
}

export function StatusBadge({ status }: { status: ReportStatus }) {
  return status === 'final' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium whitespace-nowrap text-success">
      <CircleCheck className="size-3.5" aria-hidden />
      Final
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium whitespace-nowrap text-secondary-foreground">
      <FilePen className="size-3.5" aria-hidden />
      Draft
    </span>
  );
}

const TONES = {
  info: 'border-border bg-info-soft text-foreground [&>svg]:text-primary',
  warning: 'border-warning/25 bg-warning-soft text-foreground [&>svg]:text-warning',
  destructive: 'border-destructive/25 bg-destructive-soft text-foreground [&>svg]:text-destructive',
  success: 'border-success/25 bg-success-soft text-foreground [&>svg]:text-success',
} as const;

/** A full-width notice (banner) with a leading icon, text and optional actions on the right. */
export function Notice({
  icon: Icon,
  tone = 'info',
  title,
  children,
  actions,
  className,
  role,
}: {
  icon: LucideIcon;
  tone?: keyof typeof TONES;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  role?: 'alert' | 'status';
}) {
  return (
    <div
      role={role}
      className={cn('flex flex-wrap items-start gap-x-3 gap-y-2 rounded-md border px-3 py-2.5 text-sm', TONES[tone], className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 basis-64">
        {title ? <p className="font-medium">{title}</p> : null}
        {children ? <div className={cn(title ? 'mt-0.5 text-muted-foreground' : undefined)}>{children}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export const linkClass =
  'rounded-sm underline-offset-4 hover:underline';
