/** Stage 3: Kling v3 Standard i2v with native audio (the model speaks the line
 *  with its own timing). Standard = 720p output natively — the delivery
 *  resolution is chosen AT THE MODEL, never post-scaled (user decision
 *  2026-08-28: video 720 only, no FullHD). One paid fal call: 5s x $0.126 = $0.63. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import { S3StorageProvider } from '../../../providers/s3.ts';
import { videoPrompt } from '../prompts.ts';
import {
  FAL_QUEUE_BASE,
  falAppBase,
  falRequest,
  falWaitCompletion,
  required,
  sha256,
} from '../util.ts';

const MODEL = 'fal-ai/kling-video/v3/standard/image-to-video';
const PRICE_USD_PER_SECOND_AUDIO_ON = 0.126;
const DURATION_SECONDS = 5;
const FRAME_WIDTH = 720;
const FRAME_HEIGHT = 1280;

export interface VideoResult {
  videoPath: string;
  videoSha256: string;
  quotedCostUsd: number;
}

export async function generateVideo(opts: {
  startFramePath: string;
  startFrameSha256?: string;
  line: string;
  subject?: 'woman' | 'man';
  endFramePath?: string;
  outDir: string;
  storagePrefix: string;
  resumeRequestId?: string;
  onRequestId?: (id: string) => Promise<void>;
}): Promise<VideoResult> {
  const frameBytes = new Uint8Array(await readFile(opts.startFramePath));
  const frameHash = sha256(frameBytes);
  if (opts.startFrameSha256 && opts.startFrameSha256 !== frameHash) {
    throw new Error('START frame does not match the frames-manifest hash');
  }
  const frame = await Jimp.read(Buffer.from(frameBytes));
  if (frame.bitmap.width !== FRAME_WIDTH || frame.bitmap.height !== FRAME_HEIGHT) {
    throw new Error(`START frame must be ${FRAME_WIDTH}x${FRAME_HEIGHT}`);
  }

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
  const frameKey = `${opts.storagePrefix}/START_720x1280.png`;
  await storage.put(frameKey, frameBytes, 'image/png');

  // END frame anchors the trajectory (user decision 2026-08-28: always on) —
  // the model must travel START→END instead of improvising mid-clip motion.
  let endFrameKey: string | null = null;
  if (opts.endFramePath) {
    const endBytes = new Uint8Array(await readFile(opts.endFramePath));
    const endFrame = await Jimp.read(Buffer.from(endBytes));
    if (endFrame.bitmap.width !== FRAME_WIDTH || endFrame.bitmap.height !== FRAME_HEIGHT) {
      throw new Error(`END frame must be ${FRAME_WIDTH}x${FRAME_HEIGHT}`);
    }
    endFrameKey = `${opts.storagePrefix}/END_720x1280.png`;
    await storage.put(endFrameKey, endBytes, 'image/png');
  }

  let requestId = opts.resumeRequestId;
  if (!requestId) {
    const imageUrl = await storage.getSignedUrl(frameKey, 1800);
    const endImageUrl = endFrameKey ? await storage.getSignedUrl(endFrameKey, 1800) : null;
    const submitted = await falRequest<{ request_id?: unknown }>(
      apiKey,
      'POST',
      `${FAL_QUEUE_BASE}/${MODEL}`,
      {
        start_image_url: imageUrl,
        ...(endImageUrl ? { end_image_url: endImageUrl } : {}),
        // Single prompt + end_image anchor (proven combo; fal rejects
        // multi_prompt together with end_image_url — 422, 2026-08-31).
        // cfg_scale above the 0.5 default: stick harder to the prompt
        // (line wording, choreography). Timing/text are enforced by the
        // QC stage + re-roll, not by prompt structure.
        prompt: videoPrompt(opts.line, opts.subject),
        cfg_scale: 0.8,
        duration: String(DURATION_SECONDS),
        generate_audio: true,
      },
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
  const videoUrl = typeof result.video?.url === 'string' ? result.video.url : null;
  if (!videoUrl) throw new Error('fal result has no video.url');
  const videoResponse = await fetch(videoUrl);
  if (!videoResponse.ok) throw new Error(`video download returned ${videoResponse.status}`);
  const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
  const outDir = resolve(opts.outDir);
  const videoPath = join(outDir, 'hook_v3pro_source.mp4');
  await writeFile(videoPath, videoBytes);
  return {
    videoPath,
    videoSha256: sha256(videoBytes),
    quotedCostUsd: Number((DURATION_SECONDS * PRICE_USD_PER_SECOND_AUDIO_ON).toFixed(4)),
  };
}
