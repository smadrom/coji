/**
 * AdsRepository implementations (GCO ad-mode).
 *
 * - `createDbAdsRepository`: Drizzle-backed (production).
 * - `createInMemoryAdsRepository`: deterministic fake for `app.handle`
 *   acceptance tests (CI-green with zero DB).
 */
import { randomUUID } from 'node:crypto';
import type { AdBriefStatus, AvatarStatus } from '@coji/shared/compliance';
import { desc, eq } from 'drizzle-orm';
import { db as defaultDb } from '../../db/index.ts';
import { adBriefs, avatars } from '../../db/tables.ts';
import type {
  AdBriefRecord,
  AdsRepository,
  AvatarRecord,
  CreateAvatarInput,
  CreateBriefInput,
  UpdateBriefPatch,
} from './service.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

/** Drop `undefined` keys (explicit `null` is kept — it CLEARS a nullable column). */
function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function rowToBriefRecord(row: typeof adBriefs.$inferSelect): AdBriefRecord {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    platform: row.platform,
    balanceCents: row.balanceCents,
    lengthSeconds: row.lengthSeconds,
    endCardSlogan: row.endCardSlogan,
    endCardIconRef: row.endCardIconRef,
    musicRef: row.musicRef,
    disclaimerText: row.disclaimerText,
    renderOverlays: row.renderOverlays,
    beats: row.beats,
    lintViolations: row.lintViolations ?? null,
    status: row.status,
    avatarV1Id: row.avatarV1Id,
    avatarV2Id: row.avatarV2Id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowToAvatarRecord(row: typeof avatars.$inferSelect): AvatarRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    imageRef: row.imageRef,
    imageRefs: row.imageRefs ?? null,
    voiceId: row.voiceId,
    locale: row.locale,
    gender: row.gender,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createDbAdsRepository(db: AnyDb = defaultDb): AdsRepository {
  return {
    async createBrief(input) {
      const [row] = await db
        .insert(adBriefs)
        .values({
          userId: input.userId,
          title: input.title,
          platform: input.platform,
          balanceCents: input.balanceCents,
          lengthSeconds: input.lengthSeconds ?? 59,
          endCardSlogan: input.endCardSlogan,
          endCardIconRef: input.endCardIconRef ?? null,
          musicRef: input.musicRef ?? null,
          disclaimerText: input.disclaimerText ?? 'Earnings are not guaranteed. Results may vary.',
          renderOverlays: input.renderOverlays ?? true,
          beats: input.beats,
          lintViolations: input.lintViolations,
          status: input.status,
        })
        .returning();
      return rowToBriefRecord(row);
    },

    async updateBrief(id, patch) {
      const rows = await db
        .update(adBriefs)
        .set({ ...definedOnly(patch), updatedAt: new Date() })
        .where(eq(adBriefs.id, id))
        .returning();
      return rows[0] ? rowToBriefRecord(rows[0]) : null;
    },

    async findBriefById(id) {
      const rows = await db.select().from(adBriefs).where(eq(adBriefs.id, id)).limit(1);
      return rows[0] ? rowToBriefRecord(rows[0]) : null;
    },

    async listBriefsOwned(userId) {
      const rows = await db
        .select()
        .from(adBriefs)
        .where(eq(adBriefs.userId, userId))
        .orderBy(desc(adBriefs.createdAt));
      return rows.map(rowToBriefRecord);
    },

    async createAvatar(input) {
      const [row] = await db
        .insert(avatars)
        .values({
          userId: input.userId,
          name: input.name,
          imageRef: input.imageRef,
          imageRefs: input.imageRefs ?? null,
          voiceId: input.voiceId,
          locale: input.locale ?? 'en-US',
          gender: input.gender ?? 'female',
        })
        .returning();
      return rowToAvatarRecord(row);
    },

    async findAvatarById(id) {
      const rows = await db.select().from(avatars).where(eq(avatars.id, id)).limit(1);
      return rows[0] ? rowToAvatarRecord(rows[0]) : null;
    },

    async listAvatarsOwned(userId) {
      const rows = await db
        .select()
        .from(avatars)
        .where(eq(avatars.userId, userId))
        .orderBy(desc(avatars.createdAt));
      return rows.map(rowToAvatarRecord);
    },

    async setAvatarStatus(id, status: AvatarStatus) {
      const rows = await db
        .update(avatars)
        .set({ status, updatedAt: new Date() })
        .where(eq(avatars.id, id))
        .returning();
      return rows[0] ? rowToAvatarRecord(rows[0]) : null;
    },
  };
}

/** In-memory fake — same contract, no DB. Used by the HTTP acceptance tests. */
export function createInMemoryAdsRepository(): AdsRepository {
  const briefs = new Map<string, AdBriefRecord>();
  const avatarStore = new Map<string, AvatarRecord>();

  return {
    async createBrief(input) {
      const now = new Date();
      const record: AdBriefRecord = {
        id: randomUUID(),
        userId: input.userId,
        title: input.title,
        platform: input.platform,
        balanceCents: input.balanceCents,
        lengthSeconds: input.lengthSeconds ?? 59,
        endCardSlogan: input.endCardSlogan,
        endCardIconRef: input.endCardIconRef ?? null,
        musicRef: input.musicRef ?? null,
        disclaimerText: input.disclaimerText ?? 'Earnings are not guaranteed. Results may vary.',
        renderOverlays: input.renderOverlays ?? true,
        beats: input.beats,
        lintViolations: input.lintViolations,
        status: input.status,
        avatarV1Id: null,
        avatarV2Id: null,
        createdAt: now,
        updatedAt: now,
      };
      briefs.set(record.id, record);
      return record;
    },

    async updateBrief(id, patch) {
      const current = briefs.get(id);
      if (!current) return null;
      const next = { ...current, ...definedOnly(patch), updatedAt: new Date() };
      briefs.set(id, next);
      return next;
    },

    async findBriefById(id) {
      return briefs.get(id) ?? null;
    },

    async listBriefsOwned(userId) {
      return [...briefs.values()]
        .filter((b) => b.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async createAvatar(input) {
      const now = new Date();
      const record: AvatarRecord = {
        id: randomUUID(),
        userId: input.userId,
        name: input.name,
        imageRef: input.imageRef,
        imageRefs: input.imageRefs ?? null,
        voiceId: input.voiceId,
        locale: input.locale ?? 'en-US',
        gender: input.gender ?? 'female',
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      avatarStore.set(record.id, record);
      return record;
    },

    async findAvatarById(id) {
      return avatarStore.get(id) ?? null;
    },

    async listAvatarsOwned(userId) {
      return [...avatarStore.values()]
        .filter((a) => a.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async setAvatarStatus(id, status: AvatarStatus) {
      const current = avatarStore.get(id);
      if (!current) return null;
      const next = { ...current, status, updatedAt: new Date() };
      avatarStore.set(id, next);
      return next;
    },
  };
}
