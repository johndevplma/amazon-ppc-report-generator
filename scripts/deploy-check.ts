/**
 * Guard used by `npm run deploy:staging` / `npm run deploy:production`:
 *
 *   tsx scripts/deploy-check.ts config <env>   before the build: wrangler.jsonc has real ids for <env>
 *   tsx scripts/deploy-check.ts build <env>    after the build: dist/ holds a build for <env> (not a local build)
 *
 * Exits 1 with the problems listed, so the deploy stops before `wrangler deploy`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPLOY_ENVS, buildProblems, configProblems, parseJsonc, type DeployEnv } from './deploy-check-lib';

const [mode, env] = process.argv.slice(2);
if ((mode !== 'config' && mode !== 'build') || !DEPLOY_ENVS.includes(env as DeployEnv)) {
  console.error('Usage: tsx scripts/deploy-check.ts config|build staging|production');
  process.exit(2);
}
const target = env as DeployEnv;

let problems: string[];
if (mode === 'config') {
  problems = configProblems(parseJsonc(readFileSync('wrangler.jsonc', 'utf8')), target);
} else {
  const dirs = existsSync('dist') ? readdirSync('dist').filter((d) => existsSync(join('dist', d, 'wrangler.json'))) : [];
  problems =
    dirs.length === 1
      ? buildProblems(JSON.parse(readFileSync(join('dist', dirs[0]!, 'wrangler.json'), 'utf8')), target)
      : [`Expected one Worker build in dist/, found ${dirs.length}.`];
}

if (problems.length > 0) {
  console.error(`Not deploying to ${target}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`deploy-check ${mode} ${target}: ok`);
