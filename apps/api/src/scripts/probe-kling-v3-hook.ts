/**
 * Probe: H01V01 hook via Kling Video v3 Pro image-to-video with NATIVE audio
 * (the model itself speaks the opener with its own timing) — the recipe that
 * produced the user's reference clips. No ElevenLabs audio in this probe;
 * re-voicing to Matilda is a separate later step (lip-sync pass).
 *
 * One paid fal call: v3/pro, audio on, 5s ≈ $0.84.
 *
 *   bun apps/api/src/scripts/probe-kling-v3-hook.ts
 * Resume: H01_V3_OUTPUT_DIR=<run dir> bun ... (reuses manifest requestId)
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ORIGINAL_LINE, videoPrompt } from './hook-conveyor/prompts.ts';
import { generateVideo } from './hook-conveyor/stages/video.ts';
import { loadEnvChain, safeDiagnostic, sha256 } from './hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const MODEL = 'fal-ai/kling-video/v3/pro/image-to-video';
const PRICE_USD_PER_SECOND_AUDIO_ON = 0.168;
const DURATION_SECONDS = 5;
const ACCEPTED_PAIR_RUN = resolve(ROOT, 'output/contact-sheet-pair-gemini3-run-20260827-110429');

interface PairManifest {
  frames: { START: { path: string; sha256: string } };
  visualGate: { inspected: boolean; accepted: boolean | null };
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);

  const pairManifestPath = join(ACCEPTED_PAIR_RUN, 'manifest.json');
  if (!existsSync(pairManifestPath)) throw new Error(`Missing ${pairManifestPath}`);
  const pairManifest = JSON.parse(await Bun.file(pairManifestPath).text()) as PairManifest;
  if (!pairManifest.visualGate.inspected || pairManifest.visualGate.accepted !== true) {
    throw new Error('Contact-sheet pair visual gate is not accepted');
  }
  const framePath = pairManifest.frames.START.path;
  const frameHash = sha256(new Uint8Array(await readFile(framePath)));
  if (frameHash !== pairManifest.frames.START.sha256) {
    throw new Error('START frame does not match the accepted pair manifest');
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  let runId = process.env.H01_V3_RUN_ID?.trim() || `H01V01-hook-kling-v3pro-${timestamp}`;
  const outDir = resolve(process.env.H01_V3_OUTPUT_DIR ?? join(ROOT, 'output/h01/runs', runId));
  await mkdir(outDir, { recursive: true });
  const runManifestPath = join(outDir, 'H01V01_v3_manifest.json');

  let manifest: Record<string, unknown>;
  if (existsSync(runManifestPath)) {
    manifest = JSON.parse(await Bun.file(runManifestPath).text()) as Record<string, unknown>;
    runId = manifest.runId as string;
    if ((manifest.inputs as Record<string, unknown>).frameSha256 !== frameHash) {
      throw new Error('Existing resume manifest belongs to a different input frame');
    }
  } else {
    const now = new Date().toISOString();
    manifest = {
      runId,
      createdAt: now,
      updatedAt: now,
      status: 'prepared',
      probe: 'v3/pro native-audio hook per the user reference recipe; ElevenLabs re-voice deferred',
      inputs: {
        framePath,
        frameSha256: frameHash,
        pairRun: ACCEPTED_PAIR_RUN,
      },
      generation: {
        provider: 'fal',
        model: MODEL,
        durationSeconds: DURATION_SECONDS,
        generateAudio: true,
        priceUsdPerSecond: PRICE_USD_PER_SECOND_AUDIO_ON,
        quotedCostUsd: Number((DURATION_SECONDS * PRICE_USD_PER_SECOND_AUDIO_ON).toFixed(4)),
        prompt: videoPrompt(ORIGINAL_LINE),
      },
    };
  }
  const persist = async (): Promise<void> => {
    (manifest as { updatedAt: string }).updatedAt = new Date().toISOString();
    await writeFile(runManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  };
  await persist();

  const generation = manifest.generation as Record<string, unknown>;
  try {
    (manifest.inputs as Record<string, unknown>).frameStorageKey =
      `h01/${runId}/START_720x1280.png`;
    const resumeRequestId =
      typeof generation.requestId === 'string' ? (generation.requestId as string) : undefined;
    if (resumeRequestId) {
      console.log(`[fal] resuming request_id=${resumeRequestId}`);
    }
    const result = await generateVideo({
      startFramePath: framePath,
      startFrameSha256: frameHash,
      line: ORIGINAL_LINE,
      outDir,
      storagePrefix: `h01/${runId}`,
      resumeRequestId,
      onRequestId: async (id) => {
        generation.requestId = id;
        generation.submittedAt = new Date().toISOString();
        manifest.status = 'submitted';
        await persist();
        console.log(`[fal] submitted request_id=${id}`);
      },
    });
    const videoPath = join(outDir, 'H01V01_hook_v3pro_source.mp4');
    await rename(result.videoPath, videoPath);

    Object.assign(generation, {
      completedAt: new Date().toISOString(),
      videoPath,
      videoSha256: result.videoSha256,
    });
    manifest.status = 'completed';
    await persist();
    console.log(
      JSON.stringify(
        {
          runId,
          quotedCostUsd: generation.quotedCostUsd,
          videoPath,
          manifestPath: runManifestPath,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    manifest.status = 'failed';
    manifest.failure = {
      at: new Date().toISOString(),
      message: error instanceof Error ? error.message : String(error),
    };
    await persist();
    throw error;
  }
}

main().catch((error) => {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
});
