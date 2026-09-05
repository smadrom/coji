/**
 * Template pipeline orchestrator: manifest → narration (STS или draft) → probe
 * → premix → forced alignment → smoke render → (with --full) full render.
 *
 * Run:  bun apps/api/src/scripts/ad-templates/assemble-template.ts <manifest.json> [--full]
 *
 * Each stage leaves an artifact in output/templates/<videoId>/work/;
 * paid stages (STS, forced alignment) are idempotent — an existing artifact is
 * reused, so a rerun after a failed stage costs $0. Delete the work dir to redo.
 * The render itself is spawned as a child process (produce-h01.ts pattern).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { validateProbedAssets } from '../../../../../packages/render-spike/src/templates/timeline.ts';
import { loadManifest } from '../../../../../packages/render-spike/src/templates/types.ts';
import { loadEnvChain } from '../hook-conveyor/util.ts';
import { forceAlign } from './align.ts';
import { premix } from './premix.ts';
import { probeStage, resolveSlotPath } from './probe.ts';
import { draftToNarration, stsRevoiceToNarration } from './revoice.ts';

const REPO = resolve(import.meta.dir, '../../../../..');
const RENDER_TEMPLATE = join(
  REPO,
  'packages',
  'render-spike',
  'src',
  'templates',
  'render-template.ts',
);

async function main(): Promise<void> {
  const manifestArg = process.argv[2];
  if (!manifestArg) throw new Error('usage: assemble-template.ts <manifest.json> [--full]');
  const manifestPath = resolve(manifestArg);
  const full = process.argv.includes('--full');

  await loadEnvChain(REPO);
  const manifest = loadManifest(manifestPath);

  // 0. All slot files must exist BEFORE any paid stage.
  const slotPaths = {
    genClip: resolveSlotPath(manifestPath, manifest.slots.genClip),
    gameplay: resolveSlotPath(manifestPath, manifest.slots.gameplay),
    endcard: resolveSlotPath(manifestPath, manifest.slots.endcard),
    draftVoiceover: resolveSlotPath(manifestPath, manifest.slots.draftVoiceover),
  };
  const missing = Object.entries(slotPaths).filter(([, p]) => !existsSync(p));
  if (missing.length) {
    throw new Error(`missing slot files:\n- ${missing.map(([k, p]) => `${k}: ${p}`).join('\n- ')}`);
  }

  const outDir = join(REPO, 'output', 'templates', manifest.videoId);
  const workDir = join(outDir, 'work');
  await mkdir(workDir, { recursive: true });

  // 1. Narration (STS revoice, or draft passthrough when voiceId is null).
  const narrationPath = join(workDir, 'narration.wav');
  if (existsSync(narrationPath)) {
    console.log('[template] narration reused');
  } else if (manifest.slots.voiceId === null) {
    console.log('[template] voiceId null — draft voice kept (dry run)');
    draftToNarration({ draftPath: slotPaths.draftVoiceover, workDir });
  } else {
    await stsRevoiceToNarration({
      draftPath: slotPaths.draftVoiceover,
      voiceId: manifest.slots.voiceId,
      workDir,
    });
  }

  // 2. Probe + validate (spec: files exist, gen-clip ≤ gameplay, fps/resolution).
  const probed = await probeStage(manifestPath);
  const errors = validateProbedAssets(manifest, probed);
  if (errors.length) throw new Error(`asset validation failed:\n- ${errors.join('\n- ')}`);

  // 3. Premix (sidechain duck; Remotion has no compressor).
  const mixPath = join(workDir, 'audio_mixed.wav');
  if (existsSync(mixPath)) {
    console.log('[template] premix reused');
  } else {
    premix({
      narrationPath,
      gameplayPath: slotPaths.gameplay,
      gameplayStartSec: manifest.slots.gameplayStartSec,
      totalSec: probed.voSec,
      outPath: mixPath,
    });
  }

  // 4. Forced alignment of the final narration (idempotent inside forceAlign).
  await forceAlign({
    wavPath: narrationPath,
    text: manifest.transcript,
    outPath: join(workDir, 'alignment.json'),
  });

  // 5. Smoke render (3s) before the full one (spec: "smoke-рендер 3 сек перед полным").
  execFileSync('bun', [RENDER_TEMPLATE, manifestPath, '--smoke'], { stdio: 'inherit' });
  if (!full) {
    console.log(
      `[template] smoke done — review ${join(outDir, `${manifest.videoId}-SMOKE.mp4`)}, then rerun with --full`,
    );
    return;
  }

  // 6. Full render (+ render manifest written by the runner).
  execFileSync('bun', [RENDER_TEMPLATE, manifestPath], { stdio: 'inherit' });
  console.log(`[template] FULL done → ${join(outDir, `${manifest.videoId}.mp4`)}`);
}

main().catch((err) => {
  console.error(
    '[template] FAIL:',
    err instanceof Error ? (err.stack ?? err.message) : String(err),
  );
  process.exit(1);
});
