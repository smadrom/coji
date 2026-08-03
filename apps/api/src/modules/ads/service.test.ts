/**
 * Unit tests for the ads service — in-memory repository + fake production port.
 * Zero DB, zero paid calls.
 */
import { describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { OwnershipError } from '../auth/context.ts';
import { createInMemoryAdsRepository } from './repository.ts';
import {
  AdBriefNotFoundError,
  type AdProductionPort,
  AvatarNotApprovedError,
  AvatarNotFoundError,
  BriefLockedError,
  BriefNotReadyError,
  SameAvatarError,
  createAdsService,
} from './service.ts';

const caller = { userId: 'owner' };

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

function cleanBriefInput() {
  return {
    title: 'Big Secret',
    platform: 'applovin' as const,
    balanceCents: 4200,
    endCardSlogan: 'Play. Win. Cash out.',
    musicRef: 'music/t.mp3',
    beats: cleanBeats(),
  };
}

function makeProduction(): AdProductionPort & { calls: { briefId: string }[] } {
  const calls: { briefId: string }[] = [];
  return {
    calls,
    async startVersions({ brief }) {
      calls.push({ briefId: brief.id });
      return {
        projectV1Id: 'aaaaaaaa-0000-0000-0000-0000000000v1'.replace('v1', '01'),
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
}

function build() {
  const repo = createInMemoryAdsRepository();
  const production = makeProduction();
  const service = createAdsService(repo, production);
  return { repo, production, service };
}

describe('briefs + lint', () => {
  test('clean brief → ready with zero violations', async () => {
    const { service } = build();
    const dto = await service.createBrief(caller, cleanBriefInput());
    expect(dto.status).toBe('ready');
    expect(dto.lintViolations).toEqual([]);
    expect(dto.lengthSeconds).toBe(59);
    expect(dto.disclaimerText).toBe('Earnings are not guaranteed. Results may vary.');
  });

  test('banned phrase → lint_failed with the violation stored', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const dto = await service.createBrief(caller, input);
    expect(dto.status).toBe('lint_failed');
    expect(dto.lintViolations!.some((v) => v.rule === 'banned_phrase')).toBe(true);
  });

  test('updateBrief re-lints (fixing the phrase flips back to ready)', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const created = await service.createBrief(caller, input);
    expect(created.status).toBe('lint_failed');
    const updated = await service.updateBrief(caller, created.id, { beats: cleanBeats() });
    expect(updated.status).toBe('ready');
    expect(updated.lintViolations).toEqual([]);
  });

  test('renderOverlays round-trips (default true; false on create; flippable on update)', async () => {
    const { service } = build();
    const def = await service.createBrief(caller, cleanBriefInput());
    expect(def.renderOverlays).toBe(true);
    const clean = await service.createBrief(caller, {
      ...cleanBriefInput(),
      renderOverlays: false,
    });
    expect(clean.renderOverlays).toBe(false);
    const flipped = await service.updateBrief(caller, def.id, { renderOverlays: false });
    expect(flipped.renderOverlays).toBe(false);
  });

  test('getBrief: unknown → 404; cross-user → OwnershipError (404)', async () => {
    const { service } = build();
    const created = await service.createBrief(caller, cleanBriefInput());
    await expect(
      service.getBrief(caller, '00000000-0000-0000-0000-000000000099'),
    ).rejects.toBeInstanceOf(AdBriefNotFoundError);
    await expect(service.getBrief({ userId: 'attacker' }, created.id)).rejects.toBeInstanceOf(
      OwnershipError,
    );
  });
});

describe('start production', () => {
  async function readyBriefWithAvatars() {
    const ctx = build();
    const brief = await ctx.service.createBrief(caller, cleanBriefInput());
    const v1 = await ctx.service.createAvatar(caller, {
      name: 'A1',
      imageRef: 'avatars/1.png',
      voiceId: 'v1',
    });
    const v2 = await ctx.service.createAvatar(caller, {
      name: 'A2',
      imageRef: 'avatars/2.png',
      voiceId: 'v2',
    });
    await ctx.service.setAvatarStatus(caller, v1.id, 'approved');
    await ctx.service.setAvatarStatus(caller, v2.id, 'approved');
    return { ...ctx, brief, v1, v2 };
  }

  test('lint_failed brief → BriefNotReadyError (409)', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'easy money, seriously.';
    const brief = await service.createBrief(caller, input);
    await expect(
      service.start(caller, brief.id, {
        avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      }),
    ).rejects.toBeInstanceOf(BriefNotReadyError);
  });

  test('same avatar for V1 and V2 → SameAvatarError (422)', async () => {
    const { service, brief, v1 } = await readyBriefWithAvatars();
    await expect(
      service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v1.id }),
    ).rejects.toBeInstanceOf(SameAvatarError);
  });

  test('pending avatar → AvatarNotApprovedError (422); unknown → AvatarNotFoundError', async () => {
    const { service, brief, v1, v2 } = await readyBriefWithAvatars();
    const pending = await service.createAvatar(caller, {
      name: 'P',
      imageRef: 'avatars/p.png',
      voiceId: 'vp',
    });
    await expect(
      service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: pending.id }),
    ).rejects.toBeInstanceOf(AvatarNotApprovedError);
    await expect(
      service.start(caller, brief.id, {
        avatarV1Id: v1.id,
        avatarV2Id: '00000000-0000-0000-0000-000000000099',
      }),
    ).rejects.toBeInstanceOf(AvatarNotFoundError);
    const avatarsAfter = await service.listAvatars(caller);
    expect(avatarsAfter.find((a) => a.id === v2.id)?.status).toBe('approved');
  });

  test('success → production port called, brief in_production with avatars persisted', async () => {
    const { service, production, brief, v1, v2 } = await readyBriefWithAvatars();
    const res = await service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v2.id });
    expect(res.status).toBe('in_production');
    expect(res.projectV1Id).toBeTruthy();
    expect(production.calls).toEqual([{ briefId: brief.id }]);
    const after = await service.getBrief(caller, brief.id);
    expect(after.status).toBe('in_production');
    expect(after.avatarV1Id).toBe(v1.id);
    expect(after.avatarV2Id).toBe(v2.id);
  });

  test('in_production brief is locked for edits → BriefLockedError (409)', async () => {
    const { service, brief, v1, v2 } = await readyBriefWithAvatars();
    await service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v2.id });
    await expect(service.updateBrief(caller, brief.id, { title: 'new' })).rejects.toBeInstanceOf(
      BriefLockedError,
    );
  });
});

describe('avatars', () => {
  test('create → pending; approve/reject flip the status', async () => {
    const { service } = build();
    const a = await service.createAvatar(caller, {
      name: 'Nassir',
      imageRef: 'avatars/1.png',
      voiceId: 'v1',
    });
    expect(a.status).toBe('pending');
    expect((await service.setAvatarStatus(caller, a.id, 'approved')).status).toBe('approved');
    expect((await service.setAvatarStatus(caller, a.id, 'rejected')).status).toBe('rejected');
  });

  test('imageRefs round-trip: default null, array when provided', async () => {
    const { service } = build();
    const plain = await service.createAvatar(caller, {
      name: 'P',
      imageRef: 'avatars/p.png',
      voiceId: 'vp',
    });
    expect(plain.imageRefs).toBeNull();
    const multi = await service.createAvatar(caller, {
      name: 'M',
      imageRef: 'avatars/m.png',
      imageRefs: ['avatars/m-2.png', 'avatars/m-3.png'],
      voiceId: 'vm',
    });
    expect(multi.imageRefs).toEqual(['avatars/m-2.png', 'avatars/m-3.png']);
    expect((await service.listAvatars(caller)).find((a) => a.id === multi.id)?.imageRefs).toEqual([
      'avatars/m-2.png',
      'avatars/m-3.png',
    ]);
  });

  test('cross-user approve → OwnershipError; listAvatars is owner-scoped', async () => {
    const { service } = build();
    const a = await service.createAvatar(caller, {
      name: 'N',
      imageRef: 'avatars/1.png',
      voiceId: 'v1',
    });
    await expect(
      service.setAvatarStatus({ userId: 'attacker' }, a.id, 'approved'),
    ).rejects.toBeInstanceOf(OwnershipError);
    expect(await service.listAvatars({ userId: 'attacker' })).toEqual([]);
  });
});

describe('version projects', () => {
  test('owner gets the V1/V2 project ids + statuses; cross-user → OwnershipError', async () => {
    const { service } = build();
    const brief = await service.createBrief(caller, cleanBriefInput());
    const rows = await service.versionProjects(caller, brief.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ versionLabel: 'V1', status: 'rendered' });
    await expect(service.versionProjects({ userId: 'attacker' }, brief.id)).rejects.toBeInstanceOf(
      OwnershipError,
    );
  });
});
