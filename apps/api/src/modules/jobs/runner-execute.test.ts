/**
 * executeJob animation-submit retry discrimination: ANY provider error with
 * `kind: 'retryable'` (HeyGen 429/5xx, Kling 429/5xx, TTS timeout) must yield
 * `{ kind: 'retry' }` (backoff, no refund) — not a terminal failure (refund).
 * No DB: the submit path of executeJob touches only the provider bundle.
 */
import { describe, expect, it } from 'bun:test';
import type { Providers } from '@coji/shared/providers';
import { HeyGenRetryableError } from '../../providers/heygen.ts';
import { KlingRetryableError, KlingTerminalError } from '../../providers/kling.ts';
import { type ClaimedJob, executeJob } from './runner.ts';

const ANIMATION_JOB: ClaimedJob = {
  id: 'job-1',
  projectId: 'proj-1',
  kind: 'animation',
  provider: 'kling',
  externalId: null,
  attempts: 0,
  payload: {
    clipId: 'clip-1',
    frameId: 'frame-1',
    frameRef: 'frames/proj-1/frame-0.jpg',
    audio: { mode: 'tts', script: 'hi', voiceId: 'reader_en_m-v1' },
  },
};

/** Providers whose animation.submit throws `err`; other seams unused on this path. */
function providersThrowing(err: Error): Providers {
  return {
    animation: {
      submit: async () => {
        throw err;
      },
      fetchResult: async () => {
        throw new Error('unused');
      },
    },
    image: {} as Providers['image'],
    render: {} as Providers['render'],
    storage: {} as Providers['storage'],
  };
}

describe('executeJob animation submit retry discrimination', () => {
  it('HeyGenRetryableError → retry (regression: existing behaviour kept)', async () => {
    const outcome = await executeJob(
      ANIMATION_JOB,
      providersThrowing(new HeyGenRetryableError('throttled', 429)),
    );
    expect(outcome).toEqual({ kind: 'retry', reason: 'throttled' });
  });

  it('KlingRetryableError → retry (was terminal before the structural check)', async () => {
    const outcome = await executeJob(
      ANIMATION_JOB,
      providersThrowing(new KlingRetryableError('fal 429')),
    );
    expect(outcome).toEqual({ kind: 'retry', reason: 'fal 429' });
  });

  it('KlingTerminalError → throws (terminal → applied as failed with refund)', async () => {
    await expect(
      executeJob(ANIMATION_JOB, providersThrowing(new KlingTerminalError('bad voice'))),
    ).rejects.toBeInstanceOf(KlingTerminalError);
  });
});
