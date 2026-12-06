/**
 * Summary step: every number the PDF will print (from computeReport + the shared cell helpers) and the
 * warnings to check before writing.
 *
 * v2 (brand / store): 10 overall cards + the ASIN table (one column per campaign type, sheet order) with its TOTAL row.
 * v1 (brand): overall cards + one block per ASIN (cards + per-store table). The v1 layout is finished in a
 * later stage; `V1Summary` is the extension point.
 */
import { formatInt } from '@shared/format';
import {
  accountTableCells,
  asinTableCells,
  type ReportModel,
  type ReportWarning,
  type ReportWarningCode,
} from '@shared/reports';
import { AlertTriangle, ChevronRight, Info } from 'lucide-react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import { CellsTable } from './AsinTable';
import { checklistHref } from './logic';
import { MetricCards } from './MetricCards';
import { linkClass } from './parts';

export function SummaryStep({ model }: { model: ReportModel }) {
  const hasCompare = model.compare !== null;
  return (
    <div className="grid gap-8">
      <Warnings model={model} />

      <section aria-labelledby="sum-overall" className="grid gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="sum-overall" className="text-base font-semibold">
            Overall performance
          </h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            {model.periodLabel}
            {hasCompare ? ` vs ${model.compareLabel}` : ' · no comparison'}
          </p>
        </div>
        <MetricCards metrics={model.overall} hasCompare={hasCompare} label="Overall metrics" />
        <p className="text-xs text-muted-foreground tabular-nums">
          Clicks {formatInt(model.overall.clicks.current)}
          {hasCompare ? ` (prev. report ${formatInt(model.overall.clicks.previous)})` : ''} · used for CPC, not printed.
        </p>
      </section>

      {model.type === 'v1_brand' ? <V1Summary model={model} /> : <V2AsinSection model={model} />}
    </div>
  );
}

function V2AsinSection({ model }: { model: ReportModel }) {
  const cells = asinTableCells(model);
  // Columns: ASIN, Inventory, Active Campaigns, ...types, Units Sold, Total Revenue, No. of Sellers, Current Buy Box Owner, ...
  const ownerColumn = 6 + model.campaignTypes.length;
  return (
    <section aria-labelledby="sum-asins" className="grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="sum-asins" className="text-base font-semibold">
          ASIN performance
        </h2>
        <p className="text-xs text-muted-foreground">
          {model.asinTable.rows.length === 1 ? '1 ASIN' : `${model.asinTable.rows.length} ASINs`} · current period only
        </p>
      </div>
      {model.asinTable.rows.length === 0 ? (
        <EmptyScope model={model} />
      ) : (
        <CellsTable
          cells={cells}
          label="ASIN performance"
          rowTitles={model.asinTable.rows.map((r) => r.description)}
          textColumns={[ownerColumn]}
        />
      )}
    </section>
  );
}

/** v1 extension point: generic per-ASIN blocks until the stage-4 layout lands. */
function V1Summary({ model }: { model: ReportModel }) {
  if (model.asins.length === 0) return <EmptyScope model={model} />;
  return (
    <div className="grid gap-8">
      {model.asins.map((a) => (
        <section key={a.asin} aria-labelledby={`sum-${a.asin}`} className="grid gap-3">
          <div className="min-w-0">
            <h2 id={`sum-${a.asin}`} className="text-base font-semibold">
              {a.asin}
            </h2>
            <p className="truncate text-xs text-muted-foreground" title={a.description}>
              {a.description || '-'}
            </p>
          </div>
          <MetricCards metrics={a.metrics} hasCompare={model.compare !== null} label={`${a.asin} metrics`} />
          <CellsTable cells={accountTableCells(model, a.accounts)} label={`${a.asin} by store`} />
        </section>
      ))}
    </div>
  );
}

function EmptyScope({ model }: { model: ReportModel }) {
  return (
    <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
      {model.scope.kind === 'brand'
        ? 'This brand has no campaign listings, so there are no ASINs to report. Add its ASINs to the sheet and sync.'
        : 'This store has no campaign listings, so there are no ASINs to report. Add its rows to the sheet and sync.'}
    </p>
  );
}

// ---------------------------------------------------------------- warnings

const GROUPS: Array<{ title: string; codes: ReportWarningCode[]; info?: boolean }> = [
  { title: 'Missing files', codes: ['missing_file'] },
  { title: 'Excluded or wrong-store ASINs', codes: ['excluded_asins', 'wrong_store'] },
  { title: 'Organic revenue and TACoS not shown', codes: ['mixed_coverage'] },
  { title: 'Missing master values', codes: ['missing_master'] },
  { title: 'Missing pricing', codes: ['missing_buybox'] },
  { title: 'Negative organic revenue', codes: ['negative_organic'] },
  { title: 'Notes', codes: ['import_warning'], info: true },
];

function Warnings({ model }: { model: ReportModel }) {
  const groups = GROUPS.map((g) => ({ ...g, items: model.warnings.filter((w) => g.codes.includes(w.code)) })).filter(
    (g) => g.items.length > 0,
  );
  const count = model.warnings.filter((w) => w.severity === 'warning').length;
  if (groups.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-md border border-success/25 bg-success-soft px-3 py-2.5 text-sm">
        <Info className="size-4 text-success" aria-hidden />
        No warnings: every file is in and every master value is filled in the sheet.
      </p>
    );
  }
  return (
    <section aria-labelledby="sum-warnings" className="grid gap-2">
      <h2 id="sum-warnings" className="flex items-center gap-2 text-base font-semibold">
        <AlertTriangle className="size-4 text-warning" aria-hidden />
        {count === 0 ? 'Notes' : count === 1 ? '1 warning to check' : `${count} warnings to check`}
      </h2>
      <p className="text-xs text-muted-foreground">
        The numbers below include these gaps as they are. Fix files in Imports, and master values in the sheet (then sync);
        this draft recalculates.
      </p>
      <div className="grid divide-y rounded-md border bg-card">
        {groups.map((g) => (
          <details key={g.title} open={!g.info && g.items.length <= 8} className="group/w">
            <summary
              className={cn(
                'flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium select-none [&::-webkit-details-marker]:hidden',
              )}
            >
              <ChevronRight
                className="size-4 text-muted-foreground transition-transform duration-150 ease-(--ease-out) group-open/w:rotate-90"
                aria-hidden
              />
              {g.title}
              <span
                className={cn(
                  'rounded-full px-1.5 text-xs tabular-nums',
                  g.info ? 'bg-secondary text-muted-foreground' : 'bg-warning-soft text-warning',
                )}
              >
                {g.items.length}
              </span>
            </summary>
            <ul className="grid gap-1 px-3 pb-3 pl-9 text-sm">
              {g.items.map((w, i) => (
                <WarningItem key={i} w={w} model={model} />
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function WarningItem({ w, model }: { w: ReportWarning; model: ReportModel }) {
  const periodId = w.side === 'previous' ? model.compare?.id : model.period.id;
  let link: { to: string; text: string; label: string } | null = null;
  if ((w.code === 'missing_file' || w.code === 'excluded_asins' || w.code === 'wrong_store') && w.accountId && periodId) {
    const text = 'Open checklist';
    link = { to: checklistHref(periodId, w.accountId), text, label: `${text} for ${storeName(model, w.accountId)}` };
  } else if (w.code === 'missing_master' && w.asin) {
    const store = w.accountId ? ` at ${storeName(model, w.accountId)}` : '';
    link = { to: `/listings?q=${encodeURIComponent(w.asin)}`, text: 'Open campaign listing', label: `Open campaign listing ${w.asin}${store}` };
  } else if (w.code === 'missing_buybox' && w.asin) {
    link = { to: `/catalog?q=${encodeURIComponent(w.asin)}`, text: 'Open ASIN', label: `Open ASIN ${w.asin}` };
  }
  return (
    <li className="leading-snug text-pretty">
      <span className="text-foreground">{w.message}</span>
      {link ? (
        <>
          {' '}
          <Link to={link.to} aria-label={link.label} className={cn(linkClass, 'text-xs whitespace-nowrap text-primary underline')}>
            {link.text}
          </Link>
        </>
      ) : null}
    </li>
  );
}

/** Display name of a store in the report (falls back to the store scope's name). */
function storeName(model: ReportModel, accountId: number): string {
  for (const a of model.asins) {
    const row = a.accounts.rows.find((r) => r.accountId === accountId);
    if (row) return row.accountName;
  }
  return model.scope.kind === 'store' && model.scope.id === accountId ? model.scope.name : 'this store';
}
