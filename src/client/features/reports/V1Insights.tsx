/**
 * v1 brand Insights: overall summary and comparison note, then one collapsible block per ASIN (model order)
 * with its Summary, the four Performance Overview groups, Key Takeaways, Overall Assessment and Immediate
 * Focus, plus "Include in PDF" toggles for the parts the user can hide (`V1Hidden`).
 *
 * Fast with 30+ ASINs: collapsed blocks render a one-line status only; tiptap editors mount when a block is
 * expanded. Blocks are memoized, so typing in one ASIN does not re-render the others.
 */
import {
  PERFORMANCE_OVERVIEW_GROUPS,
  emptyV1Asin,
  isRichTextEmpty,
  type AsinBlock,
  type ReportModel,
  type RichText,
  type V1AsinContent,
  type V1Content,
  type V1Hidden,
} from '@shared/reports';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, EyeOff } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { ComparisonNote, RichSection, type Update } from './insights-parts';
import { patchV1Asin, v1AsinStatus, type V1AsinStatus } from './logic';
import { RichTextEditor } from './RichTextEditor';

type AsinPatch = Parameters<typeof patchV1Asin>[2];

const blockId = (asin: string) => `v1-asin-${asin}`;

export function V1Insights({
  content,
  update,
  model,
  disabled,
}: {
  content: V1Content;
  update: Update<V1Content>;
  model: ReportModel;
  disabled: boolean;
}) {
  const asins = model.asins;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(asins.length > 0 ? [asins[0]!.asin] : []));

  const toggle = useCallback(
    (asin: string) =>
      setOpen((s) => {
        const next = new Set(s);
        if (next.has(asin)) next.delete(asin);
        else next.add(asin);
        return next;
      }),
    [],
  );
  const patch = useCallback((asin: string, p: AsinPatch) => update((c) => patchV1Asin(c, asin, p)), [update]);

  const jump = (asin: string) => {
    setOpen((s) => (s.has(asin) ? s : new Set(s).add(asin)));
    requestAnimationFrame(() => {
      const el = document.getElementById(blockId(asin));
      el?.scrollIntoView({ block: 'start' });
      el?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus({ preventScroll: true });
    });
  };

  const statuses = asins.map((a) => v1AsinStatus(content.asins[a.asin]));
  const allOpen = asins.length > 0 && asins.every((a) => open.has(a.asin));

  return (
    <>
      <div className="grid max-w-3xl gap-7">
        <RichSection
          id="ins-summary"
          title="Overall summary"
          hint="Opens the report, above the overall cards."
          value={content.overallSummary}
          onChange={(v) => update((c) => ({ ...c, overallSummary: v }))}
          disabled={disabled}
          placeholder="How the period went for the brand, in two or three sentences…"
        />
        <ComparisonNote
          value={content.comparisonNote}
          onChange={(v) => update((c) => ({ ...c, comparisonNote: v }))}
          model={model}
          disabled={disabled}
          hint="Printed in italics under the overall cards and under each ASIN's cards. Leave it empty to print no note."
        />
      </div>

      <section aria-labelledby="v1-asins-title" className="grid gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="v1-asins-title" className="text-base font-semibold">
              ASINs
            </h2>
            <p className="text-xs text-muted-foreground">
              {asins.length === 1 ? '1 ASIN' : `${asins.length} ASINs`}, in report order. Open one to {disabled ? 'read' : 'write'} its text.
            </p>
          </div>
          {asins.length > 1 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setOpen(allOpen ? new Set() : new Set(asins.map((a) => a.asin)))}
            >
              {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
              {allOpen ? 'Collapse all' : 'Expand all'}
            </Button>
          ) : null}
        </div>

        {asins.length === 0 ? (
          <p className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground">
            This brand has no campaign listings in scope, so there are no ASIN sections to write.
          </p>
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_15rem]">
            <ol className="grid min-w-0 gap-2">
              {asins.map((a) => (
                <AsinBlockEditor
                  key={a.asin}
                  block={a}
                  ac={content.asins[a.asin]}
                  open={open.has(a.asin)}
                  onToggle={toggle}
                  onPatch={patch}
                  disabled={disabled}
                />
              ))}
            </ol>
            <JumpList asins={asins} statuses={statuses} open={open} onJump={jump} />
          </div>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- jump list

function JumpList({
  asins,
  statuses,
  open,
  onJump,
}: {
  asins: AsinBlock[];
  statuses: V1AsinStatus[];
  open: ReadonlySet<string>;
  onJump: (asin: string) => void;
}) {
  return (
    <nav
      aria-label="Jump to ASIN"
      className="order-first rounded-md border bg-card lg:sticky lg:top-4 lg:order-none lg:max-h-[calc(100dvh-2rem)] lg:overflow-auto"
    >
      <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">Jump to ASIN</p>
      <ul className="flex flex-wrap gap-1 p-1.5 lg:grid lg:gap-0.5">
        {asins.map((a, i) => {
          const s = statuses[i]!;
          return (
            <li key={a.asin}>
              <button
                type="button"
                onClick={() => onJump(a.asin)}
                title={a.description}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors duration-150 ease-(--ease-out) hover:bg-accent',
                  open.has(a.asin) && 'font-medium',
                )}
              >
                <StatusDot s={s} />
                <span className="tabular-nums">{a.asin}</span>
                <span className="ml-auto pl-2 text-muted-foreground tabular-nums">
                  {s.filled}/{s.filled + s.empty}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function StatusDot({ s }: { s: V1AsinStatus }) {
  const done = s.empty === 0;
  const none = s.filled === 0;
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 shrink-0 rounded-full border',
        done ? 'border-success bg-success' : none ? 'border-border bg-transparent' : 'border-warning bg-warning/60',
      )}
    />
  );
}

function statusText(s: V1AsinStatus): string {
  const parts = [`${s.filled} filled`, `${s.empty} empty`];
  if (s.hidden > 0) parts.push(`${s.hidden} hidden`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------- one ASIN

const AsinBlockEditor = memo(function AsinBlockEditor({
  block,
  ac,
  open,
  onToggle,
  onPatch,
  disabled,
}: {
  block: AsinBlock;
  ac: V1AsinContent | undefined;
  open: boolean;
  onToggle: (asin: string) => void;
  onPatch: (asin: string, p: AsinPatch) => void;
  disabled: boolean;
}) {
  const asin = block.asin;
  const status = v1AsinStatus(ac);
  const title = block.description ? `${asin} - ${block.description}` : asin;
  const bodyId = `${blockId(asin)}-body`;
  return (
    <li id={blockId(asin)} className="scroll-mt-4 rounded-md border bg-card">
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onToggle(asin)}
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-2.5 text-left"
        >
          <ChevronRight
            aria-hidden
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-(--ease-out)', open && 'rotate-90')}
          />
          <StatusDot s={status} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>
            {title}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{statusText(status)}</span>
        </button>
      </h3>
      {open ? (
        <div id={bodyId} className="grid gap-6 border-t px-3 pt-4 pb-5 sm:px-4">
          <MountWhenNear>
            <AsinFields asin={asin} ac={ac ?? emptyV1Asin()} onPatch={onPatch} disabled={disabled} />
          </MountWhenNear>
        </div>
      ) : null}
    </li>
  );
});

/**
 * Mounts its children once they come within ~one screen of the viewport and keeps them mounted, so
 * "Expand all" on 30 ASINs does not create ~200 editors at once.
 */
function MountWhenNear({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setNear(true);
    }, { rootMargin: '600px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  if (near) return <>{children}</>;
  return (
    <div ref={ref} aria-busy="true" className="grid gap-3">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function AsinFields({
  asin,
  ac,
  onPatch,
  disabled,
}: {
  asin: string;
  ac: V1AsinContent;
  onPatch: (asin: string, p: AsinPatch) => void;
  disabled: boolean;
}) {
  const id = (k: string) => `v1-${asin}-${k}`;
  const setText = (k: keyof Omit<V1AsinContent, 'hidden'>) => (v: RichText) => onPatch(asin, { [k]: v } as AsinPatch);
  const include = (k: keyof V1Hidden) => (on: boolean) => onPatch(asin, { hidden: { [k]: !on } as Partial<V1Hidden> });

  return (
    <>
      <RichSection
        id={id('summary')}
        title="Summary"
        hint="One or two sentences under the ASIN heading."
        value={ac.summary}
        onChange={setText('summary')}
        disabled={disabled}
        placeholder="How this ASIN did this period…"
        minRows={2}
      />

      <div className="grid gap-2 rounded-md bg-chrome/60 px-3 py-2.5">
        <p className="text-xs font-medium text-muted-foreground">Numbers in the PDF</p>
        <IncludeToggle
          id={id('inc-metrics')}
          label="Metric cards and comparison note"
          checked={!ac.hidden.metrics}
          onChange={include('metrics')}
          disabled={disabled}
        />
        <IncludeToggle
          id={id('inc-table')}
          label="Client account performance table"
          checked={!ac.hidden.accountTable}
          onChange={include('accountTable')}
          disabled={disabled}
        />
      </div>

      <ToggledSection
        id={id('overview')}
        title="Performance Overview"
        hidden={ac.hidden.performanceOverview}
        onInclude={include('performanceOverview')}
        disabled={disabled}
      >
        <div className="grid gap-5">
          {PERFORMANCE_OVERVIEW_GROUPS.map((g) => (
            <TextField
              key={g.key}
              id={id(g.key)}
              title={g.heading}
              value={ac[g.key]}
              onChange={setText(g.key)}
              disabled={disabled}
              placeholder={OVERVIEW_PLACEHOLDER[g.key]}
              sub
            />
          ))}
        </div>
      </ToggledSection>

      {(
        [
          ['keyTakeaways', 'Key Takeaways', 'Three bullets the client should remember…'],
          ['overallAssessment', 'Overall Assessment', 'The verdict on this ASIN…'],
          ['immediateFocus', 'Immediate Focus Moving Forward', 'Next steps for the coming period…'],
        ] as const
      ).map(([k, title, placeholder]) => (
        <ToggledSection
          key={k}
          id={id(k)}
          title={title}
          hidden={ac.hidden[k]}
          onInclude={include(k)}
          disabled={disabled}
          empty={isRichTextEmpty(ac[k])}
        >
          <RichTextEditor
            id={id(k)}
            value={ac[k]}
            onChange={setText(k)}
            disabled={disabled}
            labelledBy={`${id(k)}-label`}
            placeholder={placeholder}
          />
        </ToggledSection>
      ))}
    </>
  );
}

const OVERVIEW_PLACEHOLDER: Record<(typeof PERFORMANCE_OVERVIEW_GROUPS)[number]['key'], string> = {
  sales: 'Revenue and units, organic share…',
  advertising: 'Ad spend and ad revenue…',
  efficiency: 'ACoS, ROAS and TACoS…',
  traffic: 'Impressions and CPC…',
};

function IncludeToggle({
  id,
  label,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label htmlFor={id} className={cn('flex w-fit items-center gap-2 text-sm', disabled ? 'cursor-default' : 'cursor-pointer')}>
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} disabled={disabled} />
      <span>
        {label}
        <span className="text-muted-foreground">{checked ? '' : ' (left out)'}</span>
      </span>
    </label>
  );
}

/** A section with an "Include in PDF" toggle. Hidden: the editor is not mounted; its text is kept. */
function ToggledSection({
  id,
  title,
  hidden,
  onInclude,
  disabled,
  empty,
  children,
}: {
  id: string;
  title: string;
  hidden: boolean;
  onInclude: (on: boolean) => void;
  disabled: boolean;
  empty?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-label`} className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h4 className="flex items-center gap-2 text-sm font-semibold">
          <span id={`${id}-label`}>{title}</span>
          {hidden ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-1.5 text-2xs font-normal text-muted-foreground">
              <EyeOff className="size-3" aria-hidden />
              Left out
            </span>
          ) : empty ? (
            <span className="rounded-full bg-secondary px-1.5 text-2xs font-normal text-muted-foreground">Empty</span>
          ) : null}
        </h4>
        <label htmlFor={`${id}-inc`} className={cn('flex items-center gap-2 text-xs text-muted-foreground', !disabled && 'cursor-pointer')}>
          <Checkbox
            id={`${id}-inc`}
            checked={!hidden}
            onCheckedChange={(v) => onInclude(v === true)}
            disabled={disabled}
            aria-label={`Include ${title} in the PDF`}
          />
          Include in PDF
        </label>
      </div>
      {hidden ? (
        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          Left out of the PDF. Any text written here is kept; tick "Include in PDF" to edit it again.
        </p>
      ) : (
        children
      )}
    </section>
  );
}

function TextField({
  id,
  title,
  value,
  onChange,
  disabled,
  placeholder,
  sub,
}: {
  id: string;
  title: string;
  value: RichText;
  onChange: (v: RichText) => void;
  disabled: boolean;
  placeholder: string;
  sub?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <p className={cn('flex items-center gap-2 text-sm', sub ? 'font-medium' : 'font-semibold')}>
        <span id={`${id}-label`}>{title}</span>
        {isRichTextEmpty(value) ? (
          <span className="rounded-full bg-secondary px-1.5 text-2xs font-normal text-muted-foreground">Empty</span>
        ) : null}
      </p>
      <RichTextEditor id={id} value={value} onChange={onChange} disabled={disabled} labelledBy={`${id}-label`} placeholder={placeholder} minRows={2} />
    </div>
  );
}
