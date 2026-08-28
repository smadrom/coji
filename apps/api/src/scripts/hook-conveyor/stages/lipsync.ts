/** Historical stage: fal Kling LipSync (audio-to-video, $0.014 per 5s).
 *  Kept for the one-off revoice-h01v01-hook.ts CLI. The conveyor itself uses
 *  ElevenLabs STS (stages/revoice.ts) since 2026-08-28 — no lipsync pass. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { S3StorageProvider } from '../../../providers/s3.ts';
import {
  FAL_QUEUE_BASE,
  falAppBase,
  falRequest,
  falWaitCompletion,
  required,
  sha256,
} from '../util.ts';

const MODEL = 'fal-ai/kling-video/lipsync/audio-to-video';
const PRICE_USD_PER_5S = 0.014;

export interface LipsyncResult {
  videoPath: string;
  videoSha256: string;
  quotedCostUsd: number;
}

export async function lipsyncRevoice(opts: {
  videoPath: string;
  audioPath: string;
  outDir: string;
  storagePrefix: string;
  resumeRequestId?: string;
  onRequestId?: (id: string) => Promise<void>;
}): Promise<LipsyncResult> {
  const videoBytes = new Uint8Array(await readFile(opts.videoPath));
  const audioBytes = new Uint8Array(await readFile(opts.audioPath));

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
  const videoKey = `${opts.storagePrefix}/hook_v3pro_source.mp4`;
  const audioKey = `${opts.storagePrefix}/revoice.wav`;
  await storage.put(videoKey, videoBytes, 'video/mp4');
  await storage.put(audioKey, audioBytes, 'audio/wav');

  let requestId = opts.resumeRequestId;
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
    await opts.onRequestId?.(requestId); // persist BEFORE polling: retry is free
  }

  await falWaitCompletion(apiKey, MODEL, requestId);
  const result = await falRequest<{ video?: { url?: unknown } }>(
    apiKey,
    'GET',
    `${FAL_QUEUE_BASE}/${falAppBase(MODEL)}/requests/${requestId}`,
  );
  const resultUrl = typeof result.video?.url === 'string' ? result.video.url : null;
  if (!resultUrl) throw new Error('fal result has no video.url');
  const resultResponse = await fetch(resultUrl);
  if (!resultResponse.ok) throw new Error(`video download returned ${resultResponse.status}`);
  const resultBytes = new Uint8Array(await resultResponse.arrayBuffer());
  const outDir = resolve(opts.outDir);
  const videoPath = join(outDir, 'final_matilda.mp4');
  await writeFile(videoPath, resultBytes);
  return { videoPath, videoSha256: sha256(resultBytes), quotedCostUsd: PRICE_USD_PER_5S };
}
