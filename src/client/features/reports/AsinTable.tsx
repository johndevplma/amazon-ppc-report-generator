/**
 * A report table rendered from `asinTableCells` / `accountTableCells` display strings, so the screen shows
 * exactly what the PDF prints. First column pinned; numeric columns right-aligned; TOTAL row at the bottom.
 */
import type { TableCells } from '@shared/reports';
import { cn } from '@/lib/utils';

export function CellsTable({
  cells,
  label,
  rowTitles,
  textColumns = [],
}: {
  cells: TableCells;
  label: string;
  /** Hover text for each row's first cell (e.g. the ASIN description). */
  rowTitles?: string[];
  /** Column indexes (besides the first) that hold text rather than numbers. */
  textColumns?: number[];
}) {
  const isText = (i: number) => i === 0 || textColumns.includes(i);
  const pin = 'sticky left-0 z-[1] bg-card shadow-[inset_-1px_0_0_var(--border)]';
  return (
    <div className="overflow-x-auto rounded-md border bg-card">
      <table aria-label={label} className="w-full border-separate border-spacing-0 text-sm tabular-nums">
        <thead>
          <tr>
            {cells.header.map((h, i) => (
              <th
                key={i}
                scope="col"
                className={cn(
                  'h-9 border-b bg-chrome px-2.5 align-bottom text-xs leading-tight font-medium text-muted-foreground',
                  isText(i) ? 'text-left' : 'text-right',
                  i === 0 && cn(pin, 'z-[2] bg-chrome pl-3'),
                  i > 0 && 'min-w-16',
                )}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cells.rows.map((row, r) => (
            <tr key={`${row[0]}-${r}`} className="group/row">
              {row.map((c, i) =>
                i === 0 ? (
                  <th
                    key={i}
                    scope="row"
                    title={rowTitles?.[r] || undefined}
                    className={cn(pin, 'h-8 border-b py-1 pr-2.5 pl-3 text-left font-medium whitespace-nowrap')}
                  >
                    {c}
                  </th>
                ) : (
                  <td
                    key={i}
                    className={cn(
                      'h-8 border-b px-2.5 py-1 whitespace-nowrap',
                      isText(i) ? 'max-w-48 truncate text-left' : 'text-right',
                    )}
                    title={isText(i) && c.length > 20 ? c : undefined}
                  >
                    {c}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            {cells.total.map((c, i) =>
              i === 0 ? (
                <th key={i} scope="row" className={cn(pin, 'h-9 bg-muted py-1 pr-2.5 pl-3 text-left font-semibold')}>
                  {c}
                </th>
              ) : (
                <td
                  key={i}
                  className={cn('h-9 bg-muted px-2.5 py-1 font-semibold whitespace-nowrap', isText(i) ? 'text-left' : 'text-right')}
                >
                  {c}
                </td>
              ),
            )}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
