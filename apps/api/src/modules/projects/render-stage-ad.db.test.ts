/**
 * DB-backed ad render-stage test (GCO ad-mode). GATED on TEST_DATABASE_URL.
 * Covers: adOverlay lands in the render job payload (subtitle windows from
 * REAL clip durations, amount auto-filled from balanceCents, end card,
 * expected duration), clips are ordered by order_idx, a UGC project gets NO
 * adOverlay, and getProjectRender surfaces the failed job's failureMessage.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { desc, eq } from 'drizzle-orm';
import {
  adBriefs,
  avatars,
  clips,
  creditLedger,
  frames,
  projects,
  providerJobs,
  renders,
  stagePrices,
  uiTemplates,
} from '../../db/tables.ts';
import {
  type TestDb,
  applyMigrations,
  hasTestDb,
  openTestDb,
  truncateAll,
} from '../../db/testing.ts';
import { enqueueExport, getProjectRender } from './render-stage.ts';

const RUN = hasTestDb();
const caller = { userId: 'user_ad_render' };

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

describe.skipIf(!RUN)('ad render stage (DB-backed)', () => {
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
    await db.insert(stagePrices).values([{ stage: 'render', unit: 'per_export', credits: 30 }]);
    await db
      .insert(creditLedger)
      .values({ userId: caller.userId, kind: 'topup', credits: 1000, balanceAfter: 1000 });
    await db.insert(uiTemplates).values({
      kind: 'balance',
      imageRef: 'ui-templates/balance.png',
      textRegion: { x: 140, y: 1420, fontSize: 84 },
    });
  });

  async function seedProject(ad: boolean, opts?: { renderOverlays?: boolean }) {
    let briefId: string | null = null;
    if (ad) {
      const [avatar] = await db
        .insert(avatars)
        .values({
          userId: caller.userId,
          name: 'A1',
          imageRef: 'avatars/1.png',
          voiceId: 'v1',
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
          lengthSeconds: 59,
          endCardSlogan: 'Play. Win. Cash out.',
          musicRef: 'music/t.mp3',
          disclaimerText: 'Earnings are not guaranteed. Results may vary.',
          renderOverlays: opts?.renderOverlays ?? true,
          beats: BEATS,
          status: 'in_production',
          avatarV1Id: avatar!.id,
        })
        .returning();
      briefId = brief!.id;
    }
    const [project] = await db
      .insert(projects)
      .values({
        userId: caller.userId,
        prompt: 'Big Secret',
        status: 'clips_ready',
        audioMode: 'tts',
        voiceId: 'v1',
        adBriefId: briefId,
        versionLabel: ad ? 'V1' : null,
      })
      .returning();
    const [frame] = await db
      .insert(frames)
      .values({ projectId: project!.id, idx: 0, imageRef: 'avatars/1.png', status: 'completed' })
      .returning();
    // Insert OUT OF order to prove the export ordering is order_idx-driven.
    // Absolute http video_url passes signing through unchanged (no storage).
    await db.insert(clips).values([
      {
        frameId: frame!.id,
        script: 'Line two.',
        orderIdx: 1,
        videoUrl: 'https://cdn.example/b.mp4',
        durationSeconds: 6,
        status: 'completed',
      },
      {
        frameId: frame!.id,
        script: 'Line one.',
        orderIdx: 0,
        videoUrl: 'https://cdn.example/a.mp4',
        durationSeconds: 6,
        status: 'completed',
      },
    ]);
    return { projectId: project!.id, briefId };
  }

  test('ad export → payload.composition.adOverlay with real timeline + amount; clips in order_idx', async () => {
    const { projectId } = await seedProject(true);
    const res = await enqueueExport(db, { caller, projectId });
    expect(res.status).toBe('enqueued');

    const [job] = await db
      .select()
      .from(providerJobs)
      .where(eq(providerJobs.kind, 'render'))
      .orderBy(desc(providerJobs.createdAt))
      .limit(1);
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    const compClips = composition.clips as { videoUrl: string }[];
    expect(compClips.map((c) => c.videoUrl)).toEqual([
      'https://cdn.example/a.mp4',
      'https://cdn.example/b.mp4',
    ]);

    const overlay = composition.adOverlay as {
      subtitles: { from: number; to: number; text: string }[];
      disclaimerText: string;
      musicUrl?: string;
      endCard: { slogan: string; durationS: number };
      uiOverlays: { from: number; to: number; amountText: string; region: { x: number } }[];
      expectedDurationSeconds: number;
    };
    expect(overlay.subtitles).toEqual([
      { from: 0, to: 6, text: 'Line one.' },
      { from: 6, to: 12, text: 'Line two.' },
    ]);
    expect(overlay.disclaimerText).toBe('Earnings are not guaranteed. Results may vary.');
    expect(overlay.endCard).toMatchObject({ slogan: 'Play. Win. Cash out.', durationS: 4 });
    expect(overlay.expectedDurationSeconds).toBe(59);
    expect(overlay.uiOverlays).toHaveLength(1);
    expect(overlay.uiOverlays[0]).toMatchObject({ from: 6, to: 12, amountText: '$42.00' });
    expect(overlay.uiOverlays[0]!.region.x).toBe(140);
    // Music + template keys are signed for the server-side fetch.
    expect(overlay.musicUrl).toContain('music');
  });

  test('UGC export → no adOverlay (behaviour unchanged)', async () => {
    const { projectId } = await seedProject(false);
    await enqueueExport(db, { caller, projectId });
    const [job] = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'render'));
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    expect(composition.adOverlay).toBeUndefined();
  });

  test('identity selection (editor default order) → adOverlay present; per-entry trims map by clipId', async () => {
    const { projectId } = await seedProject(true);
    const clipRows = await db.select().from(clips).orderBy(clips.orderIdx);
    const [first, second] = clipRows;
    // The web editor ALWAYS sends an explicit selection; a default-order one
    // (same ids, same sequence, none omitted) must still build the overlay.
    const res = await enqueueExport(db, {
      caller,
      projectId,
      clips: [{ clipId: first!.id, startFrom: 30, endAt: 150 }, { clipId: second!.id }],
    });
    expect(res.status).toBe('enqueued');

    const [job] = await db
      .select()
      .from(providerJobs)
      .where(eq(providerJobs.kind, 'render'))
      .orderBy(desc(providerJobs.createdAt))
      .limit(1);
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    // Default clip order preserved; the trim lands on the first clip's input.
    const compClips = composition.clips as {
      videoUrl: string;
      startFrom?: number;
      endAt?: number;
    }[];
    expect(compClips).toEqual([
      { videoUrl: 'https://cdn.example/a.mp4', startFrom: 30, endAt: 150 },
      { videoUrl: 'https://cdn.example/b.mp4' },
    ]);

    const overlay = composition.adOverlay as {
      subtitles: { from: number; to: number; text: string }[];
      uiOverlays: { from: number; to: number }[];
    };
    expect(overlay).toBeDefined();
    // (150-30)/30 = 4s trimmed first window; the second clip keeps its real 6s.
    expect(overlay.subtitles).toEqual([
      { from: 0, to: 4, text: 'Line one.' },
      { from: 4, to: 10, text: 'Line two.' },
    ]);
    expect(overlay.uiOverlays[0]).toMatchObject({ from: 4, to: 10 });
  });

  test('reordered selection → no adOverlay (plain concat preserved)', async () => {
    const { projectId } = await seedProject(true);
    const clipRows = await db.select().from(clips).orderBy(clips.orderIdx);
    const [first, second] = clipRows;
    await enqueueExport(db, {
      caller,
      projectId,
      clips: [{ clipId: second!.id }, { clipId: first!.id }],
    });
    const [job] = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'render'));
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    const compClips = composition.clips as { videoUrl: string }[];
    expect(compClips.map((c) => c.videoUrl)).toEqual([
      'https://cdn.example/b.mp4',
      'https://cdn.example/a.mp4',
    ]);
    expect(composition.adOverlay).toBeUndefined();
  });

  test('clean montage (renderOverlays=false) → default export has NO adOverlay, clips still stitch', async () => {
    const { projectId } = await seedProject(true, { renderOverlays: false });
    const res = await enqueueExport(db, { caller, projectId });
    expect(res.status).toBe('enqueued');

    const [job] = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'render'));
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    // Plain concat output — the runner skips QC automatically (QC keys off adOverlay).
    expect(composition.adOverlay).toBeUndefined();
    const compClips = composition.clips as { videoUrl: string }[];
    expect(compClips.map((c) => c.videoUrl)).toEqual([
      'https://cdn.example/a.mp4',
      'https://cdn.example/b.mp4',
    ]);
  });

  test('clean montage (renderOverlays=false) → identity-selection export has NO adOverlay', async () => {
    const { projectId } = await seedProject(true, { renderOverlays: false });
    const clipRows = await db.select().from(clips).orderBy(clips.orderIdx);
    // The editor always sends an explicit selection; a default-order one would
    // normally build the overlay — a clean-montage brief never does.
    const res = await enqueueExport(db, {
      caller,
      projectId,
      clips: clipRows.map((c) => ({ clipId: c.id })),
    });
    expect(res.status).toBe('enqueued');

    const [job] = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'render'));
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    expect(composition.adOverlay).toBeUndefined();
    const compClips = composition.clips as { videoUrl: string }[];
    expect(compClips.map((c) => c.videoUrl)).toEqual([
      'https://cdn.example/a.mp4',
      'https://cdn.example/b.mp4',
    ]);
  });

  test('getProjectRender surfaces the failed render job’s failureMessage', async () => {
    const { projectId } = await seedProject(false);
    await db.insert(renders).values({ projectId, status: 'failed' });
    const failureMessage = JSON.stringify([{ rule: 'fps', expected: '30', actual: '24.00' }]);
    await db.insert(providerJobs).values({
      projectId,
      kind: 'render',
      provider: 'ffmpeg',
      status: 'failed',
      attempts: 0,
      idempotencyKey: `render:${projectId}:0`,
      payload: {},
      result: { status: 'failed', failureMessage },
    });
    const view = await getProjectRender(db, projectId);
    expect(view!.status).toBe('failed');
    expect(view!.failureMessage).toBe(failureMessage);
  });
});
