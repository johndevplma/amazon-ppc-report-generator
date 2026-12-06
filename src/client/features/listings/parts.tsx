import { cn } from '@/lib/utils';

/**
 * Status is free text from the sheet. The statuses the team uses get a state tone; anything else is neutral.
 * Keys are lowercase.
 */
const STATUS_TONE: Record<string, string> = {
  active: 'bg-success-soft text-success ring-success/20',
  'ongoing offer': 'bg-info-soft text-accent-foreground ring-primary/15',
  'paid by client': 'bg-info-soft text-accent-foreground ring-primary/15',
  'approved by client': 'bg-info-soft text-accent-foreground ring-primary/15',
  'on hold': 'bg-warning-soft text-warning ring-warning/25',
  oos: 'bg-destructive-soft text-destructive ring-destructive/20',
  'no inventory sent': 'bg-destructive-soft text-destructive ring-destructive/20',
};
const NEUTRAL = 'bg-muted text-foreground/80 ring-border';

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      title={status.length > 24 ? status : undefined}
      className={cn(
        'inline-flex h-5 max-w-48 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        STATUS_TONE[status.trim().toLowerCase()] ?? NEUTRAL,
      )}
    >
      <span className="truncate">{status}</span>
    </span>
  );
}
