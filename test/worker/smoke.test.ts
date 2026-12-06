import { describe, expect, it } from 'vitest';
import { client, signedIn } from './helpers';

describe('api plumbing', () => {
  it('rejects anonymous requests', async () => {
    const r = await client().get('/api/me');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthorized');
  });

  it('returns the signed-in user', async () => {
    const { api, user } = await signedIn('user');
    const r = await api.get('/api/me');
    expect(r.status).toBe(200);
    expect(r.body.email).toBe(user.email);
  });

  it('blocks unsafe requests without the CSRF header or from another origin', async () => {
    const { cookie } = await signedIn('user');
    const c = client(cookie);
    expect((await c.post('/api/auth/logout', {}, { 'x-requested-with': '' })).status).toBe(403);
    expect((await c.post('/api/auth/logout', {}, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await c.post('/api/auth/logout', {})).status).toBe(200);
  });
});
