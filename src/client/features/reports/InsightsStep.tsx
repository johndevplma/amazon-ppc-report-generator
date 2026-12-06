/**
 * Insights step: the report text (bold + bullets only), autosaved by the workspace.
 * v2: the fixed sections plus any number of "Additional notes" groups and the editable comparison note.
 * v1: overall summary, comparison note and one collapsible block per ASIN (V1Insights).
 */
import {
  isRichTextEmpty,
  type AdditionalNote,
  type ReportContent,
  type ReportModel,
  type V1Content,
  type V2Content,
} from '@shared/reports';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { ComparisonNote, RichSection, Section, type Update } from './insights-parts';
import { RichTextEditor } from './RichTextEditor';
import { V1Insights } from './V1Insights';


export function InsightsStep({
  content,
  update,
  model,
  disabled,
}: {
  content: ReportContent;
  update: Update<ReportContent>;
  model: ReportModel;
  disabled: boolean;
}) {
  return (
    <div className={cn('grid gap-7', content.kind === 'v2' && 'max-w-3xl')}>
      <p className="text-sm text-muted-foreground">
        {disabled
          ? 'This report is final: its text can no longer change.'
          : 'Bold and bullet points only. Changes save automatically. Sections left empty are left out of the PDF.'}
      </p>
      {content.kind === 'v2' ? (
        <V2Insights content={content} update={update as Update<V2Content>} model={model} disabled={disabled} />
      ) : (
        <V1Insights content={content} update={update as Update<V1Content>} model={model} disabled={disabled} />
      )}
    </div>
  );
}

function V2Insights({
  content,
  update,
  model,
  disabled,
}: {
  content: V2Content;
  update: Update<V2Content>;
  model: ReportModel;
  disabled: boolean;
}) {
  const set =
    <K extends keyof V2Content>(k: K) =>
    (v: V2Content[K]) =>
      update((c) => ({ ...c, [k]: v }));
  const [removing, setRemoving] = useState<AdditionalNote | null>(null);

  const setNote = (id: string, patch: Partial<AdditionalNote>) =>
    update((c) => ({ ...c, additionalNotes: c.additionalNotes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
  const removeNote = (id: string) => update((c) => ({ ...c, additionalNotes: c.additionalNotes.filter((n) => n.id !== id) }));
  const addNote = () => {
    const id = `note-${crypto.randomUUID().slice(0, 8)}`;
    update((c) => ({ ...c, additionalNotes: [...c.additionalNotes, { id, heading: '', body: [] }] }));
    requestAnimationFrame(() => document.getElementById(`${id}-heading`)?.focus());
  };

  return (
    <>
      <RichSection
        id="ins-summary"
        title="Overall summary"
        hint="Opens the report, above the cards."
        value={content.overallSummary}
        onChange={set('overallSummary')}
        disabled={disabled}
        placeholder="How the period went, in two or three sentences…"
      />
      <ComparisonNote value={content.comparisonNote} onChange={set('comparisonNote')} model={model} disabled={disabled} />
      <RichSection
        id="ins-review"
        title="Performance Review"
        value={content.performanceReview}
        onChange={set('performanceReview')}
        disabled={disabled}
        placeholder="What moved and why…"
      />
      <RichSection
        id="ins-areas"
        title="Areas to Address"
        value={content.areasToAddress}
        onChange={set('areasToAddress')}
        disabled={disabled}
        placeholder="What needs attention…"
      />
      <RichSection
        id="ins-highlights"
        title="Key highlights"
        value={content.keyHighlights}
        onChange={set('keyHighlights')}
        disabled={disabled}
        placeholder="Wins worth calling out…"
      />

      <Section
        id="ins-notes"
        title="Additional notes"
        hint="Optional groups, each with its own heading. Printed in this order."
        actions={
          !disabled ? (
            <Button type="button" variant="outline" size="sm" onClick={addNote}>
              <Plus />
              Add group
            </Button>
          ) : null
        }
      >
        {content.additionalNotes.length === 0 ? (
          <p className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground">
            {disabled ? 'No additional notes.' : 'No groups. Add one for anything that does not fit the sections above.'}
          </p>
        ) : (
          <ol className="grid gap-3">
            {content.additionalNotes.map((n, i) => (
              <li key={n.id} className="grid gap-2 rounded-md border bg-chrome/50 p-3">
                <div className="flex items-end gap-2">
                  <div className="grid min-w-0 flex-1 gap-1">
                    <Label htmlFor={`${n.id}-heading`} className="text-xs text-muted-foreground">
                      Group {i + 1} heading
                    </Label>
                    <Input
                      id={`${n.id}-heading`}
                      name={`note-heading-${i + 1}`}
                      autoComplete="off"
                      value={n.heading}
                      disabled={disabled}
                      placeholder="Inventory, Pricing, Listing quality…"
                      onChange={(e) => setNote(n.id, { heading: e.target.value })}
                    />
                  </div>
                  {!disabled ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove group ${n.heading.trim() || i + 1}`}
                      title="Remove group"
                      className="hover:bg-destructive-soft hover:text-destructive"
                      onClick={() => (n.heading.trim() || !isRichTextEmpty(n.body) ? setRemoving(n) : removeNote(n.id))}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </div>
                <span id={`${n.id}-label`} className="sr-only">
                  Group {i + 1} text
                </span>
                <RichTextEditor
                  id={`${n.id}-body`}
                  value={n.body}
                  onChange={(body) => setNote(n.id, { body })}
                  disabled={disabled}
                  labelledBy={`${n.id}-label`}
                  placeholder="Notes for this group…"
                  minRows={2}
                />
              </li>
            ))}
          </ol>
        )}
      </Section>

      <RichSection
        id="ins-assessment"
        title="Overall Assessment"
        value={content.overallAssessment}
        onChange={set('overallAssessment')}
        disabled={disabled}
        placeholder="The verdict on this period…"
      />
      <RichSection
        id="ins-focus"
        title="Immediate Focus Moving Forward"
        value={content.immediateFocus}
        onChange={set('immediateFocus')}
        disabled={disabled}
        placeholder="Next steps for the coming period…"
      />

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the group {removing?.heading.trim() ? `"${removing.heading.trim()}"` : ''}?</AlertDialogTitle>
            <AlertDialogDescription>Its heading and text are removed from this report.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (removing) removeNote(removing.id);
                setRemoving(null);
              }}
            >
              Remove group
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
