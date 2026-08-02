/**
 * DB round-trip for ui_templates (GCO ad-mode UI inserts).
 * GATED on TEST_DATABASE_URL / DATABASE_URL; skipped without a Postgres.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { uiTemplates } from '../../db/tables.ts';
import {
  type TestDb,
  applyMigrations,
  hasTestDb,
  openTestDb,
  rejectionOf,
  truncateAll,
} from '../../db/testing.ts';

const RUN = hasTestDb();

describe.skipIf(!RUN)('ui_templates table (DB-backed)', () => {
  let db: TestDb;
  let client: ReturnType<typeof openTestDb>['client'];

  beforeAll(async () => {
    ({ db, client } = openTestDb());
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await truncateAll(client);
  });

  test('insert → select round-trip preserves kind + jsonb textRegion', async () => {
    const region = { x: 120, y: 1430, fontSize: 84 };
    const [row] = await db
      .insert(uiTemplates)
      .values({ kind: 'balance', imageRef: 'ui-templates/balance.png', textRegion: region })
      .returning();
    expect(row!.kind).toBe('balance');
    expect(row!.textRegion).toEqual(region);
    expect(row!.createdAt).toBeInstanceOf(Date);
    const found = await db.select().from(uiTemplates).where(eq(uiTemplates.kind, 'balance'));
    expect(found).toHaveLength(1);
  });

  test('kind is unique (one template per kind)', async () => {
    const base = {
      kind: 'paypal' as const,
      imageRef: 'ui-templates/paypal.png',
      textRegion: { x: 1, y: 2, fontSize: 3 },
    };
    await db.insert(uiTemplates).values(base);
    // rejectionOf instead of .rejects: bun:test's .rejects deadlocks on
    // postgres-js promises (see db/testing.ts).
    const err = await rejectionOf(db.insert(uiTemplates).values(base));
    expect(err).toBeInstanceOf(Error);
  });
});
