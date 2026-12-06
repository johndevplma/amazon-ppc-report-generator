import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { endSession, type Me } from '@/lib/auth';
import { documentTitle, pickTitle } from '@/lib/document-title';

const maria: Me = { id: 2, email: 'maria@example.test', name: 'Maria Santos', role: 'user' };

describe('endSession', () => {
  it('tells the mounted ["me"] observer the user is gone (the sign-out bug: clear() left it on the old user)', () => {
    const qc = new QueryClient();
    qc.setQueryData(['me'], maria);
    const observer = new QueryObserver<Me | null>(qc, { queryKey: ['me'], enabled: false });
    const seen: (Me | null | undefined)[] = [];
    const unsubscribe = observer.subscribe((r) => seen.push(r.data));

    endSession(qc);

    expect(seen.at(-1)).toBeNull();
    expect(observer.getCurrentResult().data).toBeNull();
    unsubscribe();
  });

  it('drops every other cached response and pending mutation', () => {
    const qc = new QueryClient();
    qc.setQueryData(['me'], maria);
    qc.setQueryData(['listings', 'active'], [{ id: 1, asin: 'B0TEST0001' }]);
    qc.setQueryData(['users'], [maria]);
    new MutationObserver(qc, { mutationFn: () => new Promise(() => {}) }).mutate().catch(() => {});
    expect(qc.getMutationCache().getAll()).toHaveLength(1);

    endSession(qc);

    expect(qc.getQueryCache().getAll().map((q) => q.queryKey)).toEqual([['me']]);
    expect(qc.getQueryData(['me'])).toBeNull();
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
  });
});

describe('document title', () => {
  it('formats page · app, and the bare app name without a page', () => {
    expect(documentTitle('Campaign Listings')).toBe('Campaign Listings · PPC Report Generator');
    expect(documentTitle('  ')).toBe('PPC Report Generator');
    expect(documentTitle(undefined)).toBe('PPC Report Generator');
  });

  it("lets a page's own title beat the route default, whichever mounted first", () => {
    const route = { id: 2, title: 'Reports', priority: 0 };
    const page = { id: 1, title: 'Report · Acme, March 2026', priority: 1 };
    expect(pickTitle([route, page])).toBe('Report · Acme, March 2026');
    expect(pickTitle([page, route])).toBe('Report · Acme, March 2026');
  });

  it('uses the most recent entry among equals, and nothing when empty', () => {
    expect(pickTitle([{ id: 1, title: 'Listings', priority: 0 }, { id: 3, title: 'History', priority: 0 }])).toBe('History');
    expect(pickTitle([])).toBeUndefined();
  });
});
