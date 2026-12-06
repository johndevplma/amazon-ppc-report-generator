import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';

const ERRORS: Record<string, string> = {
  not_allowed: 'This Google account is not on the allow-list. Ask an admin to add your email.',
  unverified: 'Google has not verified this email address. Verify it with Google, then try again.',
  account_mismatch: 'This email is linked to a different Google account. Ask an admin for help.',
  state: 'The sign-in link expired. Start again.',
  token: 'Google sign-in could not be verified. Try again.',
  google: 'Google sign-in failed. Try again.',
  google_not_configured: 'Google sign-in is not configured for this environment yet.',
};

interface AuthConfig {
  google: boolean;
  devLogin: boolean;
}

export function LoginPage({ notice }: { notice?: string | null }) {
  const [params] = useSearchParams();
  const error = params.get('error');
  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => api.get<AuthConfig>('/auth/config') });

  return (
    <div className="grid min-h-dvh place-items-center bg-chrome px-4">
      <div className="w-full max-w-sm rounded-lg border bg-card p-7 shadow-[0_1px_3px_oklch(0_0_0/0.06),0_8px_24px_-12px_oklch(0_0_0/0.12)]">
        <div className="mb-6 flex items-center gap-3">
          <img src="/favicon.svg" alt="" width={36} height={36} />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">PPC Report Generator</h1>
            <p className="text-sm text-muted-foreground">Sign in with your Google account.</p>
          </div>
        </div>
        {notice && !error ? (
          <p role="status" className="mb-4 rounded-md bg-info-soft px-3 py-2 text-sm text-accent-foreground">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mb-4 rounded-md bg-destructive-soft px-3 py-2 text-sm text-destructive">
            {ERRORS[error] ?? 'Sign-in failed. Try again.'}
          </p>
        ) : null}
        <Button asChild className="w-full" size="lg">
          <a href="/api/auth/google/start">
            <GoogleMark />
            Sign in with Google
          </a>
        </Button>
        {config.data?.devLogin ? <DevSignIn /> : null}
      </div>
    </div>
  );
}

function DevSignIn() {
  const qc = useQueryClient();
  const users = useQuery({
    queryKey: ['dev-users'],
    queryFn: () => api.get<{ items: { email: string; name: string | null; role: string }[] }>('/auth/dev-users'),
  });
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function pick(email: string) {
    setPending(email);
    setErr(null);
    try {
      await api.post('/auth/dev-login', { email });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="dev-signin" className="mt-6 border-t pt-5">
      <h2 id="dev-signin" className="text-sm font-medium">
        Local dev sign-in
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">Only on localhost with DEV_LOGIN=1. Pick a seeded user.</p>
      {err ? <p className="mt-2 text-sm text-destructive">{err}</p> : null}
      <ul className="mt-3 space-y-1">
        {users.isPending ? <li className="text-sm text-muted-foreground">Loading users…</li> : null}
        {users.data?.items.length === 0 ? (
          <li className="text-sm text-muted-foreground">No users yet. Run `npm run db:seed:local` or the sysad script.</li>
        ) : null}
        {users.data?.items.map((u) => (
          <li key={u.email}>
            <button
              type="button"
              onClick={() => pick(u.email)}
              disabled={pending !== null}
              className="flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-accent disabled:opacity-60"
            >
              <span className="min-w-0 truncate">
                {u.name ?? u.email}
                <span className="block truncate text-xs text-muted-foreground">{u.email}</span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{pending === u.email ? 'Signing in…' : u.role}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
      <path fill="#fff" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" opacity=".95"/>
      <path fill="#fff" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" opacity=".8"/>
      <path fill="#fff" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33Z" opacity=".65"/>
      <path fill="#fff" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" opacity=".9"/>
    </svg>
  );
}
