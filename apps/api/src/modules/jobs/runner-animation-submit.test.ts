/**
 * The runner passes resolution/aspectRatio from the animation job payload
 * through to the provider submit (GCO ad-mode needs 1080×1920 clips; the seam
 * already supports both, they just weren't wired). Legacy payloads without
 * the extras submit with undefined → provider defaults apply.
 */
import { describe, expect, test } from 'bun:test';
import type { AnimationSubmitInput, Providers } from '@coji/shared/providers';
import { animationPayloadExtras, animationVideoExtras } from '../projects/animation-stage.ts';
import { executeJob } from './runner.ts';

type JobArg = Parameters<typeof executeJob>[0];

function makeProviders(captured: { input?: AnimationSubmitInput }): Providers {
  return {
    image: {
      async generate() {
        return [];
      },
    },
    animation: {
      async submit(input: AnimationSubmitInput) {
        captured.input = input;
        return { externalId: 'ext_1' };
      },
      async fetchResult() {
        throw new Error('not used');
      },
    },
    render: {
      async render() {
        throw new Error('not used');
      },
    },
    storage: {
      async put() {
        throw new Error('not used');
      },
      async getSignedUrl() {
        throw new Error('not used');
      },
      async getBytes() {
        throw new Error('not used');
      },
      async getRange() {
        throw new Error('not used');
      },
      async exists() {
        throw new Error('not used');
      },
    },
  } as unknown as Providers;
}

const baseJob = {
  id: '00000000-0000-0000-0000-0000000000j1'.replace('j1', '01'),
  kind: 'animation',
  externalId: null,
  attempts: 0,
  payload: {
    clipId: 'c1',
    frameRef: 'frames/0.png',
    audio: { mode: 'tts', script: 'hi', voiceId: 'v1' },
  },
} as unknown as JobArg;

describe('runner animation submit video params', () => {
  test('passes resolution/aspectRatio from the payload through to the provider', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    const job = {
      ...baseJob,
      payload: { ...baseJob.payload, resolution: '1080p', aspectRatio: '9:16' },
    } as unknown as JobArg;
    const outcome = await executeJob(job, makeProviders(captured));
    expect(outcome).toEqual({ kind: 'deferred', externalId: 'ext_1' });
    expect(captured.input?.resolution).toBe('1080p');
    expect(captured.input?.aspectRatio).toBe('9:16');
  });

  test('legacy payload without extras → undefined (provider defaults apply)', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    await executeJob(baseJob, makeProviders(captured));
    expect(captured.input?.resolution).toBeUndefined();
    expect(captured.input?.aspectRatio).toBeUndefined();
    expect(captured.input?.prompt).toBeUndefined();
  });

  test('payload with prompt → submit receives it (the beat’s avatarAction)', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    const job = {
      ...baseJob,
      payload: { ...baseJob.payload, prompt: 'points at the phone' },
    } as unknown as JobArg;
    const outcome = await executeJob(job, makeProviders(captured));
    expect(outcome).toEqual({ kind: 'deferred', externalId: 'ext_1' });
    expect(captured.input?.prompt).toBe('points at the phone');
  });

  test('non-string prompt in the payload is ignored', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    const job = {
      ...baseJob,
      payload: { ...baseJob.payload, prompt: 42 },
    } as unknown as JobArg;
    await executeJob(job, makeProviders(captured));
    expect(captured.input?.prompt).toBeUndefined();
  });
});

describe('animationVideoExtras', () => {
  test('max → 1080p, draft → 720p, always 9:16', () => {
    expect(animationVideoExtras({ quality: 'max' })).toEqual({
      resolution: '1080p',
      aspectRatio: '9:16',
    });
    expect(animationVideoExtras({ quality: 'draft' })).toEqual({
      resolution: '720p',
      aspectRatio: '9:16',
    });
  });
});

describe('animationPayloadExtras', () => {
  test('ad-mode project (adBriefId set) → explicit extras', () => {
    expect(animationPayloadExtras({ quality: 'max', adBriefId: 'brief-1' })).toEqual({
      resolution: '1080p',
      aspectRatio: '9:16',
    });
  });

  test('UGC project (adBriefId null) → {} so provider defaults apply', () => {
    expect(animationPayloadExtras({ quality: 'max', adBriefId: null })).toEqual({});
    expect(animationPayloadExtras({ quality: 'draft', adBriefId: null })).toEqual({});
  });
});
