/**
 * DB-backed test for the ad-production fan-out (GCO ad-mode).
 * GATED on TEST_DATABASE_URL / DATABASE_URL. Uses Noop providers + local-fs
 * storage — zero paid calls. Covers:
 *   - start → 2 projects in `composing` (voice locked from the avatar), K=3
 *     angle-variant frames each (primary imageRef + 2 extra imageRefs), 9 clips
 *     each in beat order alternating frames i % 3 with the beat's avatarAction,
 *     18 animation jobs + holds (payload carries prompt + resolution/aspectRatio);
 *   - drain + reconcile → both projects reach clips_ready;
 *   - idempotent re-start (same project ids, no extra jobs/holds);
 *   - insufficient balance → InsufficientCreditsError, zero projects created.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import {
  LocalFilesystemStorageProvider,
  NoopAnimationProvider,
  NoopImageProvider,
  NoopRenderProvider,
} from '@coji/shared/providers';
import type { Providers } from '@coji/shared/providers';
import { and, eq, inArray } from 'drizzle-orm';
import {
  adBriefs,
  avatars,
  clips,
  creditLedger,
  frames,
  projects,
  providerJobs,
  stagePrices,
} from '../../db/tables.ts';
import {
  type TestDb,
  applyMigrations,
  hasTestDb,
  openTestDb,
  rejectionOf,
  truncateAll,
} from '../../db/testing.ts';
import { balance } from '../credits/ledger.ts';
import { reconcileOnce } from '../jobs/reconciler.ts';
import { type RunnerDb, runOnce } from '../jobs/runner.ts';
import { InsufficientCreditsError } from '../projects/image-stage.ts';
import { createDbAdProduction } from './production.ts';
import type { AdBriefRecord, AvatarRecord } from './service.ts';

const RUN = hasTestDb();
const PER_CLIP = 5;
const caller = { userId: 'user_ads' };

/** Drain all claimable jobs (submit pass) then reconcile (resolve pass), N times. */
async function drainAndReconcile(db: RunnerDb, providers: Providers, rounds = 3) {
  for (let r = 0; r < rounds; r++) {
    while ((await runOnce(db, { instanceId: 'inst', leaseTtlMs: 60_000, providers })) !== null) {
      /* drain submits */
    }
    await reconcileOnce(db, { providers, staleMs: 0, maxAgeMs: 60 * 60_000 });
  }
}

function makeBeats(): AdBeat[] {
  // Deliberately SHUFFLED — clips must come out in idx order.
  const lines = [
    'Okay, I have to show you guys something real quick.',
    'I finally downloaded this app called Game Cashouts.',
    'You just play simple little games while you wait.',
    'Last week I cashed out for the first time ever.',
    'Let me show you the balance on my screen right here.',
    'The cashout took like a day to hit my account.',
    'And here is the PayPal notification, just came through.',
    'If you want to try it, the download is totally free.',
    'Seriously, just check it out and thank me later.',
  ];
  const beats = lines.map((voLine, i) => ({
    idx: i + 1,
    timeFrom: i * 6.5,
    timeTo: (i + 1) * 6.5,
    voLine,
    // Distinct per beat so the per-clip avatar_action mapping is observable.
    avatarAction: `action ${i + 1}`,
    uiTemplate: (i === 4 ? 'balance' : i === 6 ? 'paypal' : 'none') as AdBeat['uiTemplate'],
  }));
  return beats.reverse();
}

describe.skipIf(!RUN)('ad production (DB-backed)', () => {
  let db: TestDb;
  let client: ReturnType<typeof openTestDb>['client'];

  const providers: Providers = {
    image: new NoopImageProvider(),
    animation: new NoopAnimationProvider(),
    render: new NoopRenderProvider(),
    storage: new LocalFilesystemStorageProvider({ baseDir: '.omc/tmp/storage-test-ads' }),
  };

  beforeAll(async () => {
    ({ db, client } = openTestDb());
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await truncateAll(client);
    await db
      .insert(stagePrices)
      .values([{ stage: 'animation', unit: 'per_clip', credits: PER_CLIP }]);
  });

  async function seedBriefWithAvatars(topup = 1000) {
    const [v1] = await db
      .insert(avatars)
      .values({
        userId: caller.userId,
        name: 'A1',
        imageRef: 'avatars/1.png',
        imageRefs: ['avatars/1-b.png', 'avatars/1-c.png'],
        voiceId: 'voice_1',
        status: 'approved',
      })
      .returning();
    const [v2] = await db
      .insert(avatars)
      .values({
        userId: caller.userId,
        name: 'A2',
        imageRef: 'avatars/2.png',
        imageRefs: ['avatars/2-b.png', 'avatars/2-c.png'],
        voiceId: 'voice_2',
        status: 'approved',
      })
      .returning();
    const [brief] = await db
      .insert(adBriefs)
      .values({
        userId: caller.userId,
        title: 'Big Secret',
        platform: 'applovin',
        balanceCents: 4200,
        endCardSlogan: 'Play. Win. Cash out.',
        beats: makeBeats(),
        status: 'ready',
      })
      .returning();
    if (topup > 0) {
      await db
        .insert(creditLedger)
        .values({ userId: caller.userId, kind: 'topup', credits: topup, balanceAfter: topup });
    }
    return { brief: brief as AdBriefRecord, v1: v1 as AvatarRecord, v2: v2 as AvatarRecord };
  }

  test('start → V1/V2 projects with locked voice, 3 angle frames, 9 ordered clips (frame i%3 + action), jobs + holds; drain → clips_ready', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars();
    const production = createDbAdProduction(db);
    const { projectV1Id, projectV2Id } = await production.startVersions({
      caller,
      brief,
      avatars: { v1, v2 },
    });
    expect(projectV1Id).not.toBe(projectV2Id);

    // Projects: animating (start enqueued the jobs), voice locked, ad fields set.
    const rows = await db.select().from(projects).where(eq(projects.adBriefId, brief.id));
    expect(rows).toHaveLength(2);
    const p1 = rows.find((p) => p.versionLabel === 'V1')!;
    const p2 = rows.find((p) => p.versionLabel === 'V2')!;
    expect(p1.status).toBe('animating'); // enqueueAnimation moved it past composing
    expect(p1.voiceId).toBe('voice_1');
    expect(p1.avatarId).toBe(v1.id);
    expect(p2.voiceId).toBe('voice_2');

    // K=3 angle-variant frames per project (primary + 2 extras), 9 clips in idx
    // order alternating frames i % 3 and carrying the beat's avatarAction.
    for (const [project, avatar] of [
      [p1, v1],
      [p2, v2],
    ] as const) {
      const frameRows = await db
        .select()
        .from(frames)
        .where(eq(frames.projectId, project.id))
        .orderBy(frames.idx);
      expect(frameRows).toHaveLength(3);
      expect(frameRows.map((f) => f.imageRef)).toEqual([
        avatar.imageRef,
        ...(avatar.imageRefs ?? []),
      ]);
      expect(frameRows.map((f) => f.caption)).toEqual([
        `${avatar.name} angle 0`,
        `${avatar.name} angle 1`,
        `${avatar.name} angle 2`,
      ]);
      expect(frameRows.every((f) => f.status === 'completed')).toBe(true);

      const clipRows = await db
        .select()
        .from(clips)
        .where(
          inArray(
            clips.frameId,
            frameRows.map((f) => f.id),
          ),
        )
        .orderBy(clips.orderIdx);
      expect(clipRows).toHaveLength(9);
      expect(clipRows.map((c) => c.orderIdx)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(clipRows[0]!.script).toBe('Okay, I have to show you guys something real quick.');
      expect(clipRows[4]!.script).toContain('balance on my screen');
      // Angle alternation: clip at sorted position i animates frame idx i % 3
      // (adjacent beats never share an angle) and keeps the beat's action.
      for (const [i, clip] of clipRows.entries()) {
        expect(clip.frameId).toBe(frameRows[i % 3]!.id);
        expect(clip.avatarAction).toBe(`action ${i + 1}`);
      }
    }

    // 18 animation jobs, payload carries resolution/aspectRatio (Task 8) and the
    // beat's avatarAction as the provider prompt.
    const jobs = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'animation'));
    expect(jobs).toHaveLength(18);
    expect(jobs[0]!.payload.resolution).toBe('1080p');
    expect(jobs[0]!.payload.aspectRatio).toBe('9:16');
    const actionByClipId = new Map(
      (await db.select().from(clips)).map((c) => [c.id, c.avatarAction] as const),
    );
    for (const job of jobs) {
      const action = actionByClipId.get(String(job.payload.clipId));
      expect(action).toMatch(/^action \d+$/);
      expect(job.payload.prompt).toBe(action);
    }

    // Holds: 2 × 9 × per_clip.
    expect(await db.transaction((tx) => balance(tx, caller.userId))).toBe(1000 - 18 * PER_CLIP);

    // Both projects settle to clips_ready on Noop providers.
    await drainAndReconcile(db as unknown as RunnerDb, providers);
    for (const id of [p1.id, p2.id]) {
      const [p] = await db.select().from(projects).where(eq(projects.id, id));
      expect(p!.status).toBe('clips_ready');
      expect(p!.creditsSpent).toBe(9 * PER_CLIP);
    }

    // versionProjects exposes the fan-out for the brief page, V1 before V2.
    const versions = await production.versionProjects(brief.id);
    expect(versions).toHaveLength(2);
    expect(versions.map((v) => v.versionLabel)).toEqual(['V1', 'V2']);
    expect(versions.find((v) => v.versionLabel === 'V1')!.status).toBe('clips_ready');
    expect(versions.find((v) => v.versionLabel === 'V2')!.projectId).toBe(projectV2Id);
  });

  test('idempotent re-start → same project ids, no extra jobs or holds', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars();
    const production = createDbAdProduction(db);
    const first = await production.startVersions({ caller, brief, avatars: { v1, v2 } });
    const second = await production.startVersions({ caller, brief, avatars: { v1, v2 } });
    expect(second).toEqual(first);
    expect(await db.select().from(projects).where(eq(projects.adBriefId, brief.id))).toHaveLength(
      2,
    );
    expect(
      await db
        .select()
        .from(providerJobs)
        .where(and(eq(providerJobs.kind, 'animation'))),
    ).toHaveLength(18);
    expect(await db.transaction((tx) => balance(tx, caller.userId))).toBe(1000 - 18 * PER_CLIP);
  });

  test('insufficient balance → InsufficientCreditsError, zero projects created', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars(10); // 10 < 18 × 5
    const production = createDbAdProduction(db);
    // rejectionOf, not expect().rejects: the promise depends on postgres-js
    // socket I/O, which bun:test's .rejects event-loop block can deadlock.
    const err = await rejectionOf(production.startVersions({ caller, brief, avatars: { v1, v2 } }));
    expect(err).toBeInstanceOf(InsufficientCreditsError);
    expect(await db.select().from(projects).where(eq(projects.adBriefId, brief.id))).toHaveLength(
      0,
    );
  });
});
