/**
 * H01V01 3-second selfie hook with the new presenter (light-skin woman from the
 * accepted contact-sheet pair) over the REUSED approved Matilda narration.
 *
 * Does not synthesize speech. Validates the accepted master, derives the exact
 * 0.00-3.00 hook, submits one Kling Avatar v2 Standard request (fal), downloads
 * the result, writes a manifest with hashes + quoted cost.
 *
 *   bun apps/api/src/scripts/animate-h01v01-hook.ts
 *
 * Resume after a fal timeout: H01_HOOK_OUTPUT_DIR=<run dir> bun ... (reuses the
 * manifest's requestId instead of paying again).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FAL_KLING_AVATAR_MODELS } from '@coji/shared/providers';
import { Jimp } from 'jimp';
import { resolveFfmpegPath, resolveFfprobePath } from '../providers/ffmpeg-bin.ts';
import { KlingAnimationProvider } from '../providers/kling.ts';
import { S3StorageProvider } from '../providers/s3.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const CARD_ID = 'H01V01';
const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
// Hook length and where the opener must START inside it. The reference clips
// the user approved hold ~2-2.5s of silent surprise before speech; the card's
// 3s/1.05s timeline is the minimum and reads rushed, hence the env levers.
const INTRO_SECONDS = Number(process.env.H01_HOOK_SECONDS ?? 3);
const OPENER_FROM = Number(process.env.H01_HOOK_OPENER_FROM ?? 1.05);
const TOTAL_SECONDS = 18;
const MODEL = FAL_KLING_AVATAR_MODELS.v2Standard;
const ACCEPTED_AUDIO_RUN = resolve(
  process.env.H01_HOOK_AUDIO_RUN ?? join(ROOT, 'output/h01/runs/H01V01-audio-20260826-144402'),
);
const ACCEPTED_PAIR_RUN = resolve(ROOT, 'output/contact-sheet-pair-gemini3-run-20260827-110429');
const MATILDA_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX';

// Kept deliberately simple — the user's A/B showed a plain beat description
// outperforms choreographed micro-direction for this model.
const MOTION_PROMPT = [
  'She holds a strong frozen surprise, looking ahead off-frame, hand on her chest.',
  'Then she turns her face to the camera and says "Giiirl… what is that?", naturally bringing her open palm to her cheek.',
  'Subtle realistic motion, stable identity and background.',
  'No camera turn, whip-pan reveal, lens cover, phone set-down, background morph, top-down transition, or other transition gimmick.',
].join(' ');

interface NarrationManifest {
  runId: string;
  locked: { introDurationSeconds: number; totalDurationSeconds: number };
  narration: {
    voiceId: string;
    model: string;
    finalWavSha256: string;
    phraseRanges: Array<{ text: string; sourceFrom: number; sourceTo: number }>;
  };
}

interface PairManifest {
  frames: { START: { path: string; sha256: string } };
  visualGate: { inspected: boolean; accepted: boolean | null };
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

function probeDuration(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const seconds = Number(out);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`ffprobe returned invalid duration for ${path}: ${out}`);
  }
  return seconds;
}

function assertClose(actual: number, expected: number, tolerance: number, label: string): void {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${label} must be ${expected}s ±${tolerance}, got ${actual}`);
  }
}

function extractHook(narrationPath: string, hookPath: string, extraSilenceMs: number): void {
  const filters =
    extraSilenceMs > 0
      ? `adelay=${extraSilenceMs}|${extraSilenceMs},atrim=0:${INTRO_SECONDS},asetpts=PTS-STARTPTS`
      : `atrim=0:${INTRO_SECONDS},asetpts=PTS-STARTPTS`;
  execFileSync(resolveFfmpegPath(), [
    '-y',
    '-i',
    narrationPath,
    '-af',
    filters,
    '-c:a',
    'pcm_s16le',
    hookPath,
  ]);
}

async function main(): Promise<void> {
  await loadEnvFile(join(ROOT, '.env.local'));
  await loadEnvFile(join(ROOT, 'apps/api/.env'));
  await loadEnvFile(join(ROOT, 'apps/api/.env.local'), true);

  // --- Validate the accepted Matilda master (no new speech synthesis) ---
  const narrationPath = join(ACCEPTED_AUDIO_RUN, 'H01V01_narration.wav');
  const narrationManifestPath = join(ACCEPTED_AUDIO_RUN, 'H01V01_narration_manifest.json');
  const pairManifestPath = join(ACCEPTED_PAIR_RUN, 'manifest.json');
  for (const path of [narrationPath, narrationManifestPath, pairManifestPath]) {
    if (!existsSync(path)) throw new Error(`Required source is missing: ${path}`);
  }
  const narrationManifest = JSON.parse(
    await Bun.file(narrationManifestPath).text(),
  ) as NarrationManifest;
  const narrationBytes = new Uint8Array(await readFile(narrationPath));
  const narrationHash = sha256(narrationBytes);
  if (narrationManifest.narration.voiceId !== MATILDA_VOICE_ID) {
    throw new Error('Accepted master is not the selected Matilda voice');
  }
  if (narrationManifest.narration.model !== 'eleven_v3') {
    throw new Error('Accepted master is not eleven_v3');
  }
  if (narrationHash !== narrationManifest.narration.finalWavSha256) {
    throw new Error('Accepted narration WAV does not match its generation manifest');
  }
  assertClose(probeDuration(narrationPath), TOTAL_SECONDS, 0.001, 'Narration duration');
  if (narrationManifest.locked.totalDurationSeconds !== TOTAL_SECONDS) {
    throw new Error('Accepted narration manifest does not match the 18s H01 total');
  }
  const [hookRange, bodyRange] = narrationManifest.narration.phraseRanges;
  if (!hookRange) throw new Error('Narration manifest is missing the opener phrase range');
  if (!bodyRange) throw new Error('Narration manifest is missing the body phrase range');
  // Place the opener at OPENER_FROM inside the hook by prepending silence to
  // the master's take. Speech itself is never trimmed or stretched.
  const extraSilenceSeconds = OPENER_FROM - hookRange.sourceFrom;
  if (extraSilenceSeconds < 0) {
    throw new Error(
      `Master opener already starts at ${hookRange.sourceFrom}s; cannot place it at ${OPENER_FROM}s without trimming speech`,
    );
  }
  if (hookRange.sourceTo + extraSilenceSeconds > INTRO_SECONDS) {
    throw new Error(
      `Opener would end at ${(hookRange.sourceTo + extraSilenceSeconds).toFixed(2)}s, past the ${INTRO_SECONDS}s hook end`,
    );
  }

  // --- Validate the accepted START frame from the contact-sheet pair ---
  const pairManifest = JSON.parse(await Bun.file(pairManifestPath).text()) as PairManifest;
  if (!pairManifest.visualGate.inspected || pairManifest.visualGate.accepted !== true) {
    throw new Error('Contact-sheet pair visual gate is not accepted');
  }
  const framePath = pairManifest.frames.START.path;
  if (!existsSync(framePath)) throw new Error(`START frame missing: ${framePath}`);
  const frameBytes = new Uint8Array(await readFile(framePath));
  const frameHash = sha256(frameBytes);
  if (frameHash !== pairManifest.frames.START.sha256) {
    throw new Error('START frame does not match the accepted pair manifest');
  }
  const frame = await Jimp.read(Buffer.from(frameBytes));
  if (frame.bitmap.width !== WIDTH || frame.bitmap.height !== HEIGHT) {
    throw new Error(`START frame must be ${WIDTH}x${HEIGHT}`);
  }

  // --- Run dir + fresh hook derivation ---
  const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  let runId = process.env.H01_HOOK_RUN_ID?.trim() || `${CARD_ID}-hook-new-presenter-${timestamp}`;
  const outDir = resolve(process.env.H01_HOOK_OUTPUT_DIR ?? join(ROOT, 'output/h01/runs', runId));
  await mkdir(outDir, { recursive: true });
  const runManifestPath = join(outDir, 'H01V01_hook_manifest.json');
  const hookPath = join(outDir, 'H01V01_hook_from_narration.wav');
  extractHook(narrationPath, hookPath, Math.round(extraSilenceSeconds * 1000));
  assertClose(probeDuration(hookPath), INTRO_SECONDS, 0.001, 'Hook duration');
  const hookBytes = new Uint8Array(await readFile(hookPath));
  const hookHash = sha256(hookBytes);

  let manifest: Record<string, unknown>;
  if (existsSync(runManifestPath)) {
    manifest = JSON.parse(await Bun.file(runManifestPath).text()) as Record<string, unknown>;
    const inputs = manifest.inputs as Record<string, unknown>;
    runId = manifest.runId as string;
    if (inputs.narrationSha256 !== narrationHash || inputs.frameSha256 !== frameHash) {
      throw new Error('Existing resume manifest belongs to different inputs');
    }
  } else {
    const now = new Date().toISOString();
    manifest = {
      runId,
      createdAt: now,
      updatedAt: now,
      status: 'prepared',
      source: {
        cardId: CARD_ID,
        presenter: 'new light-skin woman from accepted contact-sheet pair (user-approved swap)',
        acceptedNarrationRunId: narrationManifest.runId,
        acceptedPairRun: ACCEPTED_PAIR_RUN,
        acceptedTiming: {
          openerStartsAtSeconds: OPENER_FROM,
          hookEndsAtSeconds: hookRange.sourceTo + extraSilenceSeconds,
          hookDurationSeconds: INTRO_SECONDS,
          extraSilenceSeconds,
        },
      },
      inputs: {
        narrationPath,
        narrationSha256: narrationHash,
        framePath,
        frameSha256: frameHash,
        hookPath,
        hookSha256: hookHash,
        hookDurationSeconds: probeDuration(hookPath),
      },
      animation: {
        provider: 'fal',
        model: MODEL.modelId,
        priceUsdPerOutputSecond: MODEL.priceUsdPerSecond,
        quotedOutputSeconds: INTRO_SECONDS,
        quotedCostUsd: Number((INTRO_SECONDS * MODEL.priceUsdPerSecond).toFixed(4)),
        motionPrompt: MOTION_PROMPT,
        providerAudioPolicy:
          'discarded downstream; full accepted narration WAV is the sole final audio source',
      },
    };
  }
  const persist = async (): Promise<void> => {
    (manifest as { updatedAt: string }).updatedAt = new Date().toISOString();
    await writeFile(runManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  };
  await persist();

  const animationManifest = manifest.animation as Record<string, unknown>;
  const inputsManifest = manifest.inputs as Record<string, unknown>;
  try {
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
    const frameKey = `${prefix}/START_720x1280.png`;
    const hookKey = `${prefix}/H01V01_hook_from_narration.wav`;
    await storage.put(frameKey, frameBytes, 'image/png');
    await storage.put(hookKey, hookBytes, 'audio/wav');
    inputsManifest.frameStorageKey = frameKey;
    inputsManifest.hookStorageKey = hookKey;

    const animation = new KlingAnimationProvider(required('FAL_KEY'), storage, {
      avatarModel: MODEL.modelId,
    });
    let requestId =
      typeof animationManifest.requestId === 'string'
        ? (animationManifest.requestId as string)
        : undefined;
    if (!requestId) {
      const hookUrl = await storage.getSignedUrl(hookKey, 1800);
      const submitted = await animation.submit({
        frameRef: frameKey,
        audio: { mode: 'audio_url', audioUrl: hookUrl },
        prompt: MOTION_PROMPT,
        callbackId: runId,
      });
      requestId = submitted.externalId;
      animationManifest.requestId = requestId;
      animationManifest.submittedAt = new Date().toISOString();
      manifest.status = 'submitted';
      await persist();
      console.log(`[fal] submitted request_id=${requestId}`);
    } else {
      console.log(`[fal] resuming request_id=${requestId}`);
    }

    const deadline = Date.now() + 12 * 60_000;
    let result = await animation.fetchResult(requestId);
    while (result.status === 'pending' || result.status === 'processing') {
      if (Date.now() >= deadline) {
        throw new Error(`fal timeout for ${requestId}; rerun with H01_HOOK_OUTPUT_DIR=${outDir}`);
      }
      await Bun.sleep(5_000);
      result = await animation.fetchResult(requestId);
    }
    if (result.status !== 'completed' || !result.videoUrl) {
      throw new Error(
        `fal failed: ${result.failureCode ?? ''} ${result.failureMessage ?? ''}`.trim(),
      );
    }

    const videoResponse = await fetch(result.videoUrl);
    if (!videoResponse.ok) throw new Error(`fal video download returned ${videoResponse.status}`);
    const videoPath = join(outDir, 'H01V01_hook_fal_source.mp4');
    const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
    await writeFile(videoPath, videoBytes);

    Object.assign(animationManifest, {
      completedAt: new Date().toISOString(),
      videoPath,
      videoSha256: sha256(videoBytes),
      videoDurationSeconds: probeDuration(videoPath),
    });
    manifest.status = 'completed';
    await persist();

    console.log(
      JSON.stringify(
        {
          runId,
          quotedCostUsd: animationManifest.quotedCostUsd,
          videoPath,
          videoDurationSeconds: animationManifest.videoDurationSeconds,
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
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
