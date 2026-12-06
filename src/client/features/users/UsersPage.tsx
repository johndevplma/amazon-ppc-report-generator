import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, formatTimestamp } from '@shared/format';
import { MoreHorizontal, Plus, RotateCcw } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useMe, type Me } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { canManage, ROLE_LABEL, type UserAdminRow } from './types';

const USERS_KEY = ['users'] as const;

type PendingAction =
  | { kind: 'deactivate'; user: UserAdminRow }
  | { kind: 'reactivate'; user: UserAdminRow }
  | { kind: 'role'; user: UserAdminRow; role: 'admin' | 'user' };

const displayName = (u: Pick<UserAdminRow, 'name' | 'email'>) => u.name ?? u.email;

export default function UsersPage() {
  const me = useMe();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const users = useQuery({ queryKey: USERS_KEY, queryFn: () => api.get<{ items: UserAdminRow[] }>('/users') });

  const activeCount = users.data?.items.filter((u) => u.active).length;

  return (
    <>
      <PageHeader
        title="Users"
        description={
          me.role === 'sysad'
            ? 'Who can sign in with Google. Add people by email; deactivating someone signs them out everywhere at once.'
            : 'Who can sign in with Google. You can add and deactivate users; the sysad manages admins.'
        }
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus />
            Add user
          </Button>
        }
      />

      {users.isError ? (
        <div role="alert" className="flex items-center justify-between gap-4 rounded-md border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive">
          <span>Could not load users: {errorMessage(users.error)}</span>
          <Button variant="outline" size="sm" onClick={() => users.refetch()}>
            <RotateCcw />
            Try again
          </Button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table className="min-w-[760px] table-fixed tabular-nums">
            <TableHeader className="bg-chrome">
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[25%] pl-4">Name</TableHead>
                <TableHead className="w-[31%]">Email</TableHead>
                <TableHead className="w-[84px]">Role</TableHead>
                <TableHead className="w-[176px]">Status</TableHead>
                <TableHead className="w-[150px]">Last sign-in</TableHead>
                <TableHead className="w-14 pr-4">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.isPending
                ? Array.from({ length: 5 }, (_, i) => (
                    <TableRow key={i} className="hover:bg-transparent">
                      <TableCell className="pl-4" colSpan={6}>
                        <Skeleton className="h-5 w-full" />
                      </TableCell>
                    </TableRow>
                  ))
                : users.data.items.map((u) => <UserRow key={u.id} user={u} me={me} onAction={setPending} />)}
              {users.isPending ? (
                <TableRow className="sr-only">
                  <TableCell aria-live="polite">Loading…</TableCell>
                </TableRow>
              ) : null}
              {users.data?.items.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                    No users yet. Add the first person by their Google email.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        {activeCount !== undefined ? `${activeCount} active of ${users.data!.items.length}. ` : null}
        The sysad is assigned only with the sysad script (<code className="font-mono text-2xs">npm run sysad</code>), never in the app.
      </p>

      <AddUserDialog open={adding} onOpenChange={setAdding} me={me} />
      <ConfirmDialog action={pending} onDone={() => setPending(null)} />
    </>
  );
}

function RoleBadge({ role }: { role: UserAdminRow['role'] }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-full px-2 text-xs font-medium',
        role === 'sysad' && 'bg-info-soft text-accent-foreground ring-1 ring-primary/25',
        role === 'admin' && 'bg-info-soft text-accent-foreground',
        role === 'user' && 'bg-secondary text-muted-foreground',
      )}
    >
      {ROLE_LABEL[role]}
    </span>
  );
}

function UserRow({ user: u, me, onAction }: { user: UserAdminRow; me: Me; onAction: (a: PendingAction) => void }) {
  const isMe = u.id === me.id;
  const manageable = canManage(me, u);
  const canChangeRole = me.role === 'sysad' && manageable && u.active;
  return (
    <TableRow className={cn('h-10', !u.active && 'text-muted-foreground')}>
      <TableCell className="max-w-0 pl-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('truncate', u.active && 'font-medium')} title={u.name ?? undefined}>
            {u.name ?? '-'}
          </span>
          {isMe ? <span className="shrink-0 text-xs text-muted-foreground">(you)</span> : null}
        </div>
      </TableCell>
      <TableCell className="max-w-0">
        <span className="block truncate" title={u.email}>
          {u.email}
        </span>
      </TableCell>
      <TableCell>
        <RoleBadge role={u.role} />
      </TableCell>
      <TableCell>
        {u.active ? (
          <span className="inline-flex items-center gap-1.5 text-sm">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            Active
          </span>
        ) : (
          <span className="text-sm" title={u.deactivatedAt ? `Deactivated ${formatTimestamp(u.deactivatedAt)}` : undefined}>
            Deactivated{u.deactivatedAt ? <span className="text-xs"> {formatDate(u.deactivatedAt)}</span> : null}
          </span>
        )}
      </TableCell>
      <TableCell className="text-sm">
        <span title={u.lastLoginAt ?? undefined}>{formatTimestamp(u.lastLoginAt)}</span>
      </TableCell>
      <TableCell className="py-1 pr-4 text-right">
        {manageable ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${displayName(u)}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {canChangeRole ? (
                <>
                  <DropdownMenuItem
                    onSelect={() => onAction({ kind: 'role', user: u, role: u.role === 'admin' ? 'user' : 'admin' })}
                  >
                    {u.role === 'admin' ? 'Change to user' : 'Make admin'}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {u.active ? (
                <DropdownMenuItem variant="destructive" onSelect={() => onAction({ kind: 'deactivate', user: u })}>
                  Deactivate
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => onAction({ kind: 'reactivate', user: u })}>Reactivate</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

// ---------------------------------------------------------------- add user

function AddUserDialog({ open, onOpenChange, me }: { open: boolean; onOpenChange: (o: boolean) => void; me: Me }) {
  const qc = useQueryClient();
  const id = useId();
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; name?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);

  // Start every opening from an empty form (resetting on close would flash an empty form during the exit animation).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setEmail('');
      setName('');
      setRole('user');
      setFieldErrors({});
      setFormError(null);
    }
  }

  const create = useMutation({
    mutationFn: () => api.post<UserAdminRow>('/users', { email, name: name.trim() || undefined, role }),
    onSuccess: async (u) => {
      await qc.invalidateQueries({ queryKey: USERS_KEY });
      void qc.invalidateQueries({ queryKey: ['user-options'] });
      toast.success(`${displayName(u)} can now sign in.`);
      onOpenChange(false);
    },
    onError: (e) => {
      const details = e instanceof ApiError ? (e.details as Record<string, string[] | undefined> | undefined) : undefined;
      const fe = { email: details?.email?.[0], name: details?.name?.[0] };
      if (e instanceof ApiError && e.status === 409) fe.email = 'This email is already on the allow-list.';
      setFieldErrors(fe);
      setFormError(fe.email || fe.name ? null : errorMessage(e));
      if (fe.email) emailRef.current?.focus();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!email.trim()) {
      setFieldErrors({ email: 'Enter the person’s Google email.' });
      emailRef.current?.focus();
      return;
    }
    setFieldErrors({});
    create.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && create.isPending) return;
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Add user</DialogTitle>
            <DialogDescription>
              They sign in with this Google account. Re-adding a deactivated email reactivates it.
            </DialogDescription>
          </DialogHeader>

          {formError ? (
            <p role="alert" className="rounded-md bg-destructive-soft px-3 py-2 text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-email`}>Google email</Label>
            <Input
              ref={emailRef}
              id={`${id}-email`}
              name="email"
              type="email"
              autoComplete="off"
              spellCheck={false}
              placeholder="name@company.com…"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? `${id}-email-error` : undefined}
              autoFocus
            />
            {fieldErrors.email ? (
              <p id={`${id}-email-error`} className="text-xs text-destructive">
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>
              Name <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id={`${id}-name`}
              name="name"
              autoComplete="off"
              placeholder="Full name…"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? `${id}-name-error` : `${id}-name-hint`}
            />
            {fieldErrors.name ? (
              <p id={`${id}-name-error`} className="text-xs text-destructive">
                {fieldErrors.name}
              </p>
            ) : (
              <p id={`${id}-name-hint`} className="text-xs text-muted-foreground">
                Left empty, their Google name is used at first sign-in.
              </p>
            )}
          </div>

          {me.role === 'sysad' ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-role`}>Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as 'user' | 'admin')} name="role">
                <SelectTrigger id={`${id}-role`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">User: everything except managing users</SelectItem>
                  <SelectItem value="admin">Admin: can also add and remove users</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? 'Adding…' : 'Add user'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- confirmations

function confirmCopy(a: PendingAction) {
  const who = displayName(a.user);
  switch (a.kind) {
    case 'deactivate':
      return {
        title: `Deactivate ${who}?`,
        body: `${a.user.email} is signed out everywhere right away and can no longer sign in. Their history stays. You can reactivate them later.`,
        cta: 'Deactivate',
        busy: 'Deactivating…',
        done: `${who} is deactivated and signed out.`,
        destructive: true,
      };
    case 'reactivate':
      return {
        title: `Reactivate ${who}?`,
        body: `${a.user.email} can sign in with Google again, with the role ${ROLE_LABEL[a.user.role]}.`,
        cta: 'Reactivate',
        busy: 'Reactivating…',
        done: `${who} can sign in again.`,
        destructive: false,
      };
    case 'role':
      return a.role === 'admin'
        ? {
            title: `Make ${who} an admin?`,
            body: 'Admins can add users and deactivate users. Only you can make or remove admins.',
            cta: 'Make admin',
            busy: 'Saving…',
            done: `${who} is now an admin.`,
            destructive: false,
          }
        : {
            title: `Change ${who} to user?`,
            body: `${who} will no longer be able to add or deactivate users. The change applies on their next request.`,
            cta: 'Change to user',
            busy: 'Saving…',
            done: `${who} is now a user.`,
            destructive: false,
          };
  }
}

function ConfirmDialog({ action, onDone }: { action: PendingAction | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (a: PendingAction) =>
      a.kind === 'role'
        ? api.patch<UserAdminRow>(`/users/${a.user.id}`, { role: a.role })
        : api.post<UserAdminRow>(`/users/${a.user.id}/${a.kind}`),
    onSuccess: async (_u, a) => {
      await qc.invalidateQueries({ queryKey: USERS_KEY });
      void qc.invalidateQueries({ queryKey: ['user-options'] });
      toast.success(confirmCopy(a).done);
      setError(null);
      onDone();
    },
    onError: (e) => {
      setError(errorMessage(e));
      // The list may be stale (someone else changed this user): refresh it behind the dialog.
      void qc.invalidateQueries({ queryKey: USERS_KEY });
    },
  });
  const copy = action ? confirmCopy(action) : null;

  return (
    <AlertDialog
      open={action !== null}
      onOpenChange={(o) => {
        if (!o && !run.isPending) {
          setError(null);
          onDone();
        }
      }}
    >
      {copy && action ? (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base break-words">{copy.title}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{copy.body}</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? (
            <p role="alert" className="rounded-md bg-destructive-soft px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={run.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={copy.destructive ? 'destructive' : 'default'}
              disabled={run.isPending}
              onClick={(e) => {
                e.preventDefault();
                setError(null);
                run.mutate(action);
              }}
            >
              {run.isPending ? copy.busy : copy.cta}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}
