/**
 * D1 schema (SQLite) for the PPC Report Generator.
 *
 * Layers:
 *  1. Core records: users, accounts (stores), brands, asins (catalog), listings (campaign listings: store + ASIN).
 *     Since stage 6 the master data (stores, brands, ASINs, campaign listings, their facts, pricing and campaign
 *     types) is written only by the Google Sheet sync (routes/sheet-sync.ts, lib/sheet-sync.ts); no in-app editing.
 *  2. Facts over time: append-only dated entries per listing / per ASIN (as_of, author, source).
 *  3. Imported data: periods, one import row per uploaded file, aggregated totals per ASIN.
 *  4. Outputs: reports (draft / final).
 * Plus sessions, notes history and the audit log.
 *
 * Conventions:
 *  - ids are INTEGER autoincrement; dates are ISO `YYYY-MM-DD` text; timestamps are ISO-8601 text (UTC).
 *  - money is integer cents; counts are integers.
 *  - core records are soft-deleted (`deleted_at`), so history and references survive; uniqueness is
 *    enforced by partial unique indexes over non-deleted rows.
 */
import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const ROLES = ['sysad', 'admin', 'user'] as const;
export type Role = (typeof ROLES)[number];

export const FACT_SOURCES = ['manual', 'import', 'api', 'sheet'] as const;
export type FactSource = (typeof FACT_SOURCES)[number];

// ---------------------------------------------------------------- users & sessions

export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Always stored lowercased and trimmed. */
    email: text('email').notNull(),
    name: text('name'),
    role: text('role', { enum: ROLES }).notNull().default('user'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    googleSub: text('google_sub'),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    deactivatedAt: text('deactivated_at'),
    lastLoginAt: text('last_login_at'),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    /** SHA-256 (hex) of the random session token held in the cookie. */
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull().default(now),
    expiresAt: text('expires_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull().default(now),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ---------------------------------------------------------------- audit log

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull().default(now),
    /** null for system actions (e.g. the sysad script). */
    userId: integer('user_id'),
    action: text('action', { enum: ['create', 'update', 'delete'] }).notNull(),
    /** e.g. 'account', 'brand', 'asin', 'listing', 'listing_inventory', 'user', 'period', 'import', 'report'. */
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    /** null when the whole entity is created / deleted. */
    field: text('field'),
    oldValue: text('old_value'),
    newValue: text('new_value'),
  },
  (t) => [index('audit_entity_idx').on(t.entity, t.entityId), index('audit_at_idx').on(t.at)],
);

// ---------------------------------------------------------------- core records

export const accounts = sqliteTable(
  'accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    marketplace: text('marketplace').notNull().default('US'),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    deletedAt: text('deleted_at'),
    /** Set by a sheet sync when the store is no longer in the sheet; cleared when it comes back. */
    inactiveAt: text('inactive_at'),
  },
  (t) => [uniqueIndex('accounts_name_uq').on(sql`lower(${t.name})`).where(sql`deleted_at IS NULL`)],
);

export const brands = sqliteTable(
  'brands',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    deletedAt: text('deleted_at'),
  },
  (t) => [uniqueIndex('brands_name_uq').on(sql`lower(${t.name})`).where(sql`deleted_at IS NULL`)],
);

export const asins = sqliteTable(
  'asins',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Uppercased, e.g. B0TEST0001. */
    asin: text('asin').notNull(),
    description: text('description').notNull().default(''),
    brandId: integer('brand_id')
      .notNull()
      .references(() => brands.id),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    uniqueIndex('asins_asin_uq').on(t.asin).where(sql`deleted_at IS NULL`),
    index('asins_brand_idx').on(t.brandId),
  ],
);

export const listings = sqliteTable(
  'listings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => accounts.id),
    asinId: integer('asin_id')
      .notNull()
      .references(() => asins.id),
    /** The single editable notes field ("anything, from anyone"). History in listing_note_log. */
    notes: text('notes').notNull().default(''),
    notesUpdatedAt: text('notes_updated_at'),
    notesUpdatedBy: integer('notes_updated_by'),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    deletedAt: text('deleted_at'),
    deletedBy: integer('deleted_by'),
  },
  (t) => [
    uniqueIndex('listings_pair_uq').on(t.accountId, t.asinId).where(sql`deleted_at IS NULL`),
    index('listings_asin_idx').on(t.asinId),
  ],
);

export const listingNoteLog = sqliteTable(
  'listing_note_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    oldText: text('old_text').notNull(),
    newText: text('new_text').notNull(),
    authorId: integer('author_id'),
    at: text('at').notNull().default(now),
  },
  (t) => [index('note_log_listing_idx').on(t.listingId)],
);

// ---------------------------------------------------------------- facts over time (append-only)

/** Columns shared by every dated fact. Latest = max(as_of), then max(id). */
const factColumns = () => ({
  id: integer('id').primaryKey({ autoIncrement: true }),
  asOf: text('as_of').notNull(),
  authorId: integer('author_id'),
  source: text('source', { enum: FACT_SOURCES }).notNull().default('manual'),
  createdAt: text('created_at').notNull().default(now),
});

export const listingInventory = sqliteTable(
  'listing_inventory',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    /** null = the sheet had no value ('' or '-') after an earlier value. */
    quantity: integer('quantity'),
    remark: text('remark'),
  },
  (t) => [index('inv_listing_idx').on(t.listingId, t.asOf)],
);

/** Legacy (stages 1-5): fixed campaign columns. No longer written or read; kept for history. */
export const listingCampaigns = sqliteTable(
  'listing_campaigns',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    /** "No. of active Campaigns": typed by staff, not computed. */
    active: integer('active').notNull(),
    allAuto: integer('all_auto').notNull(),
    autoCl: integer('auto_cl').notNull(),
    catchAllAuto: integer('catch_all_auto').notNull(),
    br: integer('br').notNull(),
    ph: integer('ph').notNull(),
    pat: integer('pat').notNull(),
    skw: integer('skw').notNull(),
  },
  (t) => [index('camp_listing_idx').on(t.listingId, t.asOf)],
);

/**
 * Campaign counts of a listing from the sheet (stage 6). `counts` is JSON `{"<campaign type name>": n | null}` over
 * the campaign types current at that sync.
 */
export const listingCampaignCounts = sqliteTable(
  'listing_campaign_counts',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    /** "No. of active Campaigns" as typed in the sheet. */
    active: integer('active'),
    counts: text('counts').notNull().default('{}'),
  },
  (t) => [index('ccounts_listing_idx').on(t.listingId, t.asOf)],
);

/** Legacy (stages 1-5): per-listing price. Our Price is per ASIN since stage 6 (asin_buybox.our_price_cents). */
export const listingPrice = sqliteTable(
  'listing_price',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    priceCents: integer('price_cents').notNull(),
  },
  (t) => [index('price_listing_idx').on(t.listingId, t.asOf)],
);

export const listingStatus = sqliteTable(
  'listing_status',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    /** Free text from the sheet; null = blank after an earlier value. */
    status: text('status'),
  },
  (t) => [index('status_listing_idx').on(t.listingId, t.asOf)],
);

/** PPC VA of a listing as text from the sheet (a name or e.g. "N/A"; not linked to app users). */
export const listingVa = sqliteTable(
  'listing_va',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    name: text('name'),
  },
  (t) => [index('lva_listing_idx').on(t.listingId, t.asOf)],
);

/** Legacy (stages 1-5): PPC VA as an app user. No longer written or read. */
export const listingPpcVa = sqliteTable(
  'listing_ppc_va',
  {
    ...factColumns(),
    listingId: integer('listing_id')
      .notNull()
      .references(() => listings.id),
    /** Must be an app user (any user, active at the time of assignment). */
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
  },
  (t) => [index('va_listing_idx').on(t.listingId, t.asOf)],
);

/**
 * Pricing per ASIN (sheet tab "Pricing Position"): Buy Box owner (one of our stores, else free text), Buy Box price,
 * sellers and Our Price.
 */
export const asinBuyBox = sqliteTable(
  'asin_buybox',
  {
    ...factColumns(),
    asinId: integer('asin_id')
      .notNull()
      .references(() => asins.id),
    ownerAccountId: integer('owner_account_id').references(() => accounts.id),
    ownerText: text('owner_text'),
    priceCents: integer('price_cents'),
    sellers: integer('sellers'),
    remark: text('remark'),
    /** Our Price (stage 6). */
    ourPriceCents: integer('our_price_cents'),
  },
  (t) => [index('bb_asin_idx').on(t.asinId, t.asOf)],
);

// ---------------------------------------------------------------- sheet sync

/** Campaign types = the sheet's columns between "No. of active Campaigns" and "Total Inventory". */
export const campaignTypes = sqliteTable(
  'campaign_types',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    /** 0-based, the sheet's left-to-right order. */
    position: integer('position').notNull(),
    createdAt: text('created_at').notNull().default(now),
    /** Set when the column is no longer in the sheet. */
    removedAt: text('removed_at'),
  },
  (t) => [uniqueIndex('campaign_types_name_uq').on(sql`lower(${t.name})`).where(sql`removed_at IS NULL`)],
);

export const SHEET_SYNC_SOURCES = ['google', 'upload'] as const;

/** One row per applied sheet sync. The latest row (max id) is the current master data's source. */
export const sheetSyncs = sqliteTable('sheet_syncs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: text('at').notNull().default(now),
  userId: integer('user_id'),
  source: text('source', { enum: SHEET_SYNC_SOURCES }).notNull(),
  filename: text('filename'),
  /** JSON SheetSyncCounts (src/shared/sheet-sync/types.ts). */
  counts: text('counts').notNull().default('{}'),
  /** JSON SheetSnapshot['stats'] (rows read, skipped for no PPC VA, pricing rows). */
  stats: text('stats').notNull().default('{}'),
});

// ---------------------------------------------------------------- imports

export const periods = sqliteTable(
  'periods',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
  },
  (t) => [uniqueIndex('periods_range_uq').on(t.startDate, t.endDate)],
);

export const IMPORT_TYPES = ['apr', 'br', 'no_ads'] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

/** One row per uploaded file (or one 'no_ads' marker per store and period). Raw files are never stored. */
export const imports = sqliteTable(
  'imports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    periodId: integer('period_id')
      .notNull()
      .references(() => periods.id, { onDelete: 'cascade' }),
    accountId: integer('account_id')
      .notNull()
      .references(() => accounts.id),
    type: text('type', { enum: IMPORT_TYPES }).notNull(),
    filename: text('filename'),
    uploadedBy: integer('uploaded_by'),
    uploadedAt: text('uploaded_at').notNull().default(now),
    /** APR only: min/max Date found in the file. */
    coveredStart: text('covered_start'),
    coveredEnd: text('covered_end'),
    /** Data rows in the file / rows that matched a listed ASIN. */
    rowCount: integer('row_count').notNull().default(0),
    usedRowCount: integer('used_row_count').notNull().default(0),
    /** JSON string[] of warnings shown at review time. */
    warnings: text('warnings').notNull().default('[]'),
    /** JSON string[] of ASINs present in the file but not listed under this account. */
    excludedAsins: text('excluded_asins').notNull().default('[]'),
  },
  (t) => [index('imports_period_account_idx').on(t.periodId, t.accountId)],
);

/** Aggregated totals per import x ASIN. APR fills the ad columns, BR fills sales/units. */
export const importTotals = sqliteTable(
  'import_totals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    importId: integer('import_id')
      .notNull()
      .references(() => imports.id, { onDelete: 'cascade' }),
    /** Uppercased ASIN text (the ASIN was listed under the import's account at save time). */
    asin: text('asin').notNull(),
    spendCents: integer('spend_cents'),
    /** APR "7 Day Total Sales" (user decision: ad revenue). */
    adSalesCents: integer('ad_sales_cents'),
    clicks: integer('clicks'),
    impressions: integer('impressions'),
    /** BR "Ordered Product Sales". */
    salesCents: integer('sales_cents'),
    /** BR "Units Ordered". */
    units: integer('units'),
  },
  (t) => [index('totals_import_idx').on(t.importId), index('totals_asin_idx').on(t.asin)],
);

// ---------------------------------------------------------------- reports

export const REPORT_TYPES = ['v1_brand', 'v2_brand', 'v2_store'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const reports = sqliteTable(
  'reports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type', { enum: REPORT_TYPES }).notNull(),
    /** Exactly one of brandId / accountId is set (brand for *_brand, account for v2_store). */
    brandId: integer('brand_id').references(() => brands.id),
    accountId: integer('account_id').references(() => accounts.id),
    /** Scope display name at creation; drafts show the live name, finalized reports use frozen_inputs. */
    scopeName: text('scope_name').notNull(),
    periodId: integer('period_id').references(() => periods.id, { onDelete: 'set null' }),
    periodStart: text('period_start').notNull(),
    periodEnd: text('period_end').notNull(),
    comparePeriodId: integer('compare_period_id').references(() => periods.id, { onDelete: 'set null' }),
    compareStart: text('compare_start'),
    compareEnd: text('compare_end'),
    status: text('status', { enum: ['draft', 'final'] }).notNull().default('draft'),
    /** JSON: the insights text (shape per report type, see src/shared/reports/content.ts). */
    content: text('content').notNull().default('{}'),
    /** JSON: the frozen ReportInputs (numbers + master values) captured at finalize. */
    frozenInputs: text('frozen_inputs'),
    /**
     * JSON: the ReportModel computed by the Worker from frozen_inputs at finalize (`computeReport`). Finalized reports
     * render from it, so later code changes never change their numbers. Null for drafts and for reports finalized
     * before this column existed (those are computed from frozen_inputs).
     */
    frozenModel: text('frozen_model'),
    finalizedAt: text('finalized_at'),
    finalizedBy: integer('finalized_by'),
    duplicatedFrom: integer('duplicated_from'),
    /** The sheet sync whose master data was current when the report was created (null for older reports). */
    sheetSyncId: integer('sheet_sync_id').references(() => sheetSyncs.id),
    createdAt: text('created_at').notNull().default(now),
    createdBy: integer('created_by'),
    updatedAt: text('updated_at').notNull().default(now),
    updatedBy: integer('updated_by'),
  },
  (t) => [index('reports_period_idx').on(t.periodId), index('reports_status_idx').on(t.status)],
);
