/**
 * Template render runner: manifest + work-dir artifacts → mp4.
 *
 * Run:  bun packages/render-spike/src/templates/render-template.ts <manifest.json> [--smoke]
 *
 * Reads probed.json / alignment.json / audio_mixed.wav from
 * output/templates/<videoId>/work/ (produced by assemble-template.ts — run it
 * first). --smoke renders the first 3 seconds to <videoId>-SMOKE.mp4 and
 * skips the manifest write; the full run writes <videoId>.mp4 + a manifest
 * with the frozen params (mirrors render-h01-series.ts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { serveFiles } from '../h01/shared.ts';
import { presetById } from '../h01/style-presets.ts';
import { type CharAlignment, buildCaptionCues, wordsFromAlignment } from './caption-cues.ts';
import { type ProbedAssets, buildTimeline, validateProbedAssets } from './timeline.ts';
import { loadManifest, loadTemplateConfig } from './types.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');

function resolveSlot(manifestPath: string, p: string): string {
  return isAbsolute(p) ? p : resolve(dirname(manifestPath), p);
}

async function main(): Promise<void> {
  const manifestArg = process.argv[2];
  if (!manifestArg) throw new Error('usage: render-template.ts <manifest.json> [--smoke]');
  const manifestPath = resolve(manifestArg);
  const smoke = process.argv.includes('--smoke');

  const manifest = loadManifest(manifestPath);
  const template = loadTemplateConfig(HERE, manifest.template);
  // The TemplateAssemble composition is registered at fixed 1080x1920@30;
  // refuse templates declaring anything else instead of silently misrendering.
  if (template.width !== 1080 || template.height !== 1920 || template.fps !== 30) {
    throw new Error(
      `template ${template.id} declares ${template.width}x${template.height}@${template.fps} but the TemplateAssemble composition is registered 1080x1920@30 — wire per-template geometry before using other values`,
    );
  }

  const outDir = join(REPO, 'output', 'templates', manifest.videoId);
  const workDir = join(outDir, 'work');
  for (const f of ['probed.json', 'alignment.json', 'audio_mixed.wav']) {
    if (!existsSync(join(workDir, f))) {
      throw new Error(`${f} missing in ${workDir} — run assemble-template.ts first`);
    }
  }

  const probed = JSON.parse(readFileSync(join(workDir, 'probed.json'), 'utf8')) as ProbedAssets;
  const errors = validateProbedAssets(manifest, probed);
  if (errors.length) throw new Error(`probed asset validation failed:\n- ${errors.join('\n- ')}`);

  const timeline = buildTimeline({
    fps: template.fps,
    voSec: probed.voSec,
    genClipSec: probed.genClip.durationSec,
    endcardSec: probed.endcard.durationSec,
    gameplayStartSec: manifest.slots.gameplayStartSec,
  });

  const alignment = JSON.parse(
    readFileSync(join(workDir, 'alignment.json'), 'utf8'),
  ) as CharAlignment;
  const cues = buildCaptionCues(wordsFromAlignment(alignment));

  const preset = manifest.slots.captionPreset
    ? presetById(manifest.slots.captionPreset)
    : undefined;
  if (manifest.slots.captionPreset && !preset) {
    throw new Error(`${manifest.videoId}: unknown caption preset ${manifest.slots.captionPreset}`);
  }

  const genClip = resolveSlot(manifestPath, manifest.slots.genClip);
  const gameplay = resolveSlot(manifestPath, manifest.slots.gameplay);
  const endcard = resolveSlot(manifestPath, manifest.slots.endcard);
  const audio = join(workDir, 'audio_mixed.wav');
  const outPath = join(outDir, smoke ? `${manifest.videoId}-SMOKE.mp4` : `${manifest.videoId}.mp4`);
  await mkdir(outDir, { recursive: true });

  // NOTE: serveFiles keys by basename — slot files must have distinct basenames.
  const server = serveFiles([genClip, gameplay, endcard, audio, FONT_PATH]);
  try {
    const inputProps = {
      gameplaySrc: server.urlFor(gameplay),
      gameplayStartFrame: timeline.gameplayStartFrame,
      genClipSrc: server.urlFor(genClip),
      genClipFrames: timeline.genClipFrames,
      endcardSrc: server.urlFor(endcard),
      endcardFrames: timeline.endcardFrames,
      audioSrc: server.urlFor(audio),
      fontUrl: server.urlFor(FONT_PATH),
      cues,
      totalFrames: timeline.totalFrames,
      ...(preset ? { styleConfig: preset.style } : {}),
    };
    console.log(`[template] bundling… (${manifest.videoId}${smoke ? ', smoke 3s' : ''})`);
    const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });
    const comp = await selectComposition({ serveUrl, id: 'TemplateAssemble', inputProps });
    const t0 = performance.now();
    await renderMedia({
      serveUrl,
      composition: comp,
      codec: 'h264',
      crf: 18,
      outputLocation: outPath,
      inputProps,
      ...(smoke ? { frameRange: [0, 3 * template.fps - 1] as [number, number] } : {}),
    });
    const renderSeconds = Math.round((performance.now() - t0) / 1000);
    if (!smoke) {
      const renderManifest = {
        videoId: manifest.videoId,
        createdAt: new Date().toISOString(),
        kind: 'internal_test_render_no_publication',
        pipeline: 'template_assembly',
        template: template.id,
        slots: manifest.slots,
        probed,
        timeline: { fps: template.fps, ...timeline },
        captions: {
          cueCount: cues.length,
          style: preset
            ? {
                presetId: preset.id,
                seed: preset.seed,
                ...preset.style,
                hypothesis: preset.hypothesis,
                verdict: preset.verdict,
              }
            : 'approved v18 default (Arial Black 100 italic, #FFE400 highlight, bottom 320, blurred shadow)',
        },
        audio: {
          path: audio,
          note: 'pre-mixed by ffmpeg pipeline (sidechain); Remotion has no sidechain',
        },
        renderSeconds,
      };
      await writeFile(
        join(outDir, `${manifest.videoId}_manifest.json`),
        `${JSON.stringify(renderManifest, null, 2)}\n`,
      );
    }
    console.log(
      `[template] ${manifest.videoId}${smoke ? ' smoke' : ''} done in ${renderSeconds}s (${comp.durationInFrames} frames) → ${outPath}`,
    );
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error(
    '[template] FAIL:',
    err instanceof Error ? (err.stack ?? err.message) : String(err),
  );
  process.exit(1);
});
