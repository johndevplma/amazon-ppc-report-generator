/** The 10 metric cards (current, previous report, change), display strings from `metricCell`. */
import { METRIC_CARDS, metricCell, type ChangeTone, type MetricSet } from '@shared/metrics';
import { cn } from '@/lib/utils';

const TONE_CLASS: Record<ChangeTone, string> = {
  good: 'text-success',
  bad: 'text-destructive',
  none: 'text-foreground',
};
const TONE_SR: Record<ChangeTone, string> = { good: ' (better)', bad: ' (worse)', none: '' };

export function MetricCards({ metrics, hasCompare, label }: { metrics: MetricSet; hasCompare: boolean; label: string }) {
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {METRIC_CARDS.map((card) => {
        const cell = metricCell(card.key, metrics[card.key]);
        return (
          <li key={card.key} className="min-w-0 rounded-md border bg-card px-3 py-2.5">
            <p className="truncate text-2xs font-medium tracking-wide text-muted-foreground">{card.label}</p>
            <p className="mt-1 truncate text-lg font-semibold tabular-nums" title={cell.current}>
              {cell.current}
            </p>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-xs tabular-nums">
              <dt className="text-muted-foreground">Prev. report</dt>
              <dd className="truncate text-right" title={cell.previous}>
                {hasCompare ? cell.previous : '-'}
              </dd>
              <dt className="text-muted-foreground">Change</dt>
              <dd className={cn('truncate text-right font-medium', TONE_CLASS[cell.change.tone])}>
                {cell.change.text}
                <span className="sr-only">{TONE_SR[cell.change.tone]}</span>
              </dd>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
