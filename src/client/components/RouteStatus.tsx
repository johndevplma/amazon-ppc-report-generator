import { Link, useLocation } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { useDocumentTitle } from '@/lib/document-title';

/** Shown in place of a page the signed-in role can't open. The server enforces the same rule. */
export function NoAccess({ area }: { area: string }) {
  useDocumentTitle('No access');
  return (
    <PageHeader
      title={`You don’t have access to ${area}`}
      description={`${area} is limited to admins. Ask an admin if you need it.`}
      actions={
        <Button asChild variant="outline">
          <Link to="/listings">Go to Campaign Listings</Link>
        </Button>
      }
    />
  );
}

/** Unknown path inside the app. */
export function NotFound() {
  useDocumentTitle('Page not found');
  const { pathname } = useLocation();
  return (
    <PageHeader
      title="Page not found"
      description={
        <>
          Nothing lives at <span className="font-medium break-all text-foreground">{pathname}</span>. Check the address, or
          pick a page from the sidebar.
        </>
      }
      actions={
        <Button asChild variant="outline">
          <Link to="/listings">Go to Campaign Listings</Link>
        </Button>
      }
    />
  );
}
