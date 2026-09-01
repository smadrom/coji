/**
 * Series runner: FULL Remotion assembly for the whole H01 series.
 *
 * Run:  bun packages/render-spike/src/h01/render-h01-series.ts [H01V01 ...]
 *       (no args = all five variants)
 *
 * Per variant: hook take + gameplay source trimmed inside the composition
 * (approved ranges from the ffmpeg pipeline), pre-mixed audio and cue timings
 * from the variant's work dir (produced by assemble-h01-series.ts), caption
 * style from the preset pool (style-presets.ts; V01 → S01 per Bogdan's
 * verdict, the rest → approved v18 default). Writes the mp4 + a manifest with
 * the frozen style params/hypothesis.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { parseCues, serveFiles } from './shared.ts';
import { presetById } from './style-presets.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const FINALS = join(REPO, 'output', 'h01', 'finals', 'h01-series');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');
const GAMEPLAY_DIR =
  'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals';
const FINAL_DATE = '20260901';
const FPS = 30;

const FFPROBE = join(
  REPO,
  'node_modules/.bun/@remotion+compositor-win32-x64-msvc@4.0.491/node_modules/@remotion/compositor-win32-x64-msvc/ffprobe.exe',
);

interface SeriesVariant {
  variant: string;
  take: number;
  gameplayFile: string;
  rangeStartSec: number;
  rangeEndSec: number;
  /** Style preset id; undefined = approved v18 default. */
  presetId?: string;
}

// Ranges/takes mirror the approved JOBS table in
// apps/api/src/scripts/h01-series/assemble-h01-series.ts.
const SERIES: SeriesVariant[] = [
  { variant: 'H01V01', take: 2, gameplayFile: 'Freecash_061_Parking_V1_1080x1920_24112025.mp4', rangeStartSec: 17.264, rangeEndSec: 30.04, presetId: 'S01' },
  { variant: 'H01V02', take: 3, gameplayFile: 'Freecash_037_PingPongV3_EN_1080x1920_13102025.mp4', rangeStartSec: 9.8, rangeEndSec: 25.0 },
  { variant: 'H01V03', take: 5, gameplayFile: 'Freecash_030_ScratchV1_EN_1080x1920_22092025.mp4', rangeStartSec: 14.967, rangeEndSec: 29.967 },
  { variant: 'H01V04', take: 3, gameplayFile: 'Freecash_042_WheelsV1_EN_1080x1920_20102025.mp4', rangeStartSec: 17.167, rangeEndSec: 32.167 },
  { variant: 'H01V05', take: 2, gameplayFile: 'Freecash_043_Match3V1_EN_1080x1920_20102025.mp4', rangeStartSec: 8.867, rangeEndSec: 23.667 },
];

function probeSeconds(path: string): number {
  const out = execFileSync(FFPROBE, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path,
  ], { encoding: 'utf8' }).trim();
  const s = Number(out);
  if (!Number.isFinite(s) || s <= 0) throw new Error(`ffprobe failed for ${path}: ${out}`);
  return s;
}

async function renderVariant(serveUrl: string, v: SeriesVariant) {
  const videoId = `${v.variant}-FINAL-${FINAL_DATE}`;
  const hookPath = join(REPO, 'output', 'hooks', 'h01-series', v.variant, `take${v.take}`, 'final.mp4');
  const gameplayPath = `${GAMEPLAY_DIR}/${v.gameplayFile}`;
  const workDir = join(FINALS, 'work', videoId);
  const audioPath = join(workDir, 'audio_mixed.wav');
  const assPath = join(workDir, 'burn.ass');
  const outPath = join(FINALS, `${videoId}-REMOTION-FULL.mp4`);

  const hookSeconds = probeSeconds(hookPath);
  const hookFrames = Math.round(hookSeconds * FPS);
  const gameplayFrames = Math.round((v.rangeEndSec - v.rangeStartSec) * FPS);
  const cues = parseCues(await readFile(assPath, 'utf8'));
  const preset = v.presetId ? presetById(v.presetId) : undefined;
  if (v.presetId && !preset) throw new Error(`${v.variant}: unknown preset ${v.presetId}`);

  const server = serveFiles([hookPath, gameplayPath, audioPath, FONT_PATH]);
  try {
    const inputProps = {
      hookSrc: server.urlFor(hookPath),
      gameplaySrc: server.urlFor(gameplayPath),
      gameplayStartFrame: Math.round(v.rangeStartSec * FPS),
      audioSrc: server.urlFor(audioPath),
      fontUrl: server.urlFor(FONT_PATH),
      cues,
      hookFrames,
      gameplayFrames,
      ...(preset ? { styleConfig: preset.style } : {}),
    };
    const comp = await selectComposition({ serveUrl, id: 'H01Assemble', inputProps });
    const t0 = performance.now();
    await renderMedia({
      serveUrl,
      composition: comp,
      codec: 'h264',
      crf: 18,
      outputLocation: outPath,
      inputProps,
    });
    const renderSeconds = Math.round((performance.now() - t0) / 1000);
    const manifest = {
      variantId: videoId,
      createdAt: new Date().toISOString(),
      kind: 'internal_test_render_no_publication',
      pipeline: 'remotion_full_assembly',
      hook: { variant: v.variant, take: v.take, sourcePath: hookPath, seconds: hookSeconds, frames: hookFrames },
      gameplay: {
        sourceFile: v.gameplayFile,
        sourceTimeRangeSec: [v.rangeStartSec, v.rangeEndSec],
        frames: gameplayFrames,
      },
      audio: { path: audioPath, note: 'pre-mixed by ffmpeg pipeline (sidechain); Remotion has no sidechain' },
      captions: {
        cuesFrom: assPath,
        style: preset
          ? { presetId: preset.id, seed: preset.seed, ...preset.style, hypothesis: preset.hypothesis, verdict: preset.verdict }
          : 'approved v18 default (Arial Black 100 italic, #FFE400 highlight, bottom 320, blurred shadow)',
      },
      timeline: { fps: FPS, totalFrames: hookFrames + gameplayFrames },
      renderSeconds,
    };
    await writeFile(`${outPath.replace(/\.mp4$/, '')}_manifest.json`, JSON.stringify(manifest, null, 2));
    console.log(`[series] ${v.variant} done in ${renderSeconds}s (${comp.durationInFrames} frames) → ${outPath}`);
  } finally {
    server.stop();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const jobs = args.length > 0 ? SERIES.filter((v) => args.includes(v.variant)) : SERIES;
  if (jobs.length === 0) throw new Error(`no matching variants for args: ${args.join(', ')}`);
  await mkdir(FINALS, { recursive: true });
  console.log(`[series] bundling… (${jobs.map((j) => j.variant).join(', ')})`);
  const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });
  for (const v of jobs) {
    await renderVariant(serveUrl, v);
  }
}

main().catch((err) => {
  console.error('[series] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
