/**
 * FULL Remotion assembly render of H01V01 — no ffmpeg picture step.
 *
 * Run:  bun packages/render-spike/src/h01/render-h01-full.ts
 *
 * Inputs:
 *   - hook take:   output/hooks/h01-series/H01V01/take2/final.mp4
 *   - gameplay:    GP-FC-001 original on the Drive (range 00:17.26-00:30.04,
 *                  trimmed inside Remotion via startFrom)
 *   - mixed audio: output/h01/finals/h01-series/work/H01V01-FINAL-20260901/audio_mixed.wav
 *                  (narration + sidechain-ducked bed, from the ffmpeg pipeline)
 *   - cue timings: work dir burn.ass (same paging/highlight as approved)
 * Output:
 *   - output/h01/finals/h01-series/H01V01-FINAL-20260901-REMOTION-FULL.mp4
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { parseCues, serveFiles } from './shared.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const VIDEO_ID = 'H01V01-FINAL-20260901';

const HOOK_PATH = join(REPO, 'output', 'hooks', 'h01-series', 'H01V01', 'take2', 'final.mp4');
const GAMEPLAY_PATH =
  'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals/Freecash_061_Parking_V1_1080x1920_24112025.mp4';
const WORK_DIR = join(REPO, 'output', 'h01', 'finals', 'h01-series', 'work', VIDEO_ID);
const AUDIO_PATH = join(WORK_DIR, 'audio_mixed.wav');
const ASS_PATH = join(WORK_DIR, 'burn.ass');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');
const OUT_PATH = join(REPO, 'output', 'h01', 'finals', 'h01-series', `${VIDEO_ID}-REMOTION-FULL.mp4`);

// Timeline from the approved manifest: hook 5.155s, gameplay 12.776s (source
// range 17.264-30.04), total 17.931s. Rounded to whole frames @30fps.
const FPS = 30;
const HOOK_SECONDS = 5.155;
const GAMEPLAY_SECONDS = 12.776;
const RANGE_START_SEC = 17.264;
const HOOK_FRAMES = Math.round(HOOK_SECONDS * FPS); // 155
const GAMEPLAY_FRAMES = Math.round(GAMEPLAY_SECONDS * FPS); // 383

async function main() {
  const cues = parseCues(await readFile(ASS_PATH, 'utf8'));
  console.log(`[h01-full] parsed ${cues.length} cues`);

  const server = serveFiles([HOOK_PATH, GAMEPLAY_PATH, AUDIO_PATH, FONT_PATH]);
  try {
    console.log('[h01-full] bundling…');
    const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });
    const inputProps = {
      hookSrc: server.urlFor(HOOK_PATH),
      gameplaySrc: server.urlFor(GAMEPLAY_PATH),
      gameplayStartFrame: Math.round(RANGE_START_SEC * FPS), // 518
      audioSrc: server.urlFor(AUDIO_PATH),
      fontUrl: server.urlFor(FONT_PATH),
      cues,
      hookFrames: HOOK_FRAMES,
      gameplayFrames: GAMEPLAY_FRAMES,
    };
    const comp = await selectComposition({ serveUrl, id: 'H01Assemble', inputProps });
    console.log(`[h01-full] rendering ${comp.durationInFrames} frames → ${OUT_PATH}`);
    const t0 = performance.now();
    await renderMedia({
      serveUrl,
      composition: comp,
      codec: 'h264',
      crf: 18,
      outputLocation: OUT_PATH,
      inputProps,
    });
    console.log(`[h01-full] done in ${Math.round((performance.now() - t0) / 1000)}s`);
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error('[h01-full] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
