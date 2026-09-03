/**
 * One-command H01-series producer (auto endcard detection, no manual frames):
 *
 *   bun apps/api/src/scripts/h01-series/produce-h01.ts H01V02 [H01V03 ...]
 *
 * Per variant:
 *   1. detect-endcard.ts finds the endcard appearance in the gameplay source
 *      (frame-diff to the final frame; last descent from the gameplay plateau).
 *   2. Range = [appearance + tail - segSeconds, appearance + tail], where
 *      segSeconds = narration body (master - bodyFromSeconds) + playout and
 *      tail/playout come from variants.json meta. Locked variants (V01) keep
 *      their approved manual range.
 *   3. variants.json is updated (range + auto rangeNote).
 *   4. assembleOne() (ffmpeg) builds the work dir: pre-mixed audio (sidechain
 *      bed) + burn.ass cues + a no-burn reference mp4 + manifest.
 *   5. Remotion render (render-h01-series.ts <variant>) produces the final
 *      REMOTION-FULL mp4 with the S01 caption style.
 *   6. QC frames (hook / post-cut / pre-endcard / last) land in
 *      output/h01/finals/h01-series/qc/<videoId>/ for eyeballing.
 *
 * No paid calls. New variant = one entry in variants.json (take/opener/
 * gameplayFile/sha) + one command.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { detectEndcard } from './detect-endcard.ts';
import {
  assembleOne,
  loadVariantsFile,
  VARIANTS_PATH,
  type VariantJob,
} from './assemble-h01-series.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '../../../../..');
const FINALS_DIR = resolve(REPO, 'output/h01/finals/h01-series');
const GAMEPLAY_DIR =
  'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals';
const MASTER_PATH = resolve(
  REPO,
  'output/h01/runs/H01V01-audio-brisk-2026-08-27T1203-relayout/H01V01_narration.wav',
);
const RENDER_SERIES = resolve(REPO, 'packages/render-spike/src/h01/render-h01-series.ts');

function probeSeconds(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const s = Number(out);
  if (!Number.isFinite(s) || s <= 0) throw new Error(`ffprobe failed for ${path}: ${out}`);
  return s;
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s2 = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s2.toFixed(2).padStart(5, '0')}`;
}

async function qcFrames(videoId: string, finalPath: string, hookSeconds: number, totalSeconds: number): Promise<string> {
  const qcDir = join(FINALS_DIR, 'qc', videoId);
  await mkdir(qcDir, { recursive: true });
  const shots: Array<[string, number]> = [
    ['1_hook', 1.0],
    ['2_postcut', hookSeconds + 0.9],
    ['3_pre_endcard', totalSeconds - 4.0],
    ['4_last_frame', totalSeconds - 0.1],
  ];
  for (const [name, t] of shots) {
    execFileSync(resolveFfmpegPath(), [
      '-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', finalPath,
      '-frames:v', '1', join(qcDir, `${name}.jpg`),
    ]);
  }
  return qcDir;
}

async function produceVariant(variantId: string): Promise<void> {
  const file = loadVariantsFile();
  const entry = file.variants.find((v) => v.variant === variantId);
  if (!entry) throw new Error(`${variantId}: not in variants.json`);

  const { meta } = file;
  const masterSeconds = probeSeconds(MASTER_PATH);
  const segSeconds = masterSeconds - meta.bodyFromSeconds + meta.playoutSeconds;

  let job: VariantJob = entry;
  if (entry.locked) {
    console.log(`[produce] ${variantId}: locked — keeping approved range ${entry.range}`);
  } else {
    const gameplayPath = `${GAMEPLAY_DIR}/${entry.gameplayFile}`;
    const det = detectEndcard(gameplayPath);
    const rangeEndSec = det.appearanceSec + meta.endcardTailSeconds;
    const rangeStartSec = rangeEndSec - segSeconds;
    if (rangeStartSec < 0) {
      throw new Error(`${variantId}: computed range starts before 0 (${rangeStartSec.toFixed(2)}s) — source too short for a ${segSeconds.toFixed(2)}s segment`);
    }
    const today = new Date().toISOString().slice(0, 10);
    entry.range = `${mmss(rangeStartSec)}-${mmss(rangeEndSec)}`;
    entry.rangeStartSec = Number(rangeStartSec.toFixed(3));
    entry.rangeEndSec = Number(rangeEndSec.toFixed(3));
    entry.rangeNote =
      `auto (${today}, produce-h01.ts + detect-endcard.ts): endcard appearance ` +
      `detected at ${det.appearanceSec.toFixed(2)}s (plateau diff ${det.plateauDiff.toFixed(1)}), ` +
      `T_end = appearance + ${meta.endcardTailSeconds}s tail = ${rangeEndSec.toFixed(2)}s, ` +
      `segment ${segSeconds.toFixed(3)}s = narration body ${(masterSeconds - meta.bodyFromSeconds).toFixed(3)}s ` +
      `+ ${meta.playoutSeconds}s playout (V01 recipe). Ends on the source endcard, ` +
      `last frame is the endcard.`;
    await writeFile(VARIANTS_PATH, `${JSON.stringify(file, null, 2)}\n`);
    console.log(`[produce] ${variantId}: endcard @${det.appearanceSec.toFixed(2)}s → range ${entry.range}`);
    job = entry;
  }

  console.log(`[produce] ${variantId}: ffmpeg assembly (audio bed + cues)…`);
  const manifest = (await assembleOne(job, masterSeconds)) as {
    outputs: { finalPath: string; finalSeconds: number };
    timeline: { hookSeconds: number; totalSeconds: number };
  };

  console.log(`[produce] ${variantId}: Remotion render (S01 captions)…`);
  execFileSync('bun', [RENDER_SERIES, variantId], { stdio: 'inherit' });

  const videoId = `${variantId}-FINAL-20260901`;
  const remotionPath = join(FINALS_DIR, `${videoId}-REMOTION-FULL.mp4`);
  const totalSeconds = probeSeconds(remotionPath);
  const qcDir = await qcFrames(
    videoId, remotionPath, manifest.timeline.hookSeconds, totalSeconds,
  );
  // The Remotion render is the deliverable; the ffmpeg-burned mp4 from the
  // assembly step is an intermediate — remove it, its manifest stays for
  // provenance (work dir with audio_mixed.wav/burn.ass is kept for re-renders).
  await unlink(manifest.outputs.finalPath);
  console.log(`[produce] ${variantId}: DONE ${totalSeconds.toFixed(3)}s -> ${remotionPath}`);
  console.log(`[produce] ${variantId}: QC frames → ${qcDir}`);
}

async function main(): Promise<void> {
  const ids = process.argv.slice(2);
  if (ids.length === 0) {
    throw new Error('usage: bun produce-h01.ts H01V02 [H01V03 ...]');
  }
  for (const id of ids) await produceVariant(id);
  console.log('[produce] all done.');
}

if (import.meta.main) {
  main().catch((error) => {
    console.error('[produce] FAIL:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
