import { describe, expect, it } from 'vitest';
import { main, type Runner } from '../../scripts/sysad';
import { buildSysadSql, normalizeEmail, parseSysadArgs, SysadUsageError, wranglerArgs } from '../../scripts/sysad-sql';

describe('parseSysadArgs', () => {
  it('parses --email/--env in either order and with =, lowercasing the email', () => {
    expect(parseSysadArgs(['--email', 'Owner@Example.com', '--env', 'local'])).toEqual({ email: 'owner@example.com', env: 'local' });
    expect(parseSysadArgs(['--env=staging', '--email=a.b+c@sub.example.co.uk'])).toEqual({ email: 'a.b+c@sub.example.co.uk', env: 'staging' });
    expect(parseSysadArgs(['--env', 'production', '--email', '  x@y.io '])).toEqual({ email: 'x@y.io', env: 'production' });
  });

  it.each([
    [[], /Missing --email/],
    [['--email', 'a@b.co'], /Missing --env/],
    [['--env', 'local'], /Missing --email/],
    [['--email'], /Missing value for --email/],
    [['--email', '--env', 'local'], /Missing value for --email/],
    [['--email', 'a@b.co', '--env', 'prod'], /Unknown environment: prod/],
    [['--email', 'a@b.co', '--env', 'Local'], /Unknown environment/],
    [['--email', 'a@b.co', '--env', 'local', '--role', 'admin'], /Unknown argument: --role/],
    [['--email', 'a@b.co', '--email', 'c@d.co', '--env', 'local'], /given twice/],
    [['a@b.co', 'local'], /Unknown argument/],
  ])('rejects %j', (argv, msg) => {
    expect(() => parseSysadArgs(argv)).toThrow(SysadUsageError);
    expect(() => parseSysadArgs(argv)).toThrow(msg);
  });
});

describe('normalizeEmail', () => {
  it.each([
    "o'brien@example.com",
    'a"b@example.com',
    "x@example.com'; DROP TABLE users; --",
    'no-at-sign',
    '@example.com',
    'a@',
    'a@example',
    'a b@example.com',
    'a@exa mple.com',
    'a@@example.com',
    'a..b@example.com',
    'a@-example.com',
    'a@example..com',
    'a;b@example.com',
    'ä@example.com',
    `${'a'.repeat(65)}@example.com`,
  ])('rejects %j', (email) => {
    expect(() => normalizeEmail(email)).toThrow(SysadUsageError);
  });

  it('accepts ordinary Google addresses', () => {
    expect(normalizeEmail('First.Last+tag@Gmail.com')).toBe('first.last+tag@gmail.com');
    expect(normalizeEmail('ops@example-agency.com')).toBe('ops@example-agency.com');
  });
});

describe('buildSysadSql', () => {
  it('puts one statement per line, uses the lowercased email and contains no unescaped quotes', () => {
    const sql = buildSysadSql('Boss@Example.com');
    const lines = sql.split('\n');
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(line.trim().endsWith(';')).toBe(true);
      // even number of single quotes => every literal closed
      expect((line.match(/'/g) ?? []).length % 2).toBe(0);
    }
    expect(sql).toContain("'boss@example.com'");
    expect(sql).not.toContain('Boss@Example.com');
    expect(sql).not.toMatch(/password|secret/i);
  });
});

describe('wranglerArgs', () => {
  const sql = 'SELECT 1;';
  it('targets the local D1 without --env', () => {
    expect(wranglerArgs('local', sql)).toEqual(['d1', 'execute', 'DB', '--local', '--command', sql]);
  });
  it('targets the remote D1 of staging / production with --env', () => {
    expect(wranglerArgs('staging', sql)).toEqual(['d1', 'execute', 'DB', '--remote', '--env', 'staging', '--command', sql]);
    expect(wranglerArgs('production', sql)).toEqual(['d1', 'execute', 'DB', '--remote', '--env', 'production', '--command', sql]);
  });
});

describe('main', () => {
  const capture = () => {
    const calls: [string, string[]][] = [];
    const logs: string[] = [];
    const runner = (status: number | null): Runner => (cmd, args) => {
      calls.push([cmd, args]);
      return { status };
    };
    return { calls, logs, runner, log: (s: string) => logs.push(s) };
  };

  it('runs exactly `npx wrangler d1 execute DB --remote --env staging --command <sql>`', () => {
    const t = capture();
    expect(main(['--email', 'Boss@Example.com', '--env', 'staging'], t.runner(0), t.log)).toBe(0);
    expect(t.calls).toEqual([['npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--env', 'staging', '--command', buildSysadSql('boss@example.com')]]]);
  });

  it('runs the local variant with --local and no --env', () => {
    const t = capture();
    expect(main(['--env', 'local', '--email', 'boss@example.com'], t.runner(0), t.log)).toBe(0);
    expect(t.calls[0]![1]).toEqual(['wrangler', 'd1', 'execute', 'DB', '--local', '--command', buildSysadSql('boss@example.com')]);
  });

  it('exits 2 without running wrangler on bad input', () => {
    const t = capture();
    expect(main(['--email', "o'brien@example.com", '--env', 'local'], t.runner(0), t.log)).toBe(2);
    expect(main(['--email', 'a@b.co', '--env', 'qa'], t.runner(0), t.log)).toBe(2);
    expect(t.calls).toHaveLength(0);
    expect(t.logs.join('\n')).toMatch(/Not a valid email/);
  });

  it('exits 1 when wrangler fails', () => {
    const t = capture();
    expect(main(['--email', 'a@b.co', '--env', 'production'], t.runner(1), t.log)).toBe(1);
    expect(t.logs.at(-1)).toMatch(/wrangler failed/);
  });
});
