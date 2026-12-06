import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type * as schema from './db/schema';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** 'local' | 'staging' | 'production' — set in wrangler.jsonc vars per environment. */
  APP_ENV: string;
  GOOGLE_CLIENT_ID: string;
  /** Secret. */
  GOOGLE_CLIENT_SECRET?: string;
  /** Secret: signs the short-lived OAuth state cookie. */
  SESSION_SECRET: string;
  /**
   * Secret: the Google service account key JSON (sheet sync, read-only Sheets access). Missing = not configured.
   * `wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON --env <env>`; `.dev.vars` locally.
   */
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  /**
   * Secrets: the sheet's Apps Script web app (apps-script/Code.gs), the recommended sheet sync path. The /exec URL
   * and the shared secret (= script property SYNC_SECRET). When set they take precedence over the service account.
   */
  SHEET_WEBAPP_URL?: string;
  SHEET_WEBAPP_SECRET?: string;
  /** Spreadsheet id of the Campaign Tracker sheet (wrangler.jsonc vars). 'REPLACE_WITH_SHEET_ID' = not configured. */
  SHEET_ID?: string;
  /** Local only, from .dev.vars. Never present in deployed config. */
  DEV_LOGIN?: string;
}

export type Db = DrizzleD1Database<typeof schema>;

export interface SessionUser {
  id: number;
  email: string;
  name: string | null;
  role: 'sysad' | 'admin' | 'user';
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: SessionUser; db: Db; sessionId: string };
};
