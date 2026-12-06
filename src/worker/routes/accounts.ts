/** GET /api/accounts: stores (read-only since stage 6; created, deactivated and reactivated by the sheet sync). */
import { Hono } from 'hono';
import type { Account } from '../../shared/api-types';
import type { AppEnv } from '../env';

const LIST_SQL = `SELECT a.id, a.name, a.marketplace, a.inactive_at AS inactiveAt,
  (SELECT count(*) FROM listings l WHERE l.account_id = a.id AND l.deleted_at IS NULL) AS listingCount
  FROM accounts a WHERE a.deleted_at IS NULL`;

export const accountRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`${LIST_SQL} ORDER BY a.name COLLATE NOCASE, a.id`).all<Account>();
  return c.json({ items: results });
});
