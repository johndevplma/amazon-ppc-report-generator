/**
 * inputsDigest: a short fingerprint of the ReportInputs a user looked at. The browser sends it with finalize; the
 * Worker recomputes it from the live inputs and refuses (409 `inputs_changed`) when they differ, so a report never
 * freezes numbers the user did not see.
 *
 * Canonical JSON: object keys sorted, undefined values dropped (as JSON.stringify does), `generatedAt` left out (it is
 * the build time, not data). SHA-256 via Web Crypto (browser, workerd and node all provide `crypto.subtle`).
 */
import type { ReportInputs } from './inputs';

/** JSON with object keys sorted recursively, so two equal values always give the same string. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, sortKeys) ?? 'null';
}

function sortKeys(this: unknown, _key: string, v: unknown): unknown {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj);
  // Most objects are already in order (built by the same code on both sides): copy only when they are not.
  let sorted = true;
  for (let i = 1; i < keys.length; i++) {
    if (keys[i - 1]! > keys[i]!) {
      sorted = false;
      break;
    }
  }
  if (sorted) return v;
  const out: Record<string, unknown> = {};
  for (const k of keys.sort()) out[k] = obj[k];
  return out;
}

/** Hex SHA-256 of the canonical inputs without `generatedAt`. */
export async function inputsDigest(inputs: ReportInputs): Promise<string> {
  const { generatedAt: _ignored, ...data } = inputs;
  const bytes = new TextEncoder().encode(canonicalJson(data));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
