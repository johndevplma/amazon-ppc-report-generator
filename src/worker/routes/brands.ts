/** GET /api/brands (read-only since stage 6; brands are created by the sheet sync). */
import { Hono } from 'hono';
import type { Brand } from '../../shared/api-types';
import type { AppEnv } from '../env';

const LIST_SQL = `SELECT b.id, b.name,
  (SELECT count(*) FROM asins a WHERE a.brand_id = b.id AND a.deleted_at IS NULL) AS asinCount
  FROM brands b WHERE b.deleted_at IS NULL`;

export const brandRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`${LIST_SQL} ORDER BY b.name COLLATE NOCASE, b.id`).all<Brand>();
  return c.json({ items: results });
});
