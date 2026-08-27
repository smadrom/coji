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
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import { S3StorageProvider } from '../providers/s3.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const MODEL = 'fal-ai/kling-video/v3/pro/image-to-video';
const PRICE_USD_PER_SECOND_AUDIO_ON = 0.168;
const DURATION_SECONDS = 5;
const WIDTH = 720;
const HEIGHT = 1280;
const ACCEPTED_PAIR_RUN = resolve(ROOT, 'output/contact-sheet-pair-gemini3-run-20260827-110429');
const FAL_QUEUE_BASE = 'https://queue.fal.run';

const PROMPT = [
  'Handheld front-camera selfie at home.',
  'She looks ahead in surprise, frozen, holding the reaction, hand on her chest.',
  'Then she turns her face to the camera, brings her open palm to her cheek, and says: "giiirl… what is that?"',
  'Subtle realistic motion, stable identity and background.',
].join(' ');

interface PairManifest {
  frames: { START: { path: string; sha256: string } };
  visualGate: { inspected: boolean; accepted: boolean | null };
}

interface FalSubmitResponse {
  request_id?: unknown;
}

interface FalStatusResponse {
  status?: unknown;
}

interface FalVideoResult {
  video?: { url?: unknown };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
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

/** fal status/result live under the app base (first two model path segments). */
function falAppBase(model: string): string {
  return model.split('/').slice(0, 2).join('/');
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

  const pairManifestPath = join(ACCEPTED_PAIR_RUN, 'manifest.json');
  if (!existsSync(pairManifestPath)) throw new Error(`Missing ${pairManifestPath}`);
  const pairManifest = JSON.parse(await Bun.file(pairManifestPath).text()) as PairManifest;
  if (!pairManifest.visualGate.inspected || pairManifest.visualGate.accepted !== true) {
    throw new Error('Contact-sheet pair visual gate is not accepted');
  }
  const framePath = pairManifest.frames.START.path;
  const frameBytes = new Uint8Array(await readFile(framePath));
  const frameHash = sha256(frameBytes);
  if (frameHash !== pairManifest.frames.START.sha256) {
    throw new Error('START frame does not match the accepted pair manifest');
  }
  const frame = await Jimp.read(Buffer.from(frameBytes));
  if (frame.bitmap.width !== WIDTH || frame.bitmap.height !== HEIGHT) {
    throw new Error(`START frame must be ${WIDTH}x${HEIGHT}`);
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
        prompt: PROMPT,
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
    const frameKey = `h01/${runId}/START_720x1280.png`;
    await storage.put(frameKey, frameBytes, 'image/png');
    (manifest.inputs as Record<string, unknown>).frameStorageKey = frameKey;

    let requestId =
      typeof generation.requestId === 'string' ? (generation.requestId as string) : undefined;
    if (!requestId) {
      const imageUrl = await storage.getSignedUrl(frameKey, 1800);
      const submitted = await falRequest<FalSubmitResponse>(
        apiKey,
        'POST',
        `${FAL_QUEUE_BASE}/${MODEL}`,
        {
          start_image_url: imageUrl,
          prompt: PROMPT,
          duration: String(DURATION_SECONDS),
          generate_audio: true,
        },
      );
      if (typeof submitted.request_id !== 'string' || !submitted.request_id) {
        throw new Error('fal returned no request_id');
      }
      requestId = submitted.request_id;
      generation.requestId = requestId;
      generation.submittedAt = new Date().toISOString();
      manifest.status = 'submitted';
      await persist();
      console.log(`[fal] submitted request_id=${requestId}`);
    } else {
      console.log(`[fal] resuming request_id=${requestId}`);
    }

    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const status = await falRequest<FalStatusResponse>(
        apiKey,
        'GET',
        `${FAL_QUEUE_BASE}/${falAppBase(MODEL)}/requests/${requestId}/status`,
      );
      if (status.status === 'COMPLETED') break;
      if (Date.now() >= deadline) {
        throw new Error(`fal timeout for ${requestId}; rerun with H01_V3_OUTPUT_DIR=${outDir}`);
      }
      await Bun.sleep(5_000);
    }
    const result = await falRequest<FalVideoResult>(
      apiKey,
      'GET',
      `${FAL_QUEUE_BASE}/${falAppBase(MODEL)}/requests/${requestId}`,
    );
    const videoUrl = typeof result.video?.url === 'string' ? result.video.url : null;
    if (!videoUrl) throw new Error('fal result has no video.url');
    const videoResponse = await fetch(videoUrl);
    if (!videoResponse.ok) throw new Error(`video download returned ${videoResponse.status}`);
    const videoPath = join(outDir, 'H01V01_hook_v3pro_source.mp4');
    const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
    await writeFile(videoPath, videoBytes);

    Object.assign(generation, {
      completedAt: new Date().toISOString(),
      videoPath,
      videoSha256: sha256(videoBytes),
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
