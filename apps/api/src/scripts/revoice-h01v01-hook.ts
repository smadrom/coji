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
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { S3StorageProvider } from '../providers/s3.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const MODEL = 'fal-ai/kling-video/lipsync/audio-to-video';
const PRICE_USD_PER_5S = 0.014;
const V3_RUN = resolve(ROOT, 'output/h01/runs/H01V01-hook-kling-v3pro-2026-08-27T1229');
const VIDEO_PATH = join(V3_RUN, 'H01V01_hook_v3pro_source.mp4');
const AUDIO_PATH = join(V3_RUN, 'H01V01_hook_matilda_revoice.wav');
const FAL_QUEUE_BASE = 'https://queue.fal.run';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function falAppBase(model: string): string {
  return model.split('/').slice(0, 2).join('/');
}

async function loadEnvFile(path: string, override = false): Promise<void> {
  if (!existsSync(path)) return;
  const source = await Bun.file(path).text();
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (!override && process.env[name!] !== undefined) continue;
    let value = rawValue!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[name!] = value;
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function safeDiagnostic(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value);
  return raw.replace(/Key [A-Za-z0-9:_-]+/g, '[REDACTED]').slice(0, 1_000);
}

async function falRequest<T>(
  apiKey: string,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Key ${apiKey}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`fal HTTP ${response.status}: ${safeDiagnostic(text)}`);
  return JSON.parse(text) as T;
}

async function main(): Promise<void> {
  await loadEnvFile(join(ROOT, '.env.local'));
  await loadEnvFile(join(ROOT, 'apps/api/.env'));
  await loadEnvFile(join(ROOT, 'apps/api/.env.local'), true);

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
    const apiKey = required('FAL_KEY');
    const storage = new S3StorageProvider({
      bucket: required('S3_BUCKET'),
      region: process.env.S3_REGION || 'auto',
      endpoint: required('S3_ENDPOINT'),
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      accessKeyId: required('S3_ACCESS_KEY_ID'),
      secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
      signedUrlTtlSeconds: Number(process.env.STORAGE_SIGNED_URL_TTL_SECONDS || 1800),
    });
    const prefix = `h01/${runId}`;
    const videoKey = `${prefix}/hook_v3pro_source.mp4`;
    const audioKey = `${prefix}/hook_matilda_revoice.wav`;
    await storage.put(videoKey, videoBytes, 'video/mp4');
    await storage.put(audioKey, audioBytes, 'audio/wav');
    inputs.videoStorageKey = videoKey;
    inputs.audioStorageKey = audioKey;

    let requestId =
      typeof revoice.requestId === 'string' ? (revoice.requestId as string) : undefined;
    if (!requestId) {
      const [videoUrl, audioUrl] = await Promise.all([
        storage.getSignedUrl(videoKey, 1800),
        storage.getSignedUrl(audioKey, 1800),
      ]);
      const submitted = await falRequest<{ request_id?: unknown }>(
        apiKey,
        'POST',
        `${FAL_QUEUE_BASE}/${MODEL}`,
        { video_url: videoUrl, audio_url: audioUrl },
      );
      if (typeof submitted.request_id !== 'string' || !submitted.request_id) {
        throw new Error('fal returned no request_id');
      }
      requestId = submitted.request_id;
      revoice.requestId = requestId;
      revoice.submittedAt = new Date().toISOString();
      manifest.status = 'submitted';
      await persist();
      console.log(`[fal] submitted request_id=${requestId}`);
    } else {
      console.log(`[fal] resuming request_id=${requestId}`);
    }

    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const status = await falRequest<{ status?: unknown }>(
        apiKey,
        'GET',
        `${FAL_QUEUE_BASE}/${falAppBase(MODEL)}/requests/${requestId}/status`,
      );
      if (status.status === 'COMPLETED') break;
      if (Date.now() >= deadline) {
        throw new Error(
          `fal timeout for ${requestId}; rerun with H01_REVOICE_OUTPUT_DIR=${outDir}`,
        );
      }
      await Bun.sleep(5_000);
    }
    const result = await falRequest<{ video?: { url?: unknown } }>(
      apiKey,
      'GET',
      `${FAL_QUEUE_BASE}/${falAppBase(MODEL)}/requests/${requestId}`,
    );
    const resultUrl = typeof result.video?.url === 'string' ? result.video.url : null;
    if (!resultUrl) throw new Error('fal result has no video.url');
    const resultResponse = await fetch(resultUrl);
    if (!resultResponse.ok) throw new Error(`video download returned ${resultResponse.status}`);
    const resultPath = join(outDir, 'H01V01_hook_matilda_revoice.mp4');
    const resultBytes = new Uint8Array(await resultResponse.arrayBuffer());
    await writeFile(resultPath, resultBytes);

    Object.assign(revoice, {
      completedAt: new Date().toISOString(),
      videoPath: resultPath,
      videoSha256: sha256(resultBytes),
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
