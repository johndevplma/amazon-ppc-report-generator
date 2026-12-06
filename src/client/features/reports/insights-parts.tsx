/** Building blocks shared by the v1 and v2 Insights editors. */
import { defaultComparisonNote, isRichTextEmpty, type ReportModel, type RichText } from '@shared/reports';
import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RichTextEditor } from './RichTextEditor';

export type Update<C> = (fn: (c: C) => C) => void;

export function Section({
  id,
  title,
  hint,
  empty,
  children,
  actions,
}: {
  id: string;
  title: string;
  hint?: ReactNode;
  empty?: boolean;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-label`} className="grid gap-1.5">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <span id={`${id}-label`}>{title}</span>
            {empty ? (
              <span className="rounded-full bg-secondary px-1.5 text-2xs font-normal text-muted-foreground">Empty</span>
            ) : null}
          </h2>
          {hint ? (
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {hint}
            </p>
          ) : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function RichSection({
  id,
  title,
  hint,
  value,
  onChange,
  disabled,
  placeholder,
  minRows,
}: {
  id: string;
  title: string;
  hint?: string;
  value: RichText;
  onChange: (rt: RichText) => void;
  disabled: boolean;
  placeholder: string;
  minRows?: number;
}) {
  return (
    <Section id={id} title={title} hint={hint} empty={isRichTextEmpty(value)}>
      <RichTextEditor
        id={id}
        value={value}
        onChange={onChange}
        disabled={disabled}
        labelledBy={`${id}-label`}
        describedBy={hint ? `${id}-hint` : undefined}
        placeholder={placeholder}
        minRows={minRows}
      />
    </Section>
  );
}

export function ComparisonNote({
  value,
  onChange,
  model,
  disabled,
  hint = 'Printed in italics under the cards. Leave it empty to print no note.',
}: {
  value: string;
  onChange: (v: string) => void;
  model: ReportModel;
  disabled: boolean;
  hint?: string;
}) {
  const def = defaultComparisonNote(model.compare);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="ins-note">Comparison note</Label>
      <div className="flex gap-2">
        <Input
          id="ins-note"
          name="comparisonNote"
          autoComplete="off"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={model.compare ? 'Note : Current data is compared against…' : 'Optional note under the cards…'}
          aria-describedby="ins-note-hint"
        />
        {!disabled && def && value !== def ? (
          <Button type="button" variant="outline" size="icon" aria-label="Restore the default comparison note" title="Restore default" onClick={() => onChange(def)}>
            <RotateCcw />
          </Button>
        ) : null}
      </div>
      <p id="ins-note-hint" className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}
