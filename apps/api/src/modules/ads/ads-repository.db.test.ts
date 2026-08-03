/**
 * DB-backed round-trip for the ads repository (GCO ad-mode).
 * GATED on TEST_DATABASE_URL / DATABASE_URL; skipped without a Postgres.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import {
  type TestDb,
  applyMigrations,
  hasTestDb,
  openTestDb,
  truncateAll,
} from '../../db/testing.ts';
import { createDbAdsRepository } from './repository.ts';

const RUN = hasTestDb();

const BEATS: AdBeat[] = [
  {
    idx: 1,
    timeFrom: 0,
    timeTo: 7,
    voLine: 'Line one.',
    avatarAction: 'talks',
    uiTemplate: 'none',
  },
  {
    idx: 2,
    timeFrom: 7,
    timeTo: 14,
    voLine: 'Line two.',
    avatarAction: 'shows phone',
    uiTemplate: 'balance',
  },
];

describe.skipIf(!RUN)('ads repository (DB-backed)', () => {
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

  function repo() {
    return createDbAdsRepository(db);
  }

  test('brief create → findById round-trip preserves beats + lint fields', async () => {
    const created = await repo().createBrief({
      userId: 'u1',
      title: 'Big Secret',
      platform: 'google',
      balanceCents: 840,
      lengthSeconds: 59,
      endCardSlogan: 'Play. Win. Cash out.',
      endCardIconRef: null,
      musicRef: 'music/t.mp3',
      disclaimerText: 'Earnings are not guaranteed. Results may vary.',
      beats: BEATS,
      status: 'ready',
      lintViolations: [{ rule: 'music_missing', severity: 'warning', message: 'x' }],
    });
    const found = await repo().findBriefById(created.id);
    expect(found).not.toBeNull();
    expect(found!.platform).toBe('google');
    expect(found!.balanceCents).toBe(840);
    expect(found!.beats).toEqual(BEATS);
    expect(found!.status).toBe('ready');
    expect(found!.lintViolations).toHaveLength(1);
    expect(found!.avatarV1Id).toBeNull();
  });

  test('listBriefsOwned returns only the caller’s briefs, newest first', async () => {
    const base = {
      title: 't',
      platform: 'applovin' as const,
      balanceCents: 100,
      endCardSlogan: 's',
      beats: BEATS,
      status: 'ready' as const,
      lintViolations: [],
    };
    await repo().createBrief({ ...base, userId: 'u1', title: 'first' });
    await repo().createBrief({ ...base, userId: 'u1', title: 'second' });
    await repo().createBrief({ ...base, userId: 'u2', title: 'other' });
    const mine = await repo().listBriefsOwned('u1');
    expect(mine.map((b) => b.title)).toEqual(['second', 'first']);
    expect(await repo().listBriefsOwned('nobody')).toEqual([]);
  });

  test('updateBrief patches fields, clears nullable ones, bumps status', async () => {
    const created = await repo().createBrief({
      userId: 'u1',
      title: 't',
      platform: 'applovin',
      balanceCents: 100,
      endCardSlogan: 's',
      musicRef: 'music/t.mp3',
      beats: BEATS,
      status: 'ready',
      lintViolations: [],
    });
    const updated = await repo().updateBrief(created.id, {
      title: 't2',
      musicRef: null, // explicit clear
      status: 'lint_failed',
      lintViolations: [{ rule: 'banned_phrase', severity: 'error', beatIdx: 1, message: 'bad' }],
      avatarV1Id: null,
    });
    expect(updated!.title).toBe('t2');
    expect(updated!.musicRef).toBeNull();
    expect(updated!.status).toBe('lint_failed');
    expect(
      await repo().updateBrief('00000000-0000-0000-0000-000000000099', { title: 'x' }),
    ).toBeNull();
  });

  test('avatar create → setAvatarStatus; listAvatarsOwned filters by owner', async () => {
    const a = await repo().createAvatar({
      userId: 'u1',
      name: 'Nassir',
      imageRef: 'avatars/1.png',
      voiceId: 'voice_1',
    });
    expect(a.status).toBe('pending');
    expect(a.locale).toBe('en-US');
    const approved = await repo().setAvatarStatus(a.id, 'approved');
    expect(approved!.status).toBe('approved');
    await repo().createAvatar({
      userId: 'u2',
      name: 'Other',
      imageRef: 'avatars/2.png',
      voiceId: 'v2',
    });
    const mine = await repo().listAvatarsOwned('u1');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.name).toBe('Nassir');
  });

  test('renderOverlays + imageRefs round-trip (defaults true / null)', async () => {
    const base = {
      userId: 'u1',
      title: 't',
      platform: 'applovin' as const,
      balanceCents: 100,
      endCardSlogan: 's',
      beats: BEATS,
      status: 'ready' as const,
      lintViolations: [],
    };
    const def = await repo().createBrief(base);
    expect(def.renderOverlays).toBe(true);
    const clean = await repo().createBrief({ ...base, renderOverlays: false });
    expect(clean.renderOverlays).toBe(false);
    expect((await repo().findBriefById(clean.id))!.renderOverlays).toBe(false);
    const flipped = await repo().updateBrief(def.id, { renderOverlays: false });
    expect(flipped!.renderOverlays).toBe(false);

    const plainAvatar = await repo().createAvatar({
      userId: 'u1',
      name: 'Plain',
      imageRef: 'avatars/1.png',
      voiceId: 'v1',
    });
    expect(plainAvatar.imageRefs).toBeNull();
    const multi = await repo().createAvatar({
      userId: 'u1',
      name: 'Multi',
      imageRef: 'avatars/m.png',
      imageRefs: ['avatars/m-2.png', 'avatars/m-3.png'],
      voiceId: 'v2',
    });
    expect(multi.imageRefs).toEqual(['avatars/m-2.png', 'avatars/m-3.png']);
    expect((await repo().findAvatarById(multi.id))!.imageRefs).toEqual([
      'avatars/m-2.png',
      'avatars/m-3.png',
    ]);
  });
});
