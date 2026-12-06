/**
 * Assign the sysad (the only way to do it):
 *   npm run sysad -- --email <google email> --env local|staging|production
 *
 * Adds the email to the allow-list if needed and makes it the sysad; a previous sysad becomes an admin.
 * Idempotent. Runs `wrangler d1 execute DB` (local: `--local`; staging/production: `--remote --env <env>`),
 * so deployed environments use your own `wrangler login`. No credentials are created or stored.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildSysadSql, parseSysadArgs, SysadUsageError, wranglerArgs } from './sysad-sql';

export type Runner = (cmd: string, args: string[]) => { status: number | null; error?: Error };

const defaultRunner: Runner = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' });

/** Returns the process exit code. */
export function main(argv: readonly string[], run: Runner = defaultRunner, log: (s: string) => void = console.error): number {
  let parsed;
  try {
    parsed = parseSysadArgs(argv);
  } catch (e) {
    if (e instanceof SysadUsageError) {
      log(e.message);
      return 2;
    }
    throw e;
  }
  const { email, env } = parsed;
  log(`Making ${email} the sysad in ${env}…`);
  const res = run('npx', ['wrangler', ...wranglerArgs(env, buildSysadSql(email))]);
  if (res.error || res.status !== 0) {
    log(`wrangler failed${res.error ? `: ${res.error.message}` : ` (exit ${res.status})`}.`);
    return 1;
  }
  log(`Done. ${email} is the sysad in ${env}; any previous sysad is now an admin.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
