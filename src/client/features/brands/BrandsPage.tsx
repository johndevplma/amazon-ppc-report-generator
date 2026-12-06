import type { Brand } from '@shared/api-types';
import { formatInt } from '@shared/format';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DataTable, LoadError, MessageRow, SkeletonRows, plural, qk } from '@/features/catalog/shared';
import { SyncedNote } from '@/features/sync/parts';
import { api } from '@/lib/api';

const COLS = 2;

export default function BrandsPage() {
  const brands = useQuery({ queryKey: qk.brands, queryFn: () => api.get<{ items: Brand[] }>('/brands') });
  const items = brands.data?.items;

  return (
    <>
      <PageHeader
        title="Brands"
        description={
          <>
            Every ASIN in the catalog belongs to one brand, as named in the sheet. Brand reports group ASINs by brand.
            <SyncedNote className="mt-1.5" />
          </>
        }
      />
      <DataTable label="Brands" className="max-w-2xl">
        <TableHeader>
          <TableRow>
            <TableHead className="w-full pl-3">Name</TableHead>
            <TableHead className="pr-3 text-right">ASINs</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody aria-busy={brands.isPending}>
          {brands.isPending ? (
            <SkeletonRows cols={COLS} rows={6} />
          ) : !items ? (
            <LoadError cols={COLS} what="brands" onRetry={() => void brands.refetch()} />
          ) : items.length === 0 ? (
            <MessageRow cols={COLS}>
              <span>No brands yet. Brands come from the sheet: sync it to bring them in.</span>
              <Button size="sm" variant="outline" asChild>
                <Link to="/sync">Go to Sheet sync</Link>
              </Button>
            </MessageRow>
          ) : (
            items.map((b) => (
              <TableRow key={b.id}>
                <TableCell className="max-w-0 py-2 pl-3 font-medium">
                  <span className="block truncate" title={b.name}>
                    {b.name}
                  </span>
                </TableCell>
                <TableCell className="py-2 pr-3 text-right tabular-nums">
                  {b.asinCount > 0 ? (
                    <Link
                      to={`/catalog?brandId=${b.id}`}
                      className="rounded-sm text-primary underline-offset-2 hover:underline"
                      aria-label={`${plural(b.asinCount, 'ASIN')} of ${b.name} in the catalog`}
                    >
                      {formatInt(b.asinCount)}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </DataTable>
      {items && items.length > 0 ? <p className="mt-2 text-xs text-muted-foreground">{plural(items.length, 'brand')}</p> : null}
    </>
  );
}
