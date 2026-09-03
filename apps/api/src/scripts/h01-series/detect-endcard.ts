/**
 * Auto-detect the endcard appearance time in a GPREF-001 gameplay source.
 *
 * Method: sample the last LOOKBACK seconds at SAMPLE_FPS in tiny grayscale,
 * compute mean abs diff of every frame to the LAST frame. Gameplay sits on a
 * high plateau (~70-76 on the 0-255 scale); the transition into the endcard is
 * the LAST sharp descent from that plateau. Appearance = the last frame whose
 * diff is still above 0.7 * plateau (median of the first half of the window),
 * i.e. the frame right before the descent.
 *
 * Calibrated 2026-09-02 against manual frame measurements (±0.3s):
 *   Parking 061 → 26.9s, PingPong 037 → 18.05s, Scratch 030 → 25.65s,
 *   Wheels 042 → 25.45s, Match3 043 → 17.05s.
 *
 * CLI: bun detect-endcard.ts <video.mp4> [--curve]
 */
import { execFileSync } from 'node:child_process';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';

const LOOKBACK_S = 20;
const SAMPLE_FPS = 4;
const W = 64;
const H = 114;
const FRAME_BYTES = W * H;
/** A frame counts as "gameplay plateau" while diff > PLATEAU_RATIO * plateau. */
const PLATEAU_RATIO = 0.7;

function probeDuration(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const s = Number(out);
  if (!Number.isFinite(s) || s <= 0) throw new Error(`ffprobe failed for ${path}: ${out}`);
  return s;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

export interface EndcardDetection {
  durationSec: number;
  /** When the endcard transition starts appearing (seconds in source). */
  appearanceSec: number;
  plateauDiff: number;
}

export function detectEndcard(videoPath: string, opts: { curve?: boolean } = {}): EndcardDetection {
  const durationSec = probeDuration(videoPath);
  const from = Math.max(0, durationSec - LOOKBACK_S);
  const raw: Buffer = execFileSync(
    resolveFfmpegPath(),
    [
      '-v', 'error',
      '-ss', from.toFixed(3), '-i', videoPath,
      '-vf', `fps=${SAMPLE_FPS},scale=${W}:${H},format=gray`,
      '-f', 'rawvideo', '-',
    ],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  const frameCount = Math.floor(raw.length / FRAME_BYTES);
  if (frameCount < SAMPLE_FPS * 4) throw new Error(`too few frames (${frameCount}) for ${videoPath}`);

  const last = raw.subarray((frameCount - 1) * FRAME_BYTES, frameCount * FRAME_BYTES);
  const diffs: number[] = [];
  for (let f = 0; f < frameCount; f++) {
    const cur = raw.subarray(f * FRAME_BYTES, (f + 1) * FRAME_BYTES);
    let sum = 0;
    for (let i = 0; i < FRAME_BYTES; i++) sum += Math.abs(cur[i]! - last[i]!);
    diffs.push(sum / FRAME_BYTES);
  }
  if (opts.curve) {
    diffs.forEach((d, f) =>
      console.log(`  t=${(from + f / SAMPLE_FPS).toFixed(2)} diff=${d.toFixed(2)}`),
    );
  }

  const plateau = median(diffs.slice(0, Math.floor(frameCount / 2)));
  const high = PLATEAU_RATIO * plateau;
  let lastHigh = -1;
  for (let f = frameCount - 1; f >= 0; f--) {
    if (diffs[f]! > high) { lastHigh = f; break; }
  }
  if (lastHigh < 0) throw new Error(`no gameplay plateau found in ${videoPath} (plateau=${plateau.toFixed(1)})`);
  if (lastHigh >= frameCount - SAMPLE_FPS) {
    throw new Error(`endcard not detected in ${videoPath}: frames still at plateau near the end (plateau=${plateau.toFixed(1)}, last=${diffs[frameCount-1]!.toFixed(1)})`);
  }
  const appearanceSec = from + lastHigh / SAMPLE_FPS;
  return { durationSec, appearanceSec, plateauDiff: plateau };
}

if (import.meta.main) {
  const videoPath = process.argv[2];
  if (!videoPath) {
    console.error('usage: bun detect-endcard.ts <video.mp4> [--curve]');
    process.exit(1);
  }
  const r = detectEndcard(videoPath, { curve: process.argv.includes('--curve') });
  console.log(JSON.stringify(r, null, 2));
}
