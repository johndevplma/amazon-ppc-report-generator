/**
 * Pure checks behind `npm run deploy:<env>` (scripts/deploy-check.ts). They stop a deploy that would ship a broken or
 * unsafe Worker: placeholder ids left in wrangler.jsonc, or a build made for another environment (a plain
 * `npm run build` is a *local* build, with APP_ENV=local).
 */

export type DeployEnv = 'staging' | 'production';

export const DEPLOY_ENVS: readonly DeployEnv[] = ['staging', 'production'];

/** Parses JSON with comments and trailing commas (wrangler.jsonc). Strings are kept as they are. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

interface EnvConfig {
  vars?: Record<string, unknown>;
  d1_databases?: Array<{ binding?: string; database_id?: string }>;
}

/**
 * Problems in `wrangler.jsonc` for `env`; empty = ready. SHEET_ID may stay a placeholder (it is only used by the
 * service-account sync; the Apps Script web app and the .xlsx upload work without it).
 */
export function configProblems(config: unknown, env: DeployEnv): string[] {
  const envs = (config as { env?: Record<string, EnvConfig> } | null)?.env;
  const e = envs?.[env];
  if (!e) return [`wrangler.jsonc has no env.${env} section.`];
  const problems: string[] = [];
  const vars = e.vars ?? {};
  if (vars.APP_ENV !== env) problems.push(`env.${env}.vars.APP_ENV must be "${env}" (it is ${JSON.stringify(vars.APP_ENV)}).`);
  if ('DEV_LOGIN' in vars) problems.push(`env.${env}.vars must not set DEV_LOGIN (dev sign-in is local only).`);
  const clientId = String(vars.GOOGLE_CLIENT_ID ?? '');
  if (!clientId.endsWith('.apps.googleusercontent.com'))
    problems.push(`env.${env}.vars.GOOGLE_CLIENT_ID is not set (paste the OAuth client ID, docs/SETUP.md section 4).`);
  const db = e.d1_databases?.find((d) => d.binding === 'DB');
  if (!db) problems.push(`env.${env} has no D1 database bound as DB.`);
  else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(db.database_id ?? '') || /^0{8}-/.test(db.database_id ?? ''))
    problems.push(`env.${env} D1 database_id is not set (paste the id from \`wrangler d1 create\`, docs/SETUP.md section 3).`);
  return problems;
}

/** Problems in the deploy config the build wrote (dist/<worker>/wrangler.json) for `env`; empty = ready. */
export function buildProblems(built: unknown, env: DeployEnv): string[] {
  const b = built as { name?: string; vars?: Record<string, unknown> } | null;
  const problems: string[] = [];
  if (b?.vars?.APP_ENV !== env)
    problems.push(`The build is for APP_ENV ${JSON.stringify(b?.vars?.APP_ENV)}, not "${env}". Run npm run deploy:${env}, not a plain build.`);
  if (b?.vars && 'DEV_LOGIN' in b.vars) problems.push('The build sets DEV_LOGIN; it must never be deployed.');
  if (b?.name !== `ppc-report-generator-${env}`)
    problems.push(`The build deploys Worker ${JSON.stringify(b?.name)}, expected "ppc-report-generator-${env}".`);
  return problems;
}
