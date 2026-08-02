/**
 * Tech QC for ad renders — pure rule evaluation + parsers (no binary needed),
 * plus a GATED real-binary probe test.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type QcExpectation,
  type QcProbeResult,
  evaluateQc,
  parseFfprobe,
  parseMeanVolumeDb,
  runRenderQc,
} from './render-qc.ts';

function probe(overrides: Partial<QcProbeResult> = {}): QcProbeResult {
  return {
    durationS: 59.2,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
    meanVolumeDb: -23.4,
    ...overrides,
  };
}

function expectation(overrides: Partial<QcExpectation> = {}): QcExpectation {
  return {
    expectedDurationSeconds: 59,
    width: 1080,
    height: 1920,
    fps: 30,
    clipSeconds: [6, 6, 6, 6, 6, 6, 6, 6, 7],
    endCardSeconds: 4,
    ...overrides,
  };
}

describe('evaluateQc', () => {
  test('matching probe → no failures', () => {
    expect(evaluateQc(probe(), expectation())).toEqual([]);
  });

  test('duration off by >1s → duration failure with expected/actual', () => {
    const f = evaluateQc(probe({ durationS: 62 }), expectation());
    expect(f).toContainEqual({ rule: 'duration', expected: '59s ±1s', actual: '62.00s' });
  });

  test('wrong geometry / fps are reported separately', () => {
    const f = evaluateQc(probe({ width: 720, height: 1280, fps: 24 }), expectation());
    expect(f.some((x) => x.rule === 'dimensions' && x.expected === '1080x1920')).toBe(true);
    expect(f.some((x) => x.rule === 'fps' && x.actual === '24.00')).toBe(true);
  });

  test('missing audio stream vs silent track are different rules', () => {
    expect(evaluateQc(probe({ hasAudio: false }), expectation()).map((x) => x.rule)).toContain(
      'audio_stream',
    );
    expect(evaluateQc(probe({ meanVolumeDb: -80 }), expectation()).map((x) => x.rule)).toContain(
      'audio_rms',
    );
  });

  test('a clip shorter than 2s → clip_min_length failure', () => {
    const f = evaluateQc(probe(), expectation({ clipSeconds: [6, 1.5, 6] }));
    expect(f).toContainEqual({
      rule: 'clip_min_length',
      expected: '>= 2s',
      actual: 'clip 2: 1.50s',
    });
  });

  test('Σclips + end card mismatching the container → timeline_sum failure', () => {
    const f = evaluateQc(probe({ durationS: 59.2 }), expectation({ clipSeconds: [10, 10, 10] }));
    expect(f.some((x) => x.rule === 'timeline_sum')).toBe(true);
  });
});

describe('parsers', () => {
  test('parseFfprobe extracts duration/geometry/fps/audio presence', () => {
    const json = {
      format: { duration: '59.233000' },
      streams: [
        { codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30/1' },
        { codec_type: 'audio' },
      ],
    };
    expect(parseFfprobe(json)).toEqual({
      durationS: 59.233,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    });
    expect(parseFfprobe({ streams: [] }).hasAudio).toBe(false);
    expect(parseFfprobe({ streams: [] }).durationS).toBeNull();
  });

  test('parseMeanVolumeDb reads volumedetect stderr', () => {
    expect(
      parseMeanVolumeDb('[Parsed_volumedetect_0] mean_volume: -23.4 dB max_volume: -2.1 dB'),
    ).toBe(-23.4);
    expect(parseMeanVolumeDb('no stats here')).toBeNull();
  });
});

// --- GATED real-binary probe -------------------------------------------------

const require = createRequire(import.meta.url);
function packaged(bin: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    if (bin === 'ffmpeg') {
      const p = require('ffmpeg-static') as string | null;
      return p && existsSync(p) ? p : null;
    }
    const m = require('ffprobe-static') as { path?: string };
    return m.path && existsSync(m.path) ? m.path : null;
  } catch {
    return null;
  }
}
const FFMPEG = process.env.FFMPEG_PATH || Bun.which('ffmpeg') || packaged('ffmpeg');
const FFPROBE = process.env.FFPROBE_PATH || Bun.which('ffprobe') || packaged('ffprobe');
const RUN = FFMPEG != null && FFPROBE != null;

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)),
    );
  });
}

describe.skipIf(!RUN)('runRenderQc (real ffprobe/ffmpeg, gated)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'coji-qc-test-'));
    await run(FFMPEG as string, [
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=4:size=320x568:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      '-y',
      join(dir, 'ok.mp4'),
    ]);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('matching expectation → []; wrong expectation → structured failures', async () => {
    const bytes = new Uint8Array(await Bun.file(join(dir, 'ok.mp4')).arrayBuffer());
    const ok = await runRenderQc(bytes, {
      expectedDurationSeconds: 4,
      width: 320,
      height: 568,
      fps: 30,
      clipSeconds: [4],
      endCardSeconds: 0,
    });
    expect(ok).toEqual([]);
    const bad = await runRenderQc(bytes, {
      expectedDurationSeconds: 59,
      width: 1080,
      height: 1920,
      fps: 30,
      clipSeconds: [55],
      endCardSeconds: 4,
    });
    const rules = bad.map((f) => f.rule);
    expect(rules).toContain('duration');
    expect(rules).toContain('dimensions');
    expect(rules).toContain('timeline_sum');
    expect(bad[0]).toHaveProperty('expected');
    expect(bad[0]).toHaveProperty('actual');
  }, 120_000);
});
