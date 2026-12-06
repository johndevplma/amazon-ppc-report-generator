/** One row of GET /api/audit (mirrors `AuditRow` in src/worker/routes/audit.ts). */
export interface AuditRow {
  id: number;
  at: string;
  action: 'create' | 'update' | 'delete';
  entity: string;
  entityId: string | null;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  /** null for system actions (e.g. the sysad script). */
  actor: { id: number; name: string | null; email: string } | null;
}

export interface AuditPage {
  items: AuditRow[];
  nextBefore: number | null;
}

/** Audit entity names as users know them (the sheet's words); others are humanized ("import" -> "Import"). */
const ENTITY_LABELS: Record<string, string> = {
  account: 'Store',
  listing: 'Campaign listing',
  listing_status: 'Campaign listing status',
  listing_va: 'Campaign listing PPC VA',
  listing_ppc_va: 'Campaign listing PPC VA',
  listing_campaign_counts: 'Campaign counts',
  listing_campaigns: 'Campaign counts',
  listing_inventory: 'Campaign listing inventory',
  listing_notes: 'Campaign listing notes',
  listing_note_log: 'Campaign listing notes',
  listing_price: 'Campaign listing price',
  asin_buybox: 'Pricing',
  campaign_type: 'Campaign type',
  sheet_sync: 'Sheet sync',
  asin: 'ASIN',
};

/** "listing_inventory" -> "Campaign listing inventory"; "import" -> "Import". */
export function entityLabel(entity: string): string {
  const known = ENTITY_LABELS[entity];
  if (known) return known;
  const s = entity.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "deactivatedAt" / "price_cents" -> "Deactivated at" / "Price cents". */
export function fieldLabel(field: string): string {
  const s = field
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Pretty-print JSON objects/arrays for the full-value view; other strings unchanged. */
export function prettyValue(v: string): string {
  if (!/^[[{]/.test(v)) return v;
  try {
    return JSON.stringify(JSON.parse(v), null, 2);
  } catch {
    return v;
  }
}

/** One-line summary: JSON objects become `key: value, …`. */
export function inlineValue(v: string): string {
  if (!v.startsWith('{')) return v;
  try {
    const o = JSON.parse(v) as Record<string, unknown>;
    return Object.entries(o)
      .map(([k, x]) => `${k}: ${x === null ? '-' : typeof x === 'object' ? JSON.stringify(x) : String(x)}`)
      .join(', ');
  } catch {
    return v;
  }
}
