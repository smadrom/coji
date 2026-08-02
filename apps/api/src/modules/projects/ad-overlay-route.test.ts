/**
 * Acceptance test for GET /projects/:id/ad-overlay — the editor preview's
 * overlay feed. Real Elysia routes via app.handle against in-memory ports
 * (zero DB): the render stage fake supplies the overlay; ownership is the
 * REAL guard (x-user-id escape hatch, see bunfig test preload).
 */
import { describe, expect, test } from 'bun:test';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { Elysia } from 'elysia';
import { projectsRoutes } from './routes.ts';
import { createProjectsService } from './service.ts';

const OVERLAY: RenderAdOverlay = {
  subtitles: [{ from: 0, to: 6, text: 'Line one.' }],
  disclaimerText: 'Earnings are not guaranteed. Results may vary.',
  endCard: { slogan: 'Play. Win. Cash out.', durationS: 4 },
  uiOverlays: [],
  expectedDurationSeconds: 59,
};

function buildApp(overlay: RenderAdOverlay | null, ownerId = 'owner') {
  const repo = {
    async findById(id: string) {
      return {
        id,
        userId: ownerId,
        prompt: 'p',
        status: 'editing',
        audioMode: 'tts',
        script: null,
        voiceId: 'v1',
        audioUrl: null,
        style: 'american',
        locale: 'en-US',
        gender: 'female',
        autoTrimmed: false,
        adBriefId: overlay ? 'aaaaaaaa-0000-0000-0000-000000000001' : null,
        versionLabel: overlay ? 'V1' : null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    },
  };
  const renderStage = {
    async adOverlay() {
      return overlay;
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: minimal structural fakes over the service ports
  const service = createProjectsService(repo as any, undefined, undefined, renderStage as any);
  return new Elysia().use(projectsRoutes(service));
}

const PID = 'aaaaaaaa-0000-0000-0000-0000000000b1'.replace('b1', '02');

describe('GET /projects/:id/ad-overlay', () => {
  test('ad project → 200 + overlay JSON', async () => {
    const app = buildApp(OVERLAY);
    const res = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'owner' },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RenderAdOverlay;
    expect(body.subtitles).toHaveLength(1);
    expect(body.endCard.durationS).toBe(4);
    expect(body.expectedDurationSeconds).toBe(59);
  });

  test('UGC project → 200 + null; cross-user → 404; anon → 401', async () => {
    const app = buildApp(null);
    const res = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'owner' },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();

    const cross = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'attacker' },
      }),
    );
    expect(cross.status).toBe(404);
    const anon = await app.handle(new Request(`http://localhost/projects/${PID}/ad-overlay`));
    expect(anon.status).toBe(401);
  });
});
