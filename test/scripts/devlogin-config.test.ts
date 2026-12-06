import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Strip // and /* *\/ comments outside strings, then trailing commas: enough for wrangler.jsonc. */
function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

interface WranglerEnv {
  vars?: Record<string, unknown>;
  secrets?: unknown;
}
interface WranglerConfig extends WranglerEnv {
  env?: Record<string, WranglerEnv>;
}

const config = parseJsonc(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8')) as WranglerConfig;

describe('wrangler.jsonc never enables the dev sign-in', () => {
  const envs: [string, WranglerEnv][] = [['top level (local)', config], ...Object.entries(config.env ?? {})];

  it('has the deployed environments we expect', () => {
    expect(Object.keys(config.env ?? {}).sort()).toEqual(['production', 'staging']);
  });

  it.each(envs)('%s defines no DEV_LOGIN var', (_name, e) => {
    expect(Object.keys(e.vars ?? {})).not.toContain('DEV_LOGIN');
    expect(JSON.stringify(e)).not.toContain('DEV_LOGIN');
  });

  it('deployed environments set APP_ENV to their own name (never "local")', () => {
    for (const [name, e] of Object.entries(config.env ?? {})) expect(e.vars?.APP_ENV).toBe(name);
  });

  it('nothing outside comments mentions DEV_LOGIN', () => {
    expect(JSON.stringify(config)).not.toContain('DEV_LOGIN');
  });
});
