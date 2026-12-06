import { createContext, lazy, Suspense, useContext, useState } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { NoAccess, NotFound } from '@/components/RouteStatus';
import { Skeleton } from '@/components/ui/skeleton';
import { LoginPage } from '@/features/auth/LoginPage';
import { AuthProvider, canManageUsers, useMe, useMeQuery, useSessionExpiry, type Me } from '@/lib/auth';
import { useDocumentTitle } from '@/lib/document-title';

// Route-level code splitting keeps SheetJS / react-pdf out of the first load.
const ListingsPage = lazy(() => import('@/features/listings/ListingsPage'));
const DeletedListingsPage = lazy(() => import('@/features/listings/DeletedListingsPage'));
const CatalogPage = lazy(() => import('@/features/catalog/CatalogPage'));
const AccountsPage = lazy(() => import('@/features/accounts/AccountsPage'));
const BrandsPage = lazy(() => import('@/features/brands/BrandsPage'));
const UsersPage = lazy(() => import('@/features/users/UsersPage'));
const PeriodsPage = lazy(() => import('@/features/periods/PeriodsPage'));
const PeriodPage = lazy(() => import('@/features/periods/PeriodPage'));
const ReportsPage = lazy(() => import('@/features/reports/ReportsPage'));
const NewReportPage = lazy(() => import('@/features/reports/NewReportPage'));
const ReportPage = lazy(() => import('@/features/reports/ReportPage'));
const HistoryPage = lazy(() => import('@/features/history/HistoryPage'));
const SyncPage = lazy(() => import('@/features/sync/SyncPage'));

function PageFallback() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-3">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-80" />
      <Skeleton className="mt-6 h-64 w-full" />
    </div>
  );
}

/** Route-level tab title (priority 0): a page that calls `useDocumentTitle` itself overrides it. */
function RouteTitle({ title }: { title: string }) {
  useDocumentTitle(title, 0);
  return null;
}

const page = (title: string, el: React.ReactNode) => (
  <>
    <RouteTitle title={title} />
    <Suspense fallback={<PageFallback />}>{el}</Suspense>
  </>
);

function RequireUserAdmin({ children }: { children: React.ReactNode }) {
  const me = useMe();
  return canManageUsers(me) ? children : <NoAccess area="Users" />;
}

const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/listings" replace /> },
      { path: 'listings', element: page('Campaign Listings', <ListingsPage />) },
      { path: 'listings/deleted', element: page('Deleted campaign listings', <DeletedListingsPage />) },
      { path: 'catalog', element: page('ASIN catalog', <CatalogPage />) },
      { path: 'accounts', element: page('Accounts', <AccountsPage />) },
      { path: 'brands', element: page('Brands', <BrandsPage />) },
      { path: 'sync', element: page('Sheet sync', <SyncPage />) },
      { path: 'users', element: page('Users', <RequireUserAdmin><UsersPage /></RequireUserAdmin>) },
      { path: 'periods', element: page('Imports', <PeriodsPage />) },
      { path: 'periods/:id', element: page('Import', <PeriodPage />) },
      { path: 'reports', element: page('Reports', <ReportsPage />) },
      { path: 'reports/new', element: page('New report', <NewReportPage />) },
      { path: 'reports/:id', element: page('Report', <ReportPage />) },
      { path: 'history', element: page('History', <HistoryPage />) },
      // Signed in already: the login URL (e.g. a bookmark) goes to the app.
      { path: 'login', element: <Navigate to="/listings" replace /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

/** Why the login page is showing, when it isn't a plain first visit (e.g. the session expired). */
const LoginNotice = createContext<string | null>(null);
function LoginRoute() {
  useDocumentTitle('Sign in');
  return <LoginPage notice={useContext(LoginNotice)} />;
}
const loginRouter = createBrowserRouter([{ path: '*', element: <LoginRoute /> }]);

export function App() {
  const me = useMeQuery();
  const [notice, setNotice] = useSessionExpiry();
  // A new sign-in clears the "session ended" notice (state adjusted during render, not in an effect).
  const [prevMe, setPrevMe] = useState<Me | null | undefined>(me.data);
  if (prevMe !== me.data) {
    setPrevMe(me.data);
    if (me.data) setNotice(null);
  }
  if (me.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-sm text-muted-foreground" aria-live="polite">
        Loading…
      </div>
    );
  }
  if (me.isError) {
    return (
      <div role="alert" className="grid min-h-dvh place-items-center text-sm text-destructive">
        Could not reach the server. Reload the page to try again.
      </div>
    );
  }
  if (!me.data) {
    return (
      <LoginNotice value={notice}>
        <RouterProvider router={loginRouter} />
      </LoginNotice>
    );
  }
  return (
    <AuthProvider me={me.data}>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
