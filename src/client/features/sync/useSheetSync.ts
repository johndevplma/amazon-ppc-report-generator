/**
 * The sheet sync flow, shared by the Sheet sync page and the new-report gate:
 * get grids (Google via the Worker, or an uploaded .xlsx read here) -> parseSheet (in the browser) -> errors block,
 * else preview (server diff, writes nothing) -> confirm when stores / campaign types change -> apply -> summary.
 * A 409 `stale` on apply (another sync landed after the preview) re-runs the preview with the same snapshot.
 * A preview with no changes at all skips apply: the last sync already matches the sheet (no empty sync rows).
 * Leaving the screen drops the run: no phase change or callback after unmount (a request in flight still lands).
 */
import { parseSheet } from '@shared/sheet-sync';
import type {
  SheetGrids,
  SheetIssue,
  SheetSnapshot,
  SheetSyncPreview,
  SheetSyncRecord,
  SheetSyncSource,
} from '@shared/sheet-sync/types';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/lib/api';
import { syncApi, SYNCED_QUERY_KEYS } from './api';
import { readSheetFile, SheetReadError } from './read-xlsx';

export type SyncInput = { source: 'google' } | { source: 'upload'; file: File };

interface Ctx {
  snapshot: SheetSnapshot;
  source: SheetSyncSource;
  filename: string | null;
  warnings: string[];
}

export type SyncPhase =
  | { kind: 'idle' }
  /** Fetching from Google or reading the file, then parsing. */
  | { kind: 'reading'; source: SheetSyncSource; filename: string | null }
  /** Server preview (diff) in flight. */
  | { kind: 'checking'; ctx: Ctx }
  /** The sheet has blocking problems. */
  | { kind: 'invalid'; source: SheetSyncSource; filename: string | null; errors: SheetIssue[]; warnings: string[] }
  /** Stores or campaign types change: waiting for the user. `restarted` = another sync landed meanwhile. */
  | { kind: 'confirm'; ctx: Ctx; preview: SheetSyncPreview; restarted: boolean }
  | { kind: 'applying'; ctx: Ctx; preview: SheetSyncPreview }
  | { kind: 'done'; ctx: Ctx; sync: SheetSyncRecord }
  /** The app already matches the sheet: nothing applied, the last sync stands. */
  | { kind: 'unchanged'; ctx: Ctx }
  /** Could not read / fetch / reach the server. `code` is the API error code when there is one. */
  | { kind: 'failed'; source: SheetSyncSource; message: string; code: string | null };

export interface UseSheetSyncOptions {
  /**
   * Called once the sync is applied (after the caches are refreshed), or with null when the sheet had no changes and
   * nothing was applied (the last sync stands).
   */
  onApplied?: (sync: SheetSyncRecord | null) => void;
}

/** The preview changes nothing: every count is 0 and nothing needs confirming. */
export function isNoChange(preview: SheetSyncPreview): boolean {
  return !preview.needsConfirmation && Object.values(preview.counts).every((n) => n === 0);
}

export function isBusy(p: SyncPhase): boolean {
  return p.kind === 'reading' || p.kind === 'checking' || p.kind === 'applying';
}

/** Human label of a busy phase ("Reading the sheet…"). */
export function busyLabel(p: SyncPhase): string | null {
  if (p.kind === 'reading') return p.source === 'google' ? 'Reading the sheet…' : 'Reading the file…';
  if (p.kind === 'checking') return 'Comparing with the app…';
  if (p.kind === 'applying') return 'Saving the sync…';
  return null;
}

export function useSheetSync({ onApplied }: UseSheetSyncOptions = {}) {
  const qc = useQueryClient();
  const [phase, setPhaseState] = useState<SyncPhase>({ kind: 'idle' });
  const phaseRef = useRef<SyncPhase>(phase);
  const setPhase = useCallback((p: SyncPhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  /** Each run gets an id; results of an abandoned run (cancel, new run) are dropped. */
  const runId = useRef(0);
  const onAppliedRef = useRef(onApplied);
  useEffect(() => {
    onAppliedRef.current = onApplied;
  });
  // Unmount: every run in flight becomes stale, so none of them sets state or calls onApplied.
  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  const request = (ctx: Ctx) => ({ snapshot: ctx.snapshot, source: ctx.source, filename: ctx.filename });

  const apply = useCallback(
    async (id: number, ctx: Ctx, firstPreview: SheetSyncPreview, confirmed: boolean): Promise<void> => {
      let preview = firstPreview;
      for (let attempt = 0; ; attempt++) {
        setPhase({ kind: 'applying', ctx, preview });
        try {
          const res = await syncApi.apply({ ...request(ctx), token: preview.token, confirmed });
          if (id !== runId.current) return;
          await Promise.all(SYNCED_QUERY_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey: [...queryKey] })));
          if (id !== runId.current) return;
          setPhase({ kind: 'done', ctx, sync: res.sync });
          onAppliedRef.current?.(res.sync);
          return;
        } catch (e) {
          if (id !== runId.current) return;
          if (!(e instanceof ApiError && e.status === 409 && e.code === 'stale' && attempt < 2)) {
            setPhase({ kind: 'failed', source: ctx.source, message: errorMessage(e), code: codeOf(e) });
            return;
          }
        }
        // 409 stale: another sync was applied since the preview. Diff again against the new state.
        try {
          setPhase({ kind: 'checking', ctx });
          preview = await syncApi.preview(request(ctx));
        } catch (e) {
          if (id === runId.current) setPhase({ kind: 'failed', source: ctx.source, message: errorMessage(e), code: codeOf(e) });
          return;
        }
        if (id !== runId.current) return;
        if (isNoChange(preview)) {
          setPhase({ kind: 'unchanged', ctx });
          onAppliedRef.current?.(null);
          return;
        }
        if (preview.needsConfirmation) {
          // The store / type lists may differ now: the user confirms them again.
          setPhase({ kind: 'confirm', ctx, preview, restarted: true });
          return;
        }
      }
    },
    [qc, setPhase],
  );

  const run = useCallback(
    async (input: SyncInput) => {
      const id = ++runId.current;
      const filename = input.source === 'upload' ? input.file.name : null;
      setPhase({ kind: 'reading', source: input.source, filename });
      let grids: SheetGrids;
      try {
        grids = input.source === 'google' ? (await syncApi.fetch()).grids : await readSheetFile(input.file);
      } catch (e) {
        if (id === runId.current) setPhase({ kind: 'failed', source: input.source, message: readMessage(e), code: codeOf(e) });
        return;
      }
      if (id !== runId.current) return;
      const parsed = parseSheet(grids);
      if (!parsed.ok) {
        setPhase({ kind: 'invalid', source: input.source, filename, errors: parsed.errors, warnings: parsed.warnings });
        return;
      }
      const ctx: Ctx = { snapshot: parsed.snapshot, source: input.source, filename, warnings: parsed.warnings };
      setPhase({ kind: 'checking', ctx });
      let preview: SheetSyncPreview;
      try {
        preview = await syncApi.preview(request(ctx));
      } catch (e) {
        if (id === runId.current) setPhase({ kind: 'failed', source: input.source, message: errorMessage(e), code: codeOf(e) });
        return;
      }
      if (id !== runId.current) return;
      if (isNoChange(preview)) {
        setPhase({ kind: 'unchanged', ctx });
        onAppliedRef.current?.(null);
      } else if (preview.needsConfirmation) setPhase({ kind: 'confirm', ctx, preview, restarted: false });
      else await apply(id, ctx, preview, false);
    },
    [apply, setPhase],
  );

  /** Apply after the user confirmed the store / campaign-type changes. */
  const confirm = useCallback(() => {
    const p = phaseRef.current;
    if (p.kind === 'confirm') void apply(runId.current, p.ctx, p.preview, true);
  }, [apply]);

  /** Drop the current run (closing the confirmation applies nothing). */
  const reset = useCallback(() => {
    runId.current++;
    setPhase({ kind: 'idle' });
  }, [setPhase]);

  return { phase, run, confirm, reset, busy: isBusy(phase) };
}

function codeOf(e: unknown): string | null {
  return e instanceof ApiError ? e.code : null;
}

function readMessage(e: unknown): string {
  if (e instanceof SheetReadError) return e.message;
  return errorMessage(e);
}
