/**
 * Debounced autosave of report content (PUT /api/reports/:id/content with expectedUpdatedAt).
 *
 * - `schedule(content)` after every edit: saves ~800 ms after the last change. One request at a time; edits
 *   made while a save is in flight are saved right after it.
 * - 409 `stale` (another tab or person saved): stops saving until the user reloads or overwrites.
 * - 409 `locked` (finalized meanwhile): stops for good; `onLocked` lets the screen refetch.
 * - Any other failure: status 'error' until `retry()` (or the next edit).
 * - `flush()` saves immediately and resolves true when everything is saved.
 */
import type { ReportContent } from '@shared/reports';
import type { ReportResponse } from '@shared/reports-api';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { reportKeys, reportsApi } from './api';

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error' | 'stale' | 'locked' | 'too_large';

export const AUTOSAVE_DELAY_MS = 800;

export function useAutosave(reportId: number, initialUpdatedAt: string, onLocked?: () => void) {
  const qc = useQueryClient();
  const [status, setStatusState] = useState<SaveStatus>('saved');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const statusRef = useRef<SaveStatus>('saved');
  const updatedAt = useRef(initialUpdatedAt);
  const latest = useRef<ReportContent | null>(null);
  /** The content object last written successfully. */
  const saved = useRef<ReportContent | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const onLockedRef = useRef(onLocked);
  useEffect(() => {
    onLockedRef.current = onLocked;
  }, [onLocked]);

  const setStatus = useCallback((s: SaveStatus) => {
    statusRef.current = s;
    setStatusState(s);
  }, []);

  const blocked = () => statusRef.current === 'stale' || statusRef.current === 'locked';
  /** Self-reference for the re-save after a request settles (a callback cannot name itself before it exists). */
  const runRef = useRef<(force?: boolean) => Promise<void>>(() => Promise.resolve());

  const run = useCallback(
    (force = false): Promise<void> => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      if (inFlight.current) {
        // Save again once the current request settles (it picks up the latest content).
        return inFlight.current.then(() => (latest.current !== saved.current && !blocked() ? runRef.current(force) : undefined));
      }
      const snapshot = latest.current;
      if (!snapshot || snapshot === saved.current || (blocked() && !force)) return Promise.resolve();
      setStatus('saving');
      const p = reportsApi
        .saveContent(reportId, force ? { content: snapshot } : { content: snapshot, expectedUpdatedAt: updatedAt.current })
        .then((res) => {
          updatedAt.current = res.updatedAt;
          saved.current = snapshot;
          setSavedAt(new Date().toISOString());
          qc.setQueryData<ReportResponse>(reportKeys.detail(reportId), (old) =>
            old ? { ...old, content: snapshot, report: { ...old.report, updatedAt: res.updatedAt } } : old,
          );
          setStatus(latest.current === snapshot ? 'saved' : 'pending');
        })
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 409 && e.code === 'stale') setStatus('stale');
          else if (e instanceof ApiError && e.status === 409 && e.code === 'locked') {
            setStatus('locked');
            onLockedRef.current?.();
          } else if (e instanceof ApiError && e.status === 413) setStatus('too_large');
          else setStatus('error');
        })
        .finally(() => {
          inFlight.current = null;
        });
      inFlight.current = p;
      return p.then(() => {
        if (latest.current !== saved.current && statusRef.current === 'pending' && !timer.current) {
          timer.current = setTimeout(() => void runRef.current(), AUTOSAVE_DELAY_MS);
        }
      });
    },
    [qc, reportId, setStatus],
  );
  useEffect(() => {
    runRef.current = run;
  }, [run]);

  const schedule = useCallback(
    (content: ReportContent) => {
      latest.current = content;
      if (blocked()) return;
      setStatus(inFlight.current ? 'saving' : 'pending');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void run(), AUTOSAVE_DELAY_MS);
    },
    [run, setStatus],
  );

  /** Save now; true when nothing is left unsaved. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (!blocked() && latest.current && latest.current !== saved.current) {
      await run();
      // A second pass covers edits made during the first request.
      if (latest.current !== saved.current && !blocked() && statusRef.current !== 'error') await run();
    } else if (inFlight.current) {
      await inFlight.current;
    }
    return latest.current === null || latest.current === saved.current;
  }, [run]);

  /** Last-write-wins save after a stale conflict ("Keep my version"). */
  const overwrite = useCallback(() => {
    setStatus('pending');
    return run(true);
  }, [run, setStatus]);

  /** Forget local edits (after reloading the server version). */
  const reset = useCallback(
    (serverUpdatedAt: string) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      updatedAt.current = serverUpdatedAt;
      latest.current = null;
      saved.current = null;
      setStatus('saved');
    },
    [setStatus],
  );

  // Leaving the screen with a pending debounce: save right away instead of dropping the edit.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        void run();
      }
    },
    [run],
  );

  const retry = useCallback(() => void run(), [run]);
  const dirty = status === 'pending' || status === 'saving' || status === 'error' || status === 'stale' || status === 'too_large';

  return { status, savedAt, dirty, schedule, flush, retry, overwrite, reset };
}
