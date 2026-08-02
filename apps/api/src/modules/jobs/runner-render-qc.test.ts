/**
 * The runner's render branch runs tech QC when the composition carries an
 * adOverlay (GCO ad-mode). QC failures settle as a normal render failure —
 * failed ApplyResult + STRUCTURED failureMessage (JSON [{rule, expected,
 * actual}]); applyJobResult then marks renders.status='failed' and refunds
 * the hold. UGC renders (no adOverlay) never invoke QC.
 */
import { describe, expect, test } from 'bun:test';
import type { Providers } from '@coji/shared/providers';
import type { QcFailure } from './render-qc.ts';
import { executeJob } from './runner.ts';

type JobArg = Parameters<typeof executeJob>[0];

const OVERLAY = {
  subtitles: [{ from: 0, to: 6, text: 'Line one.' }],
  disclaimerText: 'Earnings are not guaranteed.',
  endCard: { slogan: 'Play. Win.', durationS: 4 },
  uiOverlays: [],
  expectedDurationSeconds: 10,
};

function makeJob(adOverlay: unknown): JobArg {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    projectId: '00000000-0000-0000-0000-000000000002',
    kind: 'render',
    provider: 'ffmpeg',
    externalId: null,
    attempts: 0,
    payload: {
      composition: { clips: [{ videoUrl: 'http://x/1.mp4' }], ...(adOverlay ? { adOverlay } : {}) },
    },
  } as unknown as JobArg;
}

function makeProviders(stored: { key?: string }): Providers {
  return {
    image: {
      async generate() {
        throw new Error('not used');
      },
    },
    animation: {
      async submit() {
        throw new Error('not used');
      },
      async fetchResult() {
        throw new Error('not used');
      },
    },
    render: {
      async render() {
        return { bytes: new Uint8Array([1, 2, 3]), contentType: 'video/mp4', durationInFrames: 30 };
      },
    },
    storage: {
      async put(key: string) {
        stored.key = key;
        return { key, contentType: 'video/mp4', size: 3 };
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

const QC_FAILURES: QcFailure[] = [{ rule: 'fps', expected: '30', actual: '24.00' }];

describe('runner render tech QC', () => {
  test('QC failures → failed result with parseable structured failureMessage; nothing stored', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(OVERLAY), makeProviders(stored), {
      runQc: async () => QC_FAILURES,
    });
    expect(outcome.kind).toBe('apply');
    const result = (outcome as { result: { status: string; failureMessage?: string } }).result;
    expect(result.status).toBe('failed');
    expect(JSON.parse(result.failureMessage as string)).toEqual(QC_FAILURES);
    expect(stored.key).toBeUndefined();
  });

  test('QC pass → completed + output stored under the renders key', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(OVERLAY), makeProviders(stored), {
      runQc: async () => [],
    });
    expect(outcome.kind).toBe('apply');
    const result = (outcome as { result: { status: string; renderOutputUrl?: string } }).result;
    expect(result.status).toBe('completed');
    expect(stored.key).toBe('projects/00000000-0000-0000-0000-000000000002/renders/0');
  });

  test('UGC render (no adOverlay) → QC never invoked', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(null), makeProviders(stored), {
      runQc: async () => {
        throw new Error('QC must not run for UGC renders');
      },
    });
    expect(outcome.kind).toBe('apply');
    expect((outcome as { result: { status: string } }).result.status).toBe('completed');
  });

  test('QC throw (missing binary / temp-file error) → failed result with probe_failed JSON; nothing stored', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(OVERLAY), makeProviders(stored), {
      runQc: async () => {
        throw new Error('ffprobe spawn failed: spawn ENOENT');
      },
    });
    expect(outcome.kind).toBe('apply');
    const result = (outcome as { result: { status: string; failureMessage?: string } }).result;
    expect(result.status).toBe('failed');
    const parsed = JSON.parse(result.failureMessage as string) as QcFailure[];
    expect(parsed[0]!.rule).toBe('probe_failed');
    expect(parsed[0]!.actual).toContain('ENOENT');
    expect(stored.key).toBeUndefined();
  });
});
