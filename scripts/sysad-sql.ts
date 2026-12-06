/**
 * Pure logic of `npm run sysad` (no Node APIs, so the workerd tests can import it).
 *
 * The sysad is assigned ONLY by this script, never through the app. Running it:
 *  - adds the email to the allow-list if needed (active),
 *  - makes it the sysad (reactivating it if it was deactivated),
 *  - clears its bound Google account (`google_sub`), so the email's current Google account can sign in,
 *  - turns any previous sysad into an admin.
 * It is idempotent and writes audit rows (user_id NULL = system action).
 */

export const SYSAD_ENVS = ['local', 'staging', 'production'] as const;
export type SysadEnv = (typeof SYSAD_ENVS)[number];

export class SysadUsageError extends Error {}

export const USAGE = 'Usage: npm run sysad -- --email <google email> --env local|staging|production';

/**
 * Strict on purpose: lowercase letters, digits and `._%+-` before the @, dot-separated labels after it.
 * Anything else (quotes, spaces, semicolons, unicode) is rejected before SQL is built.
 */
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Trim + lowercase, then validate. Throws SysadUsageError. */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email) || email.includes('..')) {
    throw new SysadUsageError(`Not a valid email address: ${JSON.stringify(raw)}`);
  }
  return email;
}

/** Parse `--email <x> --env <y>` (also `--email=x`). Throws SysadUsageError. */
export function parseSysadArgs(argv: readonly string[]): { email: string; env: SysadEnv } {
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const m = /^--(email|env)(?:=(.*))?$/.exec(arg);
    if (!m) throw new SysadUsageError(`Unknown argument: ${arg}\n${USAGE}`);
    const key = m[1]!;
    if (key in values) throw new SysadUsageError(`--${key} given twice\n${USAGE}`);
    let value = m[2];
    if (value === undefined) {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new SysadUsageError(`Missing value for --${key}\n${USAGE}`);
      i++;
    }
    values[key] = value;
  }
  if (!values.email) throw new SysadUsageError(`Missing --email\n${USAGE}`);
  if (!values.env) throw new SysadUsageError(`Missing --env\n${USAGE}`);
  if (!(SYSAD_ENVS as readonly string[]).includes(values.env)) {
    throw new SysadUsageError(`Unknown environment: ${values.env} (use local, staging or production)`);
  }
  return { email: normalizeEmail(values.email), env: values.env as SysadEnv };
}

/** SQL string literal. The email is already validated; quotes are escaped anyway (defence in depth). */
function lit(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * The statements, one per line (D1 `exec` splits on newlines). Order matters: each audit row is
 * written from the state *before* the change it describes. No `changes()` / temp tables, so it runs the
 * same through `wrangler d1 execute` (local or remote) and `D1Database.exec`.
 */
export function buildSysadSql(rawEmail: string): string {
  const e = lit(normalizeEmail(rawEmail));
  const now = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
  const createMarker = lit(JSON.stringify({ email: normalizeEmail(rawEmail), name: null, role: 'sysad', via: 'sysad script' }));
  return [
    // 1. Previous sysad(s) become admins.
    `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value) SELECT NULL, 'update', 'user', CAST(id AS TEXT), 'role', 'sysad', 'admin' FROM users WHERE role = 'sysad' AND email <> ${e};`,
    `UPDATE users SET role = 'admin' WHERE role = 'sysad' AND email <> ${e};`,
    // 2. An existing account gets the sysad role and is reactivated if needed.
    `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value) SELECT NULL, 'update', 'user', CAST(id AS TEXT), 'role', role, 'sysad' FROM users WHERE email = ${e} AND role <> 'sysad';`,
    `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value) SELECT NULL, 'update', 'user', CAST(id AS TEXT), 'active', 'false', 'true' FROM users WHERE email = ${e} AND active = 0;`,
    `UPDATE users SET role = 'sysad', active = 1, deactivated_at = NULL WHERE email = ${e} AND (role <> 'sysad' OR active = 0);`,
    // 2b. Unbind the Google account, so the email's current Google account can sign in (recovers a lock-out).
    `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value) SELECT NULL, 'update', 'user', CAST(id AS TEXT), 'googleSub', google_sub, NULL FROM users WHERE email = ${e} AND google_sub IS NOT NULL;`,
    `UPDATE users SET google_sub = NULL WHERE email = ${e} AND google_sub IS NOT NULL;`,
    // 3. A new email is added: audit row first (id unknown yet), then the user, then link the audit row to it.
    `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value) SELECT NULL, 'create', 'user', NULL, NULL, NULL, ${createMarker} WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ${e});`,
    `INSERT INTO users (email, role, active, created_at) SELECT ${e}, 'sysad', 1, ${now} WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ${e});`,
    `UPDATE audit_log SET entity_id = (SELECT CAST(id AS TEXT) FROM users WHERE email = ${e}) WHERE entity = 'user' AND action = 'create' AND entity_id IS NULL AND new_value = ${createMarker};`,
  ].join('\n');
}

/** Arguments for `wrangler` (after the `wrangler` binary itself). */
export function wranglerArgs(env: SysadEnv, sql: string): string[] {
  const target = env === 'local' ? ['--local'] : ['--remote', '--env', env];
  return ['d1', 'execute', 'DB', ...target, '--command', sql];
}
