import { useEffect } from 'react';

export const APP_NAME = 'PPC Report Generator';

/** "Campaign Listings · PPC Report Generator"; just the app name without a page. */
export function documentTitle(page?: string | null): string {
  const p = page?.trim();
  return p ? `${p} · ${APP_NAME}` : APP_NAME;
}

export interface TitleEntry {
  id: number;
  title: string;
  /** Route defaults use 0; a page's own (often more specific) title uses 1 and wins. */
  priority: number;
}

/** The entry that names the tab: highest priority, then the most recently mounted. */
export function pickTitle(entries: readonly TitleEntry[]): string | undefined {
  let best: TitleEntry | undefined;
  for (const e of entries) {
    if (!best || e.priority > best.priority || (e.priority === best.priority && e.id > best.id)) best = e;
  }
  return best?.title;
}

let entries: TitleEntry[] = [];
let seq = 0;
const apply = () => {
  document.title = documentTitle(pickTitle(entries));
};

/**
 * Name the browser tab while the calling component is mounted, e.g. `useDocumentTitle('Campaign Listings')`.
 * Pages can call it with a specific title ("Report · Acme, March 2026"); App.tsx registers a route default at
 * priority 0, so the page's own title wins whatever order the effects run in.
 */
export function useDocumentTitle(title: string | null | undefined, priority = 1) {
  useEffect(() => {
    if (!title) return;
    const entry = { id: ++seq, title, priority };
    entries = [...entries, entry];
    apply();
    return () => {
      entries = entries.filter((e) => e !== entry);
      apply();
    };
  }, [title, priority]);
}
