/**
 * HTTP acceptance tests for the ads routes (GCO ad-mode).
 * Real Elysia routes via app.handle against the in-memory repo + fake
 * production + fake photo store. Zero DB, zero paid API.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { Elysia } from 'elysia';
import { createInMemoryAdsRepository } from './repository.ts';
import { adsRoutes } from './routes.ts';
import type { AdBriefDto, AvatarDto } from './schema.ts';
import { type AdProductionPort, createAdsService } from './service.ts';

function cleanBeats(): AdBeat[] {
  return [
    {
      idx: 1,
      timeFrom: 0,
      timeTo: 7,
      voLine: 'Okay, I have to show you guys something real quick before my laundry is done.',
      avatarAction: 'talks to camera',
      uiTemplate: 'none',
    },
    {
      idx: 2,
      timeFrom: 7,
      timeTo: 14,
      voLine: 'I finally downloaded this app called Game Cashouts and it actually works.',
      avatarAction: 'holds phone',
      uiTemplate: 'none',
    },
    {
      idx: 3,
      timeFrom: 14,
      timeTo: 21,
      voLine: 'You just play simple little games while you wait, and it adds up over time.',
      avatarAction: 'plays on phone',
      uiTemplate: 'none',
    },
    {
      idx: 4,
      timeFrom: 21,
      timeTo: 28,
      voLine: 'Last week I cashed out for the first time and it felt unreal honestly.',
      avatarAction: 'smiles',
      uiTemplate: 'none',
    },
    {
      idx: 5,
      timeFrom: 28,
      timeTo: 35,
      voLine: 'Let me show you the balance on my screen right here, see that?',
      avatarAction: 'shows phone',
      uiTemplate: 'balance',
    },
    {
      idx: 6,
      timeFrom: 35,
      timeTo: 42,
      voLine: 'The cashout took like a day to hit my account, super smooth process.',
      avatarAction: 'talks',
      uiTemplate: 'none',
    },
    {
      idx: 7,
      timeFrom: 42,
      timeTo: 49,
      voLine: 'And here is the PayPal notification, it literally just came through.',
      avatarAction: 'shows phone',
      uiTemplate: 'paypal',
    },
    {
      idx: 8,
      timeFrom: 49,
      timeTo: 55,
      voLine: 'If you want to try it, the download is free and takes ten seconds.',
      avatarAction: 'points down',
      uiTemplate: 'none',
    },
    {
      idx: 9,
      timeFrom: 55,
      timeTo: 59,
      voLine: 'Seriously, just check it out and thank me later, okay?',
      avatarAction: 'waves',
      uiTemplate: 'none',
    },
  ];
}

function cleanBriefBody() {
  return {
    title: 'Big Secret',
    platform: 'applovin',
    balanceCents: 4200,
    endCardSlogan: 'Play. Win. Cash out.',
    musicRef: 'music/t.mp3',
    beats: cleanBeats(),
  };
}

function buildApp() {
  const productionCalls: { briefId: string }[] = [];
  const production: AdProductionPort = {
    async startVersions({ brief }) {
      productionCalls.push({ briefId: brief.id });
      return {
        projectV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        projectV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      };
    },
    async versionProjects() {
      return [
        {
          projectId: 'aaaaaaaa-0000-0000-0000-000000000001',
          versionLabel: 'V1',
          status: 'rendered',
        },
        {
          projectId: 'aaaaaaaa-0000-0000-0000-000000000002',
          versionLabel: 'V2',
          status: 'editing',
        },
      ];
    },
  };
  const service = createAdsService(createInMemoryAdsRepository(), production, {
    signPhoto: (key) => `/signed/${key}`,
  });
  const app = new Elysia().use(
    adsRoutes(service, { put: async () => ({ imageRef: 'avatars/fake.png' }) }),
  );
  return { app, productionCalls };
}

function authHeaders(userId?: string): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (userId) h['x-user-id'] = userId;
  return h;
}

let ctx: ReturnType<typeof buildApp>;

beforeEach(() => {
  ctx = buildApp();
});

async function newBrief(userId = 'owner', body: Record<string, unknown> = cleanBriefBody()) {
  const res = await ctx.app.handle(
    new Request('http://localhost/ads/briefs', {
      method: 'POST',
      headers: authHeaders(userId),
      body: JSON.stringify(body),
    }),
  );
  return { res, brief: (await res.json()) as AdBriefDto };
}

async function newApprovedAvatar(userId = 'owner', name = 'A'): Promise<AvatarDto> {
  const created = await ctx.app.handle(
    new Request('http://localhost/ads/avatars', {
      method: 'POST',
      headers: authHeaders(userId),
      body: JSON.stringify({ name, imageRef: `avatars/${name}.png`, voiceId: `voice_${name}` }),
    }),
  );
  const avatar = (await created.json()) as AvatarDto;
  const approved = await ctx.app.handle(
    new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
      method: 'POST',
      headers: authHeaders(userId),
    }),
  );
  return (await approved.json()) as AvatarDto;
}

describe('POST /ads/briefs', () => {
  test('clean brief → 200 + ready', async () => {
    const { res, brief } = await newBrief();
    expect(res.status).toBe(200);
    expect(brief.status).toBe('ready');
    expect(brief.lintViolations).toEqual([]);
  });

  test('banned phrase → 200 + lint_failed with violations', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const { res, brief } = await newBrief('owner', body);
    expect(res.status).toBe(200);
    expect(brief.status).toBe('lint_failed');
    expect(brief.lintViolations!.some((v) => v.rule === 'banned_phrase')).toBe(true);
  });

  test('invalid body → 422; unauthenticated → 401', async () => {
    const bad = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ title: 'x' }),
      }),
    );
    expect(bad.status).toBe(422);
    const anon = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cleanBriefBody()),
      }),
    );
    expect(anon.status).toBe(401);
  });
});

describe('GET /ads/briefs + /:id', () => {
  test('list is owner-scoped; cross-user get → 404; unknown → 404', async () => {
    const { brief } = await newBrief('owner');
    const list = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', { headers: authHeaders('owner') }),
    );
    expect(((await list.json()) as AdBriefDto[]).length).toBe(1);
    const foreign = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', { headers: authHeaders('attacker') }),
    );
    expect(((await foreign.json()) as AdBriefDto[]).length).toBe(0);
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}`, { headers: authHeaders('attacker') }),
    );
    expect(cross.status).toBe(404);
    const unknown = await ctx.app.handle(
      new Request('http://localhost/ads/briefs/00000000-0000-0000-0000-000000000099', {
        headers: authHeaders('owner'),
      }),
    );
    expect(unknown.status).toBe(404);
  });
});

describe('PUT /ads/briefs/:id', () => {
  test('update re-lints (fix → ready)', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'easy money, seriously.';
    const { brief } = await newBrief('owner', body);
    expect(brief.status).toBe('lint_failed');
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}`, {
        method: 'PUT',
        headers: authHeaders('owner'),
        body: JSON.stringify({ beats: cleanBeats() }),
      }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as AdBriefDto).status).toBe('ready');
  });
});

describe('POST /ads/briefs/:id/start', () => {
  test('lint_failed brief → 409', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'easy money, seriously.';
    const { brief } = await newBrief('owner', body);
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({
          avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
          avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
        }),
      }),
    );
    expect(res.status).toBe(409);
  });

  test('same avatar twice → 422; pending avatar → 422', async () => {
    const { brief } = await newBrief();
    const a = await newApprovedAvatar('owner', 'A1');
    const same = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a.id, avatarV2Id: a.id }),
      }),
    );
    expect(same.status).toBe(422);

    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'P', imageRef: 'avatars/p.png', voiceId: 'vp' }),
      }),
    );
    const pending = (await created.json()) as AvatarDto;
    const pendRes = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a.id, avatarV2Id: pending.id }),
      }),
    );
    expect(pendRes.status).toBe(422);
  });

  test('success → 200 + project ids; production port called; brief in_production', async () => {
    const { brief } = await newBrief();
    const a1 = await newApprovedAvatar('owner', 'A1');
    const a2 = await newApprovedAvatar('owner', 'A2');
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a1.id, avatarV2Id: a2.id }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { projectV1Id: string; projectV2Id: string; status: string };
    expect(body.status).toBe('in_production');
    expect(body.projectV1Id).toBe('aaaaaaaa-0000-0000-0000-000000000001');
    expect(ctx.productionCalls).toEqual([{ briefId: brief.id }]);
  });
});

describe('GET /ads/briefs/:id/projects', () => {
  test('owner → 200 + version rows; cross-user → 404', async () => {
    const { brief } = await newBrief();
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/projects`, {
        headers: authHeaders('owner'),
      }),
    );
    expect(res.status).toBe(200);
    const rows = (await res.json()) as {
      projectId: string;
      versionLabel: string;
      status: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.versionLabel).toBe('V1');
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/projects`, {
        headers: authHeaders('attacker'),
      }),
    );
    expect(cross.status).toBe(404);
  });
});

describe('avatars routes', () => {
  test('create → pending; approve → approved; photo upload → imageRef; bad type → 415', async () => {
    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'Nassir', imageRef: 'avatars/1.png', voiceId: 'v1' }),
      }),
    );
    expect(created.status).toBe(200);
    const avatar = (await created.json()) as AvatarDto;
    expect(avatar.status).toBe('pending');
    expect(avatar.imageUrl).toBe('/signed/avatars/1.png');

    const approved = await ctx.app.handle(
      new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
        method: 'POST',
        headers: authHeaders('owner'),
      }),
    );
    expect(((await approved.json()) as AvatarDto).status).toBe('approved');

    const photo = await ctx.app.handle(
      new Request('http://localhost/ads/avatars/photo', {
        method: 'POST',
        headers: { 'content-type': 'image/png', 'x-user-id': 'owner' },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }),
    );
    expect(photo.status).toBe(200);
    expect(((await photo.json()) as { imageRef: string }).imageRef).toBe('avatars/fake.png');

    const badType = await ctx.app.handle(
      new Request('http://localhost/ads/avatars/photo', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-user-id': 'owner' },
        body: 'hello',
      }),
    );
    expect(badType.status).toBe(415);
  });

  test('cross-user approve → 404; unauthenticated list → 401', async () => {
    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'N', imageRef: 'avatars/1.png', voiceId: 'v1' }),
      }),
    );
    const avatar = (await created.json()) as AvatarDto;
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
        method: 'POST',
        headers: authHeaders('attacker'),
      }),
    );
    expect(cross.status).toBe(404);
    const anon = await ctx.app.handle(new Request('http://localhost/ads/avatars'));
    expect(anon.status).toBe(401);
  });
});
