/**
 * Tech QC for AD renders (GCO ad-mode), run by the runner AFTER a successful
 * provider render, before the output is stored. Deterministic checks (design
 * spec «Тех. QC»): container duration ≈ brief length (±1s), 1080×1920, 30fps,
 * an audio stream is present and non-silent, no clip shorter than 2s
 * (truncation guard), and Σclips + end card ≈ the output duration (assembly
 * bug guard). ffprobe cannot measure loudness, so the audio-RMS check uses
 * `ffmpeg -af volumedetect`.
 *
 * Failures are a STRUCTURED list — [{rule, expected, actual}] — which the
 * runner JSON-stringifies into the render's failureMessage. renders.status
 * stays 'failed' (no renderStatusEnum change; the hold is refunded by the
 * existing failure path in applyJobResult).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderAdOverlay, RenderComposition } from '@coji/shared/providers';
import { VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH } from '@coji/shared/video';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';

export interface QcFailure {
  rule: string;
  expected: string;
  actual: string;
}

export interface QcExpectation {
  /** brief.lengthSeconds — container duration target (±QC_DURATION_TOLERANCE_S). */
  expectedDurationSeconds: number;
  width: number;
  height: number;
  fps: number;
  /** Effective seconds per rendered clip (the overlay's subtitle windows). */
  clipSeconds: number[];
  endCardSeconds: number;
}

export const QC_DURATION_TOLERANCE_S = 1;
export const QC_SUM_TOLERANCE_S = 1.5;
export const QC_MIN_CLIP_S = 2;
/** mean_volume below this counts as a silent track (volumedetect dB). */
export const QC_SILENCE_DB = -60;

/** Build the QC expectation from the composition the render ran with. */
export function qcExpectationFor(
  composition: RenderComposition,
  overlay: RenderAdOverlay,
): QcExpectation {
  return {
    expectedDurationSeconds: overlay.expectedDurationSeconds,
    width: composition.width ?? VIDEO_WIDTH,
    height: composition.height ?? VIDEO_HEIGHT,
    fps: composition.fps ?? VIDEO_FPS,
    clipSeconds: overlay.subtitles.map((s) => s.to - s.from),
    endCardSeconds: overlay.endCard.durationS,
  };
}

/** What ffprobe/volumedetect measured (null = not determinable). */
export interface QcProbeResult {
  durationS: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  meanVolumeDb: number | null;
}

/** Pure rule evaluation — unit-tested without any binary. */
export function evaluateQc(probe: QcProbeResult, exp: QcExpectation): QcFailure[] {
  const failures: QcFailure[] = [];

  if (
    probe.durationS == null ||
    Math.abs(probe.durationS - exp.expectedDurationSeconds) > QC_DURATION_TOLERANCE_S
  ) {
    failures.push({
      rule: 'duration',
      expected: `${exp.expectedDurationSeconds}s ±${QC_DURATION_TOLERANCE_S}s`,
      actual: probe.durationS == null ? 'unknown' : `${probe.durationS.toFixed(2)}s`,
    });
  }
  if (probe.width !== exp.width || probe.height !== exp.height) {
    failures.push({
      rule: 'dimensions',
      expected: `${exp.width}x${exp.height}`,
      actual: `${probe.width ?? '?'}x${probe.height ?? '?'}`,
    });
  }
  if (probe.fps == null || Math.abs(probe.fps - exp.fps) > 0.5) {
    failures.push({
      rule: 'fps',
      expected: String(exp.fps),
      actual: probe.fps == null ? 'unknown' : probe.fps.toFixed(2),
    });
  }
  if (!probe.hasAudio) {
    failures.push({ rule: 'audio_stream', expected: 'present', actual: 'missing' });
  } else if (probe.meanVolumeDb == null || probe.meanVolumeDb < QC_SILENCE_DB) {
    failures.push({
      rule: 'audio_rms',
      expected: `mean_volume > ${QC_SILENCE_DB} dB`,
      actual: probe.meanVolumeDb == null ? 'unknown' : `${probe.meanVolumeDb.toFixed(1)} dB`,
    });
  }
  exp.clipSeconds.forEach((s, i) => {
    if (s < QC_MIN_CLIP_S) {
      failures.push({
        rule: 'clip_min_length',
        expected: `>= ${QC_MIN_CLIP_S}s`,
        actual: `clip ${i + 1}: ${s.toFixed(2)}s`,
      });
    }
  });
  if (probe.durationS != null) {
    const expectedSum = exp.clipSeconds.reduce((a, b) => a + b, 0) + exp.endCardSeconds;
    if (Math.abs(expectedSum - probe.durationS) > QC_SUM_TOLERANCE_S) {
      failures.push({
        rule: 'timeline_sum',
        expected: `${expectedSum.toFixed(2)}s ±${QC_SUM_TOLERANCE_S}s`,
        actual: `${probe.durationS.toFixed(2)}s`,
      });
    }
  }
  return failures;
}

/** Parse `ffprobe -show_format -show_streams -print_format json` output. */
export function parseFfprobe(json: unknown): Omit<QcProbeResult, 'meanVolumeDb'> {
  const root = json as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }[];
  };
  const video = root.streams?.find((s) => s.codec_type === 'video');
  const hasAudio = (root.streams ?? []).some((s) => s.codec_type === 'audio');
  const durationS = root.format?.duration != null ? Number(root.format.duration) : Number.NaN;
  const fps = (() => {
    const raw = video?.avg_frame_rate;
    if (!raw) return null;
    const [num, den] = raw.split('/').map(Number);
    return num && den ? num / den : null;
  })();
  return {
    durationS: Number.isFinite(durationS) ? durationS : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps,
    hasAudio,
  };
}

/** Parse `mean_volume: -23.4 dB` from ffmpeg volumedetect stderr. */
export function parseMeanVolumeDb(stderr: string): number | null {
  const m = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
  return m ? Number(m[1]) : null;
}

/** Run a command, capturing stdout+stderr; never rejects on the exit code. */
function capture(cmd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      out += String(d);
    });
    child.on('error', (err) => reject(new Error(`${cmd} spawn failed: ${err.message}`)));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/**
 * Probe rendered bytes (ffprobe for container/streams, ffmpeg volumedetect
 * for loudness) and evaluate the QC rules. Binaries resolve via
 * FFMPEG_PATH/FFPROBE_PATH → PATH → the packaged ffmpeg-static/ffprobe-static
 * binaries (../../providers/ffmpeg-bin.ts).
 */
export async function runRenderQc(bytes: Uint8Array, exp: QcExpectation): Promise<QcFailure[]> {
  const dir = await mkdtemp(join(tmpdir(), 'coji-qc-'));
  try {
    const file = join(dir, 'render.mp4');
    await writeFile(file, bytes);
    const probeOut = await capture(resolveFfprobePath(), [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      file,
    ]);
    let parsed: Omit<QcProbeResult, 'meanVolumeDb'>;
    try {
      parsed = parseFfprobe(JSON.parse(probeOut.out));
    } catch {
      return [
        {
          rule: 'probe_failed',
          expected: 'ffprobe-parsable output',
          actual: probeOut.out.slice(-300) || '(empty)',
        },
      ];
    }
    const vol = await capture(resolveFfmpegPath(), [
      '-i',
      file,
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ]);
    return evaluateQc({ ...parsed, meanVolumeDb: parseMeanVolumeDb(vol.out) }, exp);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
