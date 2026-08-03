/**
 * Drift-guard: the explicit literal lists in ./schema.ts must stay identical to
 * the @coji/shared/compliance sources of truth (module import itself throws on
 * drift — these assertions make the intent explicit).
 */
import { describe, expect, test } from 'bun:test';
import {
  AD_BRIEF_STATUSES,
  AD_PLATFORMS,
  AVATAR_STATUSES,
  UI_TEMPLATE_KINDS,
} from '@coji/shared/compliance';
import { Value } from '@sinclair/typebox/value';
import {
  AdBriefSchema,
  CreateAdBriefBodySchema,
  CreateAvatarBodySchema,
  MAX_AD_BEATS,
  StartVersionsBodySchema,
} from './schema.ts';

describe('ads schema drift guards', () => {
  test('shared constant lists are the expected sizes', () => {
    expect(AD_PLATFORMS).toEqual(['applovin', 'google']);
    expect(AVATAR_STATUSES).toEqual(['pending', 'approved', 'rejected']);
    expect(AD_BRIEF_STATUSES).toEqual(['draft', 'lint_failed', 'ready', 'in_production', 'done']);
    expect(UI_TEMPLATE_KINDS).toEqual(['none', 'balance', 'paypal']);
  });

  test('MAX_AD_BEATS matches the composer clip cap (20)', () => {
    expect(MAX_AD_BEATS).toBe(20);
  });
});

describe('ads schema validation', () => {
  const beat = {
    idx: 1,
    timeFrom: 0,
    timeTo: 7,
    voLine: 'Okay, listen up.',
    avatarAction: 'talks',
    uiTemplate: 'none',
  };

  test('CreateAdBriefBodySchema accepts a valid brief', () => {
    const body = {
      title: 'GCO Delivery 1 - Big Secret',
      platform: 'google',
      balanceCents: 840,
      endCardSlogan: 'Play. Win. Cash out.',
      beats: [beat],
    };
    expect(Value.Check(CreateAdBriefBodySchema, body)).toBe(true);
  });

  test('CreateAdBriefBodySchema rejects empty beats / bad platform / bad template', () => {
    const base = { title: 't', platform: 'google', balanceCents: 500, endCardSlogan: 's' };
    expect(Value.Check(CreateAdBriefBodySchema, { ...base, beats: [] })).toBe(false);
    expect(
      Value.Check(CreateAdBriefBodySchema, { ...base, platform: 'tiktok', beats: [beat] }),
    ).toBe(false);
    expect(
      Value.Check(CreateAdBriefBodySchema, {
        ...base,
        beats: [{ ...beat, uiTemplate: 'coins' }],
      }),
    ).toBe(false);
  });

  test('StartVersionsBodySchema requires two uuids', () => {
    expect(
      Value.Check(StartVersionsBodySchema, {
        avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      }),
    ).toBe(true);
    expect(Value.Check(StartVersionsBodySchema, { avatarV1Id: 'x', avatarV2Id: 'y' })).toBe(false);
  });

  test('CreateAvatarBodySchema requires name/imageRef/voiceId', () => {
    expect(
      Value.Check(CreateAvatarBodySchema, { name: 'Nassir', imageRef: 'avatars/1', voiceId: 'v1' }),
    ).toBe(true);
    expect(Value.Check(CreateAvatarBodySchema, { name: 'Nassir' })).toBe(false);
  });

  test('AdBriefSchema accepts the DTO shape the service returns', () => {
    const dto = {
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      userId: 'u1',
      title: 't',
      platform: 'applovin',
      balanceCents: 4200,
      lengthSeconds: 59,
      endCardSlogan: 's',
      endCardIconRef: null,
      musicRef: null,
      disclaimerText: 'Earnings are not guaranteed. Results may vary.',
      renderOverlays: true,
      beats: [beat],
      lintViolations: null,
      status: 'draft',
      avatarV1Id: null,
      avatarV2Id: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    expect(Value.Check(AdBriefSchema, dto)).toBe(true);
  });

  test('CreateAdBriefBodySchema accepts an optional renderOverlays boolean', () => {
    const base = {
      title: 't',
      platform: 'google',
      balanceCents: 500,
      endCardSlogan: 's',
      beats: [beat],
    };
    expect(Value.Check(CreateAdBriefBodySchema, { ...base, renderOverlays: false })).toBe(true);
    expect(Value.Check(CreateAdBriefBodySchema, { ...base, renderOverlays: 'no' })).toBe(false);
  });

  test('CreateAvatarBodySchema validates imageRefs (≤5 non-empty strings)', () => {
    const base = { name: 'Nassir', imageRef: 'avatars/1', voiceId: 'v1' };
    expect(Value.Check(CreateAvatarBodySchema, { ...base, imageRefs: ['a', 'b'] })).toBe(true);
    expect(Value.Check(CreateAvatarBodySchema, { ...base, imageRefs: [] })).toBe(true);
    expect(Value.Check(CreateAvatarBodySchema, { ...base, imageRefs: [''] })).toBe(false);
    expect(
      Value.Check(CreateAvatarBodySchema, { ...base, imageRefs: ['a', 'b', 'c', 'd', 'e', 'f'] }),
    ).toBe(false);
  });
});
