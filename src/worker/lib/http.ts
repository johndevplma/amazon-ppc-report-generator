import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

/** Error body shape for every API error: `{ error: { code, message, details? } }`. */
export class ApiError extends HTTPException {
  constructor(
    status: ContentfulStatusCode,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(status, { message });
  }
}

export const badRequest = (message: string, details?: unknown) => new ApiError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Sign in required') => new ApiError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to do that') => new ApiError(403, 'forbidden', message);
export const notFound = (what = 'Record') => new ApiError(404, 'not_found', `${what} not found`);
export const conflict = (message: string, details?: unknown) => new ApiError(409, 'conflict', message, details);

/** Parse and validate a JSON body with zod; throws 400 with field issues. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  return validate(await jsonBody(c), schema);
}

/** The request body parsed as JSON (400 when it is not JSON). */
export async function jsonBody(c: Context): Promise<unknown> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    throw badRequest('Request body must be JSON');
  }
}

/** Validate an already-parsed body (400 with field errors). */
export function validate<T extends z.ZodType>(raw: unknown, schema: T): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest('Invalid input', z.flattenError(parsed.error).fieldErrors);
  }
  return parsed.data;
}

/** Parse a positive integer route param. */
export function idParam(c: Context, name = 'id'): number {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
}

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const nowIso = () => new Date().toISOString();
export const todayIso = () => new Date().toISOString().slice(0, 10);

/** True when a D1 error is a UNIQUE constraint violation. */
export function isUniqueViolation(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? '')}` : String(e);
  return /UNIQUE constraint failed/i.test(msg);
}
