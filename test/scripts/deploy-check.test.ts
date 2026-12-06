import { describe, expect, it } from 'vitest';
import { buildProblems, configProblems, parseJsonc } from '../../scripts/deploy-check-lib';

const ID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const config = (vars: Record<string, unknown>, id = ID) => ({ env: { staging: { vars, d1_databases: [{ binding: 'DB', database_id: id }] } } });
const okVars = { APP_ENV: 'staging', GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', SHEET_ID: 'REPLACE_WITH_SHEET_ID' };

describe('deploy check', () => {
  it('parses wrangler.jsonc comments and trailing commas without touching strings', () => {
    expect(parseJsonc('{\n // c\n "a": "http://x//y", /* b */ "b": [1, 2,],\n}')).toEqual({ a: 'http://x//y', b: [1, 2] });
  });

  it('accepts a filled-in env (SHEET_ID may stay a placeholder)', () => {
    expect(configProblems(config(okVars), 'staging')).toEqual([]);
  });

  it('refuses placeholders, a wrong APP_ENV, DEV_LOGIN and a missing env', () => {
    const p = configProblems(config({ APP_ENV: 'local', GOOGLE_CLIENT_ID: 'REPLACE_WITH_GOOGLE_CLIENT_ID', DEV_LOGIN: '1' }, 'REPLACE_WITH_STAGING_D1_ID'), 'staging');
    expect(p).toHaveLength(4);
    expect(configProblems(config(okVars), 'production')).toEqual(['wrangler.jsonc has no env.production section.']);
  });

  it('refuses a local or other-env build', () => {
    expect(buildProblems({ name: 'ppc-report-generator-staging', vars: { APP_ENV: 'staging' } }, 'staging')).toEqual([]);
    expect(buildProblems({ name: 'ppc-report-generator', vars: { APP_ENV: 'local' } }, 'staging')).toHaveLength(2);
  });
});
