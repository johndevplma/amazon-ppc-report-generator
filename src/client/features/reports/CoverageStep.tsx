/** Coverage step: which in-scope stores have their APR and BR for the report and comparison periods. */
import { formatTimestamp } from '@shared/format';
import { otherImportWarnings, type ReportInputs, type ReportModel } from '@shared/reports';
import { ArrowUpRight, CircleAlert, CircleCheck, CircleMinus, Sheet, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { plural } from '@/features/catalog/shared';
import { useSyncStatus } from '@/features/sync/api';
import { cn } from '@/lib/utils';
import { checklistHref, coverageRows, masterDataSource, type CoverageRow } from './logic';
import { linkClass } from './parts';

export function CoverageStep({
  inputs,
  model,
  frozen,
  sheetSyncAt,
}: {
  inputs: ReportInputs;
  model: ReportModel;
  frozen: boolean;
  sheetSyncAt: string | null;
}) {
  return (
    <div className="grid gap-8">
      <div className="grid gap-2">
        <p className="max-w-[75ch] text-sm text-muted-foreground">
          {frozen
            ? 'The import status when this report was marked as final. Later uploads do not change it.'
            : 'Every store that holds a campaign listing in this report, for both periods. Missing files leave their numbers empty (“-”); open the checklist to upload them and this draft recalculates.'}
        </p>
        <MasterDataSource sheetSyncAt={sheetSyncAt} frozen={frozen} />
      </div>
      <PeriodCoverage
        title="Report period"
        label={model.periodLabel}
        periodId={inputs.period.id}
        rows={coverageRows(inputs, 'current')}
        frozen={frozen}
      />
      {inputs.compare ? (
        <PeriodCoverage
          title="Comparison period"
          label={model.compareLabel ?? ''}
          periodId={inputs.compare.id}
          rows={coverageRows(inputs, 'previous')}
          frozen={frozen}
        />
      ) : (
        <section aria-labelledby="cov-compare" className="grid gap-1">
          <h2 id="cov-compare" className="text-base font-semibold">
            Comparison period
          </h2>
          <p className="text-sm text-muted-foreground">None. Cards show no previous values or changes.</p>
        </section>
      )}
    </div>
  );
}

function PeriodCoverage({
  title,
  label,
  periodId,
  rows,
  frozen,
}: {
  title: string;
  label: string;
  periodId: number | null;
  rows: CoverageRow[];
  frozen: boolean;
}) {
  const done = rows.filter((r) => r.complete).length;
  const id = `cov-${title.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-base font-semibold">
          {title} <span className="font-normal text-muted-foreground tabular-nums">{label}</span>
        </h2>
        <p className={cn('text-sm tabular-nums', rows.length > 0 && done === rows.length ? 'text-success' : 'text-muted-foreground')}>
          {rows.length === 0 ? 'No stores in scope' : `${done} of ${plural(rows.length, 'store')} complete`}
        </p>
      </div>
      {periodId === null ? (
        <p className="text-sm text-destructive">This period was deleted, so no imports can be added to it.</p>
      ) : null}
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No store holds a campaign listing in this report's scope yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table aria-label={`${title} coverage`} className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr className="[&>th]:h-9 [&>th]:border-b [&>th]:bg-chrome [&>th]:px-3 [&>th]:text-left [&>th]:text-xs [&>th]:font-medium [&>th]:text-muted-foreground">
                <th scope="col" className="w-56 min-w-40">
                  Store
                </th>
                <th scope="col" className="w-24">
                  APR
                </th>
                <th scope="col" className="w-24">
                  BR
                </th>
                <th scope="col" className="w-full min-w-64">
                  Flags
                </th>
                <th scope="col">
                  <span className="sr-only">Checklist</span>
                </th>
              </tr>
            </thead>
            <tbody className="[&_td]:h-9 [&_td]:border-b [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_tr:last-child_td]:border-b-0">
              {rows.map((r) => (
                <tr key={r.accountId}>
                  <td className="max-w-56">
                    <span className="block truncate font-medium" title={r.accountName}>
                      {r.accountName}
                    </span>
                  </td>
                  <td className="whitespace-nowrap">
                    <FileState state={r.apr} />
                  </td>
                  <td className="whitespace-nowrap">
                    <FileState state={r.br} />
                  </td>
                  <td>
                    <Flags row={r} />
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {periodId !== null ? (
                      <Link
                        to={checklistHref(periodId, r.accountId)}
                        className={cn(linkClass, 'inline-flex items-center gap-1 text-xs text-primary')}
                        aria-label={`${r.complete || frozen ? 'Open' : 'Upload files in'} the checklist for ${r.accountName}`}
                      >
                        {r.complete || frozen ? 'Open checklist' : 'Upload files'}
                        <ArrowUpRight className="size-3.5" aria-hidden />
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FileState({ state }: { state: 'done' | 'no_ads' | 'missing' }) {
  if (state === 'done')
    return (
      <span className="inline-flex items-center gap-1.5 text-success">
        <CircleCheck className="size-4" aria-hidden />
        Done
      </span>
    );
  if (state === 'no_ads')
    return (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground" title="Marked as no ads in this period: ad metrics count as 0">
        <CircleMinus className="size-4" aria-hidden />
        No ads
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
      <CircleAlert className="size-4" aria-hidden />
      Missing
    </span>
  );
}

/** Excluded-ASIN lists longer than this start collapsed. */
const SHOW_ASINS_INLINE = 5;

interface Flag {
  text: string;
  /** Excluded ASINs behind the flag (shown inline when short, else behind "Show"). */
  asins?: string[];
}

function Flags({ row }: { row: CoverageRow }) {
  const flags: Flag[] = [];
  for (const f of row.files) {
    const kind = f.type.toUpperCase();
    if (f.wrongStore) flags.push({ text: `${kind} may be another store's file` });
    if (f.excludedAsins.length > 0)
      flags.push({ text: `${kind}: ${plural(f.excludedAsins.length, 'ASIN')} excluded (not listed for this store)`, asins: f.excludedAsins });
    // Excluded-ASIN and wrong-store import warnings are already shown by the two flags above.
    const other = otherImportWarnings(f);
    if (other.length > 0) flags.push({ text: `${kind}: ${plural(other.length, 'import warning')}` });
  }
  if (flags.length === 0) return <span className="text-muted-foreground">-</span>;
  return (
    <ul className="grid gap-1 text-xs">
      {flags.map((f) => (
        <li key={f.text} className="flex items-start gap-1.5">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 flex-1">
            <span className="text-foreground">{f.text}</span>
            {f.asins ? <AsinList asins={f.asins} /> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function AsinList({ asins }: { asins: string[] }) {
  const list = (
    <p className="mt-0.5 font-mono text-[11px] leading-relaxed break-words text-muted-foreground">{asins.join(', ')}</p>
  );
  if (asins.length <= SHOW_ASINS_INLINE) return list;
  return (
    <details className="group mt-0.5">
      <summary className="w-fit cursor-pointer text-primary select-none hover:underline">
        <span className="group-open:hidden">Show the {asins.length} ASINs</span>
        <span className="hidden group-open:inline">Hide ASINs</span>
      </summary>
      <div className="mt-1 max-h-32 overflow-y-auto rounded border bg-muted/40 px-2 py-1">{list}</div>
    </details>
  );
}

/** Which sheet sync the master values come from. Drafts read the latest sync, finals the one frozen with them. */
function MasterDataSource({ sheetSyncAt, frozen }: { sheetSyncAt: string | null; frozen: boolean }) {
  const status = useSyncStatus();
  const source = masterDataSource(frozen, sheetSyncAt, status.data?.lastSync?.at ?? null);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
      <Sheet aria-hidden className="size-4 text-muted-foreground" />
      {source.kind === 'sync' ? (
        <span>
          {source.latest ? 'Master data from the latest sheet sync, of ' : 'Master data from the sheet sync of '}
          <time dateTime={source.at} className="font-medium tabular-nums">
            {formatTimestamp(source.at)}
          </time>
          .{source.latest ? <span className="text-muted-foreground"> A draft follows every new sync until it is final.</span> : null}
        </span>
      ) : source.kind === 'pre_sync' ? (
        <span className="text-muted-foreground">Finalized before the sheet sync: master data was entered in the app.</span>
      ) : (
        <span className="text-muted-foreground">The sheet was never synced: master data was entered in the app.</span>
      )}
    </p>
  );
}
