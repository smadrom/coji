/**
 * Render the H01V01 final with CSS-shadow captions (Remotion path).
 *
 * Run:  bun packages/render-spike/src/h01/render-h01.ts
 *
 * Inputs (both already produced by the ffmpeg pipeline):
 *   - output/h01/finals/h01-series/H01V01-FINAL-20260901-NOSUBS.mp4  (clean cut + mixed audio)
 *   - output/h01/finals/h01-series/work/H01V01-FINAL-20260901/burn.ass (approved cue timings)
 * Output:
 *   - output/h01/finals/h01-series/H01V01-FINAL-20260901-REMOTION.mp4
 *
 * OffthreadVideo only fetches http(s), so the NOSUBS master and the
 * Montserrat font are served over a throwaway localhost server (same trick as
 * the P4 smoke test).
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { parseCues, serveFiles } from './shared.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const FINALS = join(REPO, 'output', 'h01', 'finals', 'h01-series');
const VIDEO_ID = 'H01V01-FINAL-20260901';
const NOSUBS_PATH = join(FINALS, `${VIDEO_ID}-NOSUBS.mp4`);
const ASS_PATH = join(FINALS, 'work', VIDEO_ID, 'burn.ass');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');
const OUT_PATH = join(FINALS, `${VIDEO_ID}-REMOTION.mp4`);

const FPS = 30;
const DURATION_FRAMES = 536; // NOSUBS master: 536 frames @30fps (17.867s)

async function main() {
  const ass = await readFile(ASS_PATH, 'utf8');
  const cues = parseCues(ass);
  console.log(`[h01] parsed ${cues.length} cues from burn.ass`);

  const server = serveFiles([NOSUBS_PATH, FONT_PATH]);
  try {
    console.log('[h01] bundling…');
    const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });
    const inputProps = {
      videoSrc: server.urlFor(NOSUBS_PATH),
      fontUrl: server.urlFor(FONT_PATH),
      cues,
    };
    const comp = await selectComposition({ serveUrl, id: 'H01Captions', inputProps });
    console.log(`[h01] rendering ${comp.durationInFrames} frames → ${OUT_PATH}`);
    const t0 = performance.now();
    await renderMedia({
      serveUrl,
      composition: comp,
      codec: 'h264',
      crf: 18,
      outputLocation: OUT_PATH,
      inputProps,
    });
    console.log(`[h01] done in ${Math.round((performance.now() - t0) / 1000)}s`);
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error('[h01] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
