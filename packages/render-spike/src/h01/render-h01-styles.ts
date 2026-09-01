/**
 * Style-variant probe for H01V01 (Bogdan 2026-09-01 19:58): render the SAME
 * video with several caption styles; each variant carries a seed, the style
 * params and a short generator hypothesis — all frozen into a per-variant
 * manifest BEFORE any metrics exist (never rewritten post-hoc).
 *
 * Run:  bun packages/render-spike/src/h01/render-h01-styles.ts
 *
 * Renders on top of the NOSUBS master (caption style is the only variable).
 * Output: output/h01/finals/h01-series/style-probe-20260901/H01V01-Sxx.mp4
 *         + H01V01-Sxx_manifest.json
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { parseCues, serveFiles } from './shared.ts';
import type { CaptionStyleConfig } from './H01Captions.tsx';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const FINALS = join(REPO, 'output', 'h01', 'finals', 'h01-series');
const VIDEO_ID = 'H01V01-FINAL-20260901';
const NOSUBS_PATH = join(FINALS, `${VIDEO_ID}-NOSUBS.mp4`);
const ASS_PATH = join(FINALS, 'work', VIDEO_ID, 'burn.ass');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');
const OUT_DIR = join(FINALS, 'style-probe-20260901');

interface StyleVariant {
  id: string;
  seed: number;
  style: CaptionStyleConfig;
  hypothesis: string;
}

// Hypotheses written by the generating model at variant creation time —
// intentionally short ("пару слов"), frozen in the manifest.
const VARIANTS: StyleVariant[] = [
  {
    id: 'H01V01-S01',
    seed: 101,
    style: {
      fontFamily: "'Montserrat', sans-serif",
      fontSize: 92,
      bottom: 340,
      highlightColor: '#22C55E',
      italic: true,
    },
    hypothesis:
      'Выбрала зелёный акцент и Montserrat: креатив про выплаты — зелёный читается ' +
      'как «деньги/подтверждено», геометрический гротеск выглядит финтехно и чище ' +
      'на маленьком экране, чем комиксный Arial Black.',
  },
  {
    id: 'H01V01-S02',
    seed: 202,
    style: {
      fontFamily: 'Georgia, serif',
      fontSize: 96,
      bottom: 300,
      highlightColor: '#60A5FA',
      italic: true,
    },
    hypothesis:
      'Выбрала засечки и синий акцент: засечки добавляют «серьёзности» денежному ' +
      'офферу, синий — доверие/банкинг; в ленте мемных гротесков такой титр может ' +
      'выделиться именно «немемностью».',
  },
  {
    id: 'H01V01-S03',
    seed: 303,
    style: {
      fontFamily: 'Impact, sans-serif',
      fontSize: 110,
      bottom: 380,
      highlightColor: '#FF3B5C',
      italic: false,
    },
    hypothesis:
      'Выбрала Impact и красный акцент: максимально «нативный» мемный вид TikTok, ' +
      'красный даёт срочность, крупный прямой кегль — для скролла мимо экрана.',
  },
];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const cues = parseCues(await readFile(ASS_PATH, 'utf8'));
  console.log(`[styles] parsed ${cues.length} cues, rendering ${VARIANTS.length} variants`);

  const server = serveFiles([NOSUBS_PATH, FONT_PATH]);
  try {
    console.log('[styles] bundling…');
    const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });

    for (const v of VARIANTS) {
      const outPath = join(OUT_DIR, `${v.id}.mp4`);
      const inputProps = {
        videoSrc: server.urlFor(NOSUBS_PATH),
        fontUrl: server.urlFor(FONT_PATH),
        cues,
        styleConfig: v.style,
      };
      const comp = await selectComposition({ serveUrl, id: 'H01Captions', inputProps });
      const t0 = performance.now();
      await renderMedia({
        serveUrl,
        composition: comp,
        codec: 'h264',
        crf: 18,
        outputLocation: outPath,
        inputProps,
      });
      const manifest = {
        variantId: v.id,
        baseVideoId: VIDEO_ID,
        createdAt: new Date().toISOString(),
        kind: 'internal_style_probe_no_publication',
        seed: v.seed,
        style: v.style,
        hypothesis: v.hypothesis,
        fixedByDesign: {
          shadow: 'approved blurred 6-layer CSS stack (BODY_SHADOW in H01Captions.tsx)',
          disclosure: 'pinned top bar, not varied (compliance)',
          cueTimings: ASS_PATH,
          picture: NOSUBS_PATH,
        },
        renderSeconds: Math.round((performance.now() - t0) / 1000),
        note:
          'Hypothesis frozen at generation time (Bogdan 2026-09-01 19:58). Never rewrite ' +
          'after metrics arrive; causality comes from TikTok metrics only.',
      };
      await writeFile(join(OUT_DIR, `${v.id}_manifest.json`), JSON.stringify(manifest, null, 2));
      console.log(`[styles] ${v.id} done in ${manifest.renderSeconds}s → ${outPath}`);
    }
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error('[styles] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
