/**
 * Small pieces shared by the Accounts, Brands and ASIN catalog screens (read-only: master data comes from the sheet sync).
 * Query keys are shared with other features (reports and imports read the same caches).
 */
import { AlertCircle } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TableCell, TableRow } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

export const qk = {
  accounts: ['accounts'] as const,
  brands: ['brands'] as const,
  asins: ['asins'] as const,
  buybox: (asinId: number) => ['asins', asinId, 'buybox'] as const,
};

/** Field errors from a 400/409 `details` map (`{ field: string[] }`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || !e.details || typeof e.details !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e.details as Record<string, unknown>)) {
    if (Array.isArray(v) && typeof v[0] === 'string') out[k] = v[0];
  }
  return out;
}

export function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {children}
    </p>
  );
}

/** Form-level error (shown above the dialog footer). */
export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md bg-destructive-soft px-3 py-2 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

export function SkeletonRows({ cols, rows = 6 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <TableRow key={i} className="hover:bg-transparent">
          {Array.from({ length: cols }, (_, j) => (
            <TableCell key={j} className="h-9">
              <Skeleton className={cn('h-3.5', j === 0 ? 'w-40' : 'w-16')} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

/** A full-width message row inside a table body (empty, error). */
export function MessageRow({ cols, children, tone = 'muted' }: { cols: number; children: ReactNode; tone?: 'muted' | 'error' }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={cols} className="h-28 text-center whitespace-normal">
        <div
          role={tone === 'error' ? 'alert' : undefined}
          className={cn('mx-auto flex max-w-md flex-col items-center gap-3 text-sm', tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}
        >
          {children}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function LoadError({ cols, onRetry, what }: { cols: number; onRetry: () => void; what: string }) {
  return (
    <MessageRow cols={cols} tone="error">
      <span>Could not load {what}. Check your connection and try again.</span>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </MessageRow>
  );
}

/**
 * The bordered, scrolling surface every table on these screens sits in. It scrolls on both axes inside
 * the viewport so the header row can stay pinned.
 */
export function DataTable({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('relative max-h-[calc(100dvh-12rem)] min-h-40 overflow-auto rounded-md border bg-card', className)}>
      <table
        aria-label={label}
        className="w-full caption-bottom border-separate border-spacing-0 text-sm [&_tbody_tr:last-child_td]:border-b-0 [&_td]:border-b [&_tr]:border-0 [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:h-9 [&_thead_th]:bg-chrome [&_thead_th]:text-xs [&_thead_th]:font-medium [&_thead_th]:text-muted-foreground [&_thead_th]:shadow-[inset_0_-1px_0_var(--border)]"
      >
        {children}
      </table>
    </div>
  );
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Open/close state for a dialog that acts on one record. The target outlives `open` so the dialog keeps
 * its content during the exit animation; `key` changes on every open so forms start fresh.
 */
export function useDialogTarget<T>() {
  const [state, setState] = useState<{ target: T | null; open: boolean; key: number }>({ target: null, open: false, key: 0 });
  const show = useCallback((target: T) => setState((s) => ({ target, open: true, key: s.key + 1 })), []);
  const hide = useCallback(() => setState((s) => ({ ...s, open: false })), []);
  return { ...state, show, hide };
}

/** Small "Inactive" marker for stores that are no longer in the sheet. */
export function InactiveMark({ className }: { className?: string }) {
  return (
    <span
      title="Inactive: this store is no longer in the sheet"
      className={cn(
        'inline-flex h-4.5 shrink-0 items-center rounded-sm bg-muted px-1 text-2xs font-medium text-muted-foreground ring-1 ring-border ring-inset',
        className,
      )}
    >
      Inactive
    </span>
  );
}
