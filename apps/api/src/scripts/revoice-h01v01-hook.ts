/**
 * Re-voice the accepted v3/pro hook video to the Matilda narration via the
 * fal Kling LipSync pass (audio-to-video, $0.014 per 5s increment).
 *
 * Inputs (both pre-built, zero new paid work before the lipsync call itself):
 * - video: output/h01/runs/H01V01-hook-kling-v3pro-2026-08-27T1229/H01V01_hook_v3pro_source.mp4
 * - audio: same dir /H01V01_hook_matilda_revoice.wav (brisk Matilda opener
 *   delayed to the video's 3.00855s speech onset, trimmed to 5.042s)
 *
 *   bun apps/api/src/scripts/revoice-h01v01-hook.ts
 * Resume: H01_REVOICE_OUTPUT_DIR=<run dir> bun ...
 *
 * Thin CLI: the lipsync logic lives in hook-conveyor/stages/lipsync.ts.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { lipsyncRevoice } from './hook-conveyor/stages/lipsync.ts';
import { loadEnvChain, safeDiagnostic, sha256 } from './hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const MODEL = 'fal-ai/kling-video/lipsync/audio-to-video';
const PRICE_USD_PER_5S = 0.014;
const V3_RUN = resolve(ROOT, 'output/h01/runs/H01V01-hook-kling-v3pro-2026-08-27T1229');
const VIDEO_PATH = join(V3_RUN, 'H01V01_hook_v3pro_source.mp4');
const AUDIO_PATH = join(V3_RUN, 'H01V01_hook_matilda_revoice.wav');

async function main(): Promise<void> {
  await loadEnvChain(ROOT);

  for (const path of [VIDEO_PATH, AUDIO_PATH]) {
    if (!existsSync(path)) throw new Error(`Required input missing: ${path}`);
  }
  const videoBytes = new Uint8Array(await readFile(VIDEO_PATH));
  const audioBytes = new Uint8Array(await readFile(AUDIO_PATH));
  const videoHash = sha256(videoBytes);
  const audioHash = sha256(audioBytes);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  let runId = process.env.H01_REVOICE_RUN_ID?.trim() || `H01V01-hook-revoice-${timestamp}`;
  const outDir = resolve(
    process.env.H01_REVOICE_OUTPUT_DIR ?? join(ROOT, 'output/h01/runs', runId),
  );
  await mkdir(outDir, { recursive: true });
  const runManifestPath = join(outDir, 'H01V01_revoice_manifest.json');

  let manifest: Record<string, unknown>;
  if (existsSync(runManifestPath)) {
    manifest = JSON.parse(await Bun.file(runManifestPath).text()) as Record<string, unknown>;
    runId = manifest.runId as string;
    const inputs = manifest.inputs as Record<string, unknown>;
    if (inputs.videoSha256 !== videoHash || inputs.audioSha256 !== audioHash) {
      throw new Error('Existing resume manifest belongs to different inputs');
    }
  } else {
    const now = new Date().toISOString();
    manifest = {
      runId,
      createdAt: now,
      updatedAt: now,
      status: 'prepared',
      inputs: {
        videoPath: VIDEO_PATH,
        videoSha256: videoHash,
        audioPath: AUDIO_PATH,
        audioSha256: audioHash,
        voiceTarget: 'ElevenLabs Matilda (XrExE9yKIg1WjnnlVkGX), brisk master, opener at 3.00855s',
      },
      revoice: {
        provider: 'fal',
        model: MODEL,
        priceUsdPer5s: PRICE_USD_PER_5S,
        quotedCostUsd: PRICE_USD_PER_5S,
      },
    };
  }
  const persist = async (): Promise<void> => {
    (manifest as { updatedAt: string }).updatedAt = new Date().toISOString();
    await writeFile(runManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  };
  await persist();

  const revoice = manifest.revoice as Record<string, unknown>;
  const inputs = manifest.inputs as Record<string, unknown>;
  try {
    const storagePrefix = `h01/${runId}`;
    const resumeRequestId =
      typeof revoice.requestId === 'string' ? (revoice.requestId as string) : undefined;
    if (resumeRequestId) {
      console.log(`[fal] resuming request_id=${resumeRequestId}`);
    }
    const result = await lipsyncRevoice({
      videoPath: VIDEO_PATH,
      audioPath: AUDIO_PATH,
      outDir,
      storagePrefix,
      resumeRequestId,
      onRequestId: async (requestId) => {
        revoice.requestId = requestId;
        revoice.submittedAt = new Date().toISOString();
        manifest.status = 'submitted';
        await persist();
        console.log(`[fal] submitted request_id=${requestId}`);
      },
    });
    inputs.videoStorageKey = `${storagePrefix}/hook_v3pro_source.mp4`;
    inputs.audioStorageKey = `${storagePrefix}/revoice.wav`;

    const resultPath = join(outDir, 'H01V01_hook_matilda_revoice.mp4');
    await rename(result.videoPath, resultPath);

    Object.assign(revoice, {
      completedAt: new Date().toISOString(),
      videoPath: resultPath,
      videoSha256: result.videoSha256,
    });
    manifest.status = 'completed';
    await persist();
    console.log(
      JSON.stringify(
        {
          runId,
          quotedCostUsd: revoice.quotedCostUsd,
          videoPath: resultPath,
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
