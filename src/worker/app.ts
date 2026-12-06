import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import * as schema from './db/schema';
import type { AppEnv } from './env';
import { csrfGuard, requireSession } from './auth/middleware';
import { authRoutes } from './auth/routes';
import { ApiError } from './lib/http';
import { accountRoutes } from './routes/accounts';
import { asinRoutes } from './routes/asins';
import { auditRoutes } from './routes/audit';
import { brandRoutes } from './routes/brands';
import { importRoutes } from './routes/imports';
import { listingRoutes } from './routes/listings';
import { periodRoutes } from './routes/periods';
import { reportRoutes } from './routes/reports';
import { sheetSyncRoutes } from './routes/sheet-sync';
import { userRoutes } from './routes/users';

export function createApp() {
  const app = new Hono<AppEnv>().basePath('/api');

  app.use('*', async (c, next) => {
    c.set('db', drizzle(c.env.DB, { schema }));
    await next();
    c.header('Cache-Control', 'no-store');
  });
  app.use('*', csrfGuard);

  app.route('/auth', authRoutes);

  // Everything below requires a signed-in, active, allow-listed user.
  app.use('*', requireSession);
  app.get('/me', (c) => c.json(c.var.user));
  app.route('/users', userRoutes);
  app.route('/accounts', accountRoutes);
  app.route('/brands', brandRoutes);
  app.route('/asins', asinRoutes);
  app.route('/listings', listingRoutes);
  app.route('/periods', periodRoutes);
  app.route('/imports', importRoutes);
  app.route('/reports', reportRoutes);
  app.route('/sheet-sync', sheetSyncRoutes);
  app.route('/audit', auditRoutes);

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Route not found' } }, 404));
  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    console.error(err);
    return c.json({ error: { code: 'internal', message: 'Something went wrong' } }, 500);
  });
  return app;
}
