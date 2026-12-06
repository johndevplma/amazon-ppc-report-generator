/**
 * /api/asins: the ASIN catalog with each ASIN's latest pricing (read-only since stage 6: ASINs and pricing come from
 * the sheet sync, tab "Pricing Position").
 *
 *   GET /api/asins?q=&brandId=   -> { items: AsinRecord[] }
 *   GET /api/asins/:id           -> AsinRecord
 *   GET /api/asins/:id/buybox    -> { items: BuyBoxObservation[] } (pricing history, newest first)
 */
import { Hono } from 'hono';
import type { AsinRecord, BuyBoxObservation, FactSource } from '../../shared/api-types';
import type { AppEnv } from '../env';
import { idParam, notFound } from '../lib/http';

// ---------------------------------------------------------------- reads

interface AsinRow {
  id: number;
  asin: string;
  description: string;
  brandId: number;
  brandName: string;
  listingCount: number;
  bbId: number | null;
  bbAsOf: string;
  bbOwnerAccountId: number | null;
  bbOwnerName: string | null;
  bbPriceCents: number | null;
  bbOurPriceCents: number | null;
  bbSellers: number | null;
  bbRemark: string | null;
  bbSource: FactSource;
  bbCreatedAt: string;
  bbAuthorId: number | null;
  bbAuthorName: string | null;
  bbAuthorEmail: string | null;
}

/** One row per ASIN with its latest Buy Box observation (max as_of, then max id) joined in. */
const ASIN_SQL = `SELECT a.id, a.asin, a.description, a.brand_id AS brandId, b.name AS brandName,
  (SELECT count(*) FROM listings l WHERE l.asin_id = a.id AND l.deleted_at IS NULL) AS listingCount,
  bb.id AS bbId, bb.as_of AS bbAsOf, bb.owner_account_id AS bbOwnerAccountId,
  COALESCE(oa.name, bb.owner_text) AS bbOwnerName, bb.price_cents AS bbPriceCents,
  bb.our_price_cents AS bbOurPriceCents, bb.sellers AS bbSellers,
  bb.remark AS bbRemark, bb.source AS bbSource, bb.created_at AS bbCreatedAt,
  u.id AS bbAuthorId, u.name AS bbAuthorName, u.email AS bbAuthorEmail
  FROM asins a
  JOIN brands b ON b.id = a.brand_id
  LEFT JOIN asin_buybox bb ON bb.id = (
    SELECT x.id FROM asin_buybox x WHERE x.asin_id = a.id ORDER BY x.as_of DESC, x.id DESC LIMIT 1)
  LEFT JOIN accounts oa ON oa.id = bb.owner_account_id
  LEFT JOIN users u ON u.id = bb.author_id
  WHERE a.deleted_at IS NULL`;

function toRecord(r: AsinRow): AsinRecord {
  return {
    id: r.id,
    asin: r.asin,
    description: r.description,
    brandId: r.brandId,
    brandName: r.brandName,
    listingCount: r.listingCount,
    latestBuyBox:
      r.bbId === null
        ? null
        : {
            id: r.bbId,
            asOf: r.bbAsOf,
            ownerAccountId: r.bbOwnerAccountId,
            ownerName: r.bbOwnerName,
            priceCents: r.bbPriceCents,
            ourPriceCents: r.bbOurPriceCents,
            sellers: r.bbSellers,
            remark: r.bbRemark,
            author: r.bbAuthorId === null ? null : { id: r.bbAuthorId, name: r.bbAuthorName, email: r.bbAuthorEmail! },
            source: r.bbSource,
            createdAt: r.bbCreatedAt,
          },
  };
}

async function loadAsin(d1: D1Database, id: number) {
  const row = await d1.prepare(`${ASIN_SQL} AND a.id = ?`).bind(id).first<AsinRow>();
  return row ? toRecord(row) : null;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

// ---------------------------------------------------------------- routes

export const asinRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    const brand = Number(c.req.query('brandId'));
    let query = ASIN_SQL;
    const params: unknown[] = [];
    if (q) {
      // LIKE is case-insensitive for ASCII in SQLite.
      query += ` AND (a.asin LIKE ? ESCAPE '\\' OR a.description LIKE ? ESCAPE '\\')`;
      const pat = `%${escapeLike(q)}%`;
      params.push(pat, pat);
    }
    if (Number.isInteger(brand) && brand > 0) {
      query += ' AND a.brand_id = ?';
      params.push(brand);
    }
    const { results } = await c.env.DB.prepare(`${query} ORDER BY a.asin`).bind(...params).all<AsinRow>();
    return c.json({ items: results.map(toRecord) });
  })

  .get('/:id', async (c) => {
    const rec = await loadAsin(c.env.DB, idParam(c));
    if (!rec) throw notFound('ASIN');
    return c.json(rec);
  })

  // ---------------------------------------------------------------- pricing history (append-only, from the sheet)

  .get('/:id/buybox', async (c) => {
    const id = idParam(c);
    const { results } = await c.env.DB.prepare(
      `SELECT bb.id, bb.as_of AS asOf, bb.owner_account_id AS ownerAccountId,
        COALESCE(oa.name, bb.owner_text) AS ownerName, bb.price_cents AS priceCents,
        bb.our_price_cents AS ourPriceCents, bb.sellers, bb.remark,
        bb.source, bb.created_at AS createdAt, u.id AS authorId, u.name AS authorName, u.email AS authorEmail,
        (SELECT 1 FROM asins a WHERE a.id = ?1 AND a.deleted_at IS NULL) AS asinOk
       FROM (SELECT ?1 AS asin_id) k
       LEFT JOIN asin_buybox bb ON bb.asin_id = k.asin_id
       LEFT JOIN accounts oa ON oa.id = bb.owner_account_id
       LEFT JOIN users u ON u.id = bb.author_id
       ORDER BY bb.as_of DESC, bb.id DESC`,
    )
      .bind(id)
      .all<Omit<BuyBoxObservation, 'author'> & { id: number | null; authorId: number | null; authorName: string | null; authorEmail: string | null; asinOk: 1 | null }>();
    if (!results[0]?.asinOk) throw notFound('ASIN');
    const items: BuyBoxObservation[] = results
      .filter((r) => r.id !== null)
      .map(({ authorId, authorName, authorEmail, asinOk: _ok, ...r }) => ({
        ...r,
        id: r.id!,
        author: authorId === null ? null : { id: authorId, name: authorName, email: authorEmail! },
      }));
    return c.json({ items });
  });
