import { describe, expect, test } from 'bun:test';
import { type ProbedAssets, buildTimeline, validateProbedAssets } from './timeline.ts';
import type { VideoManifest } from './types.ts';

const manifest: VideoManifest = {
  videoId: 'T1-X',
  template: 't1',
  slots: {
    genClip: 'gen.mp4',
    gameplay: 'gp.mp4',
    gameplayStartSec: 8.348,
    endcard: 'end.mp4',
    draftVoiceover: 'vo.wav',
    voiceId: null,
  },
  transcript: 'Hello world this is a test.',
};

const okProbed: ProbedAssets = {
  genClip: { durationSec: 5.17, width: 1080, height: 1920, fps: 30 },
  gameplay: { durationSec: 30.04, width: 1080, height: 1920, fps: 30 },
  endcard: { durationSec: 3.0, width: 1080, height: 1920, fps: 30 },
  voSec: 12.16,
};

describe('buildTimeline', () => {
  test('seconds → frames at the template fps', () => {
    const tl = buildTimeline({
      fps: 30,
      voSec: 12.16,
      genClipSec: 5.17,
      endcardSec: 3.0,
      gameplayStartSec: 8.348,
    });
    expect(tl.totalFrames).toBe(365);
    expect(tl.genClipFrames).toBe(155);
    expect(tl.endcardFrames).toBe(90);
    expect(tl.gameplayStartFrame).toBe(250);
  });
});

describe('validateProbedAssets', () => {
  test('a coherent probe set passes', () => {
    expect(validateProbedAssets(manifest, okProbed)).toEqual([]);
  });

  test('gen-clip longer than gameplay → error (spec rule)', () => {
    const p = { ...okProbed, genClip: { ...okProbed.genClip, durationSec: 31 } };
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('gen-clip'))).toBe(true);
  });

  test('gameplay too short from the start offset → error', () => {
    const p = { ...okProbed, gameplay: { ...okProbed.gameplay, durationSec: 15 } };
    // 15 - 8.348 = 6.65s < 12.16s narration
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('gameplay'))).toBe(true);
  });

  test('gen-clip + endcard longer than narration → error', () => {
    const p = { ...okProbed, endcard: { ...okProbed.endcard, durationSec: 8 } };
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('endcard'))).toBe(true);
  });

  test('fps below 24 / missing stream → errors', () => {
    const p1 = { ...okProbed, genClip: { ...okProbed.genClip, fps: 15 } };
    expect(validateProbedAssets(manifest, p1).some((e) => e.includes('fps'))).toBe(true);
    const p2 = { ...okProbed, gameplay: { ...okProbed.gameplay, width: 0, height: 0 } };
    expect(validateProbedAssets(manifest, p2).some((e) => e.includes('gameplay'))).toBe(true);
  });
});
