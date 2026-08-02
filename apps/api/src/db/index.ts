/**
 * Drizzle client over the coji Postgres (TS schema is the source of truth).
 * DATABASE_URL is supplied via env (see .env.example).
 *
 * TEST_DATABASE_URL wins when set: the bun:test DB suites gate on it and apply
 * migrations there, so modules bound to this singleton (e.g. Better Auth) must
 * target the SAME test Postgres — otherwise they silently hit the DATABASE_URL
 * default, which usually has no server in a test environment. It is never set
 * outside test runs.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.ts';
import * as authSchema from './auth-schema.ts';
import * as domainSchema from './schema.ts';

// Coji-owned domain tables + Better Auth tables (task #22) share one client.
const schema = { ...domainSchema, ...authSchema };

const client = postgres(process.env.TEST_DATABASE_URL ?? env.databaseUrl, { prepare: false });

export const db = drizzle(client, { schema });
export { schema };
