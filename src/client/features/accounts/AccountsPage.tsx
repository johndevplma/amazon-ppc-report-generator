import type { Account } from '@shared/api-types';
import { formatDate, formatInt } from '@shared/format';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataTable, InactiveMark, LoadError, MessageRow, SkeletonRows, plural, qk } from '@/features/catalog/shared';
import { SyncedNote } from '@/features/sync/parts';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

const COLS = 4;

export default function AccountsPage() {
  const accounts = useQuery({ queryKey: qk.accounts, queryFn: () => api.get<{ items: Account[] }>('/accounts') });
  // Active stores first (by name), then the ones that left the sheet.
  const items = useMemo(() => {
    const list = accounts.data?.items;
    if (!list) return undefined;
    return [...list].sort((a, b) => Number(!!a.inactiveAt) - Number(!!b.inactiveAt) || a.name.localeCompare(b.name));
  }, [accounts.data]);
  const inactive = items?.filter((a) => a.inactiveAt).length ?? 0;

  return (
    <>
      <PageHeader
        title="Accounts"
        description={
          <>
            Client stores, from the Account column of the sheet. Imports are matched per store; a store that leaves the sheet
            becomes inactive and keeps its imports and reports.
            <SyncedNote className="mt-1.5" />
          </>
        }
      />
      <DataTable label="Accounts" className="max-w-3xl">
        <TableHeader>
          <TableRow>
            <TableHead className="w-full pl-3">Name</TableHead>
            <TableHead>Marketplace</TableHead>
            <TableHead className="text-right">Campaign listings</TableHead>
            <TableHead className="pr-3">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={accounts.isPending}>
          {accounts.isPending ? (
            <SkeletonRows cols={COLS} rows={8} />
          ) : !items ? (
            <LoadError cols={COLS} what="accounts" onRetry={() => void accounts.refetch()} />
          ) : items.length === 0 ? (
            <MessageRow cols={COLS}>
              <span>No stores yet. Stores come from the sheet: sync it to bring them in.</span>
              <Button size="sm" variant="outline" asChild>
                <Link to="/sync">Go to Sheet sync</Link>
              </Button>
            </MessageRow>
          ) : (
            items.map((a) => (
              <TableRow key={a.id} className={cn(a.inactiveAt && 'text-muted-foreground')}>
                <TableCell className={cn('max-w-0 py-2 pl-3 font-medium', !a.inactiveAt && 'text-foreground')}>
                  <span className="block truncate" title={a.name}>
                    {a.name}
                  </span>
                </TableCell>
                <TableCell className="py-2 text-muted-foreground">{a.marketplace}</TableCell>
                <TableCell className="py-2 text-right tabular-nums">{formatInt(a.listingCount)}</TableCell>
                <TableCell className="py-2 pr-3 whitespace-nowrap">
                  {a.inactiveAt ? (
                    <span className="inline-flex items-center gap-1.5">
                      <InactiveMark />
                      <span className="text-xs tabular-nums">since {formatDate(a.inactiveAt.slice(0, 10))}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-success">Active</span>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </DataTable>
      {items && items.length > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {plural(items.length, 'store')}
          {inactive ? ` · ${formatInt(inactive)} inactive (no longer in the sheet; not offered for new uploads or store reports)` : ''}
        </p>
      ) : null}
    </>
  );
}
