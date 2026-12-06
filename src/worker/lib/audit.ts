import { auditLog } from '../db/schema';
import type { Db } from '../env';

export type AuditAction = 'create' | 'update' | 'delete';

export interface AuditEntry {
  action: AuditAction;
  entity: string;
  entityId: string | number | null;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
}

function str(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * Build ONE insert statement for many audit rows, to include in the same `db.batch([...])`
 * as the change itself (all-or-nothing). Rows are chunked to respect D1's 100 bound-parameter limit
 * (7 params per row -> 14 rows per statement).
 */
export function auditInserts(db: Db, userId: number | null, entries: AuditEntry[]) {
  const rows = entries.map((e) => ({
    userId,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId === null ? null : String(e.entityId),
    field: e.field ?? null,
    oldValue: str(e.oldValue),
    newValue: str(e.newValue),
  }));
  const out = [];
  for (let i = 0; i < rows.length; i += 14) out.push(db.insert(auditLog).values(rows.slice(i, i + 14)));
  return out;
}

/** Audit entries for each changed field between `before` and `after` (only keys present in `after`). */
export function diffEntries(
  entity: string,
  entityId: string | number,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): AuditEntry[] {
  const out: AuditEntry[] = [];
  for (const [field, nv] of Object.entries(after)) {
    const ov = before[field];
    if (str(ov) !== str(nv)) out.push({ action: 'update', entity, entityId, field, oldValue: ov, newValue: nv });
  }
  return out;
}
