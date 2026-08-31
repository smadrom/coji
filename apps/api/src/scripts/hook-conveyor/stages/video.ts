/** Stage 3: Kling v3 Standard i2v with native audio (the model speaks the line
 *  with its own timing). Standard = 720p output natively — the delivery
 *  resolution is chosen AT THE MODEL, never post-scaled (user decision
 *  2026-08-28: video 720 only, no FullHD). One paid fal call: 5s x $0.126 = $0.63. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import { S3StorageProvider } from '../../../providers/s3.ts';
import { VIDEO_PROMPTS, videoPrompt, videoPromptH3 } from '../prompts.ts';
import {
  FAL_QUEUE_BASE,
  falAppBase,
  falRequest,
  falWaitCompletion,
  required,
  sha256,
} from '../util.ts';

const DURATION_SECONDS = 5;
const FRAME_WIDTH = 720;
const FRAME_HEIGHT = 1280;

/** Video model variants (user decision 2026-08-31: probe H3 Max as a cheaper,
 *  timestamp-prompt-capable alternative to Kling — see
 *  materials/references/2026-08-31-video-models-dialogue-comparison.md).
 *  kling stays the default; h3max is the probe path. */
export const VIDEO_MODELS = {
  kling: {
    promptVersion: VIDEO_PROMPTS.kling.active,
    endpoint: 'fal-ai/kling-video/v3/standard/image-to-video',
    priceUsdPerSecondAudioOn: 0.126,
    buildBody: (p: { imageUrl: string; endImageUrl: string | null; line: string; subject?: 'woman' | 'man' }) => ({
      start_image_url: p.imageUrl,
      ...(p.endImageUrl ? { end_image_url: p.endImageUrl } : {}),
      // Single prompt + end_image anchor (proven combo; fal rejects
      // multi_prompt together with end_image_url — 422, 2026-08-31).
      // cfg_scale above the 0.5 default: stick harder to the prompt
      // (line wording, choreography). Timing/text are enforced by the
      // QC stage + re-roll, not by prompt structure.
      prompt: videoPrompt(p.line, p.subject),
      cfg_scale: 0.8,
      duration: String(DURATION_SECONDS),
      generate_audio: true,
    }),
  },
  h3max: {
    promptVersion: VIDEO_PROMPTS.h3max.active,
    endpoint: 'minimax/h3-max/image-to-video',
    // Promo launch rate $0.04/s at 768P until 2026-09-01, then $0.08/s.
    priceUsdPerSecondAudioOn: 0.04,
    buildBody: (p: { imageUrl: string; endImageUrl: string | null; line: string; subject?: 'woman' | 'man' }) => ({
      image_url: p.imageUrl,
      ...(p.endImageUrl ? { end_image_url: p.endImageUrl } : {}),
      // Timestamped variant: H3 reads timecodes — speech onset becomes a
      // parameter (probe take5 spoke at 1.83s, uncomfortably close to the turn).
      prompt: videoPromptH3(p.line, p.subject),
      duration: DURATION_SECONDS,
      resolution: '768P',
      // 'balanced', NOT 'quality': the expansion rewrite dropped the
      // timecode discipline and take11 came back with speech at 0.90s
      // (QC-rejected). Enriching the prompt hurts our exact beats.
      prompt_expansion_mode: 'balanced',
    }),
  },
} as const;
export type VideoModelId = keyof typeof VIDEO_MODELS;

/** Quoted cost of one paid video take for the given model (dry-run/budget). */
export function quotedVideoCostUsd(model: VideoModelId): number {
  return Number((DURATION_SECONDS * VIDEO_MODELS[model].priceUsdPerSecondAudioOn).toFixed(4));
}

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
  /** Default kling = the proven path; h3max for the 2026-08-31 probe. */
  model?: VideoModelId;
}): Promise<VideoResult> {
  const model = VIDEO_MODELS[opts.model ?? 'kling'];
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
  let body: Record<string, unknown> | undefined;
  if (!requestId) {
    const imageUrl = await storage.getSignedUrl(frameKey, 1800);
    const endImageUrl = endFrameKey ? await storage.getSignedUrl(endFrameKey, 1800) : null;
    body = model.buildBody({
      imageUrl,
      endImageUrl,
      line: opts.line,
      subject: opts.subject,
    });
    const submitted = await falRequest<{ request_id?: unknown }>(
      apiKey,
      'POST',
      `${FAL_QUEUE_BASE}/${model.endpoint}`,
      body,
    );
    if (typeof submitted.request_id !== 'string' || !submitted.request_id) {
      throw new Error('fal returned no request_id');
    }
    requestId = submitted.request_id;
    await opts.onRequestId?.(requestId); // persist BEFORE polling: retry is free
  }

  await falWaitCompletion(apiKey, model.endpoint, requestId);
  const result = await falRequest<{ video?: { url?: unknown } }>(
    apiKey,
    'GET',
    `${FAL_QUEUE_BASE}/${falAppBase(model.endpoint)}/requests/${requestId}`,
  );
  const videoUrl = typeof result.video?.url === 'string' ? result.video.url : null;
  if (!videoUrl) throw new Error('fal result has no video.url');
  const videoResponse = await fetch(videoUrl);
  if (!videoResponse.ok) throw new Error(`video download returned ${videoResponse.status}`);
  const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
  const outDir = resolve(opts.outDir);
  const videoPath = join(outDir, 'hook_v3pro_source.mp4');
  await writeFile(videoPath, videoBytes);
  // Prompt provenance: the exact rendered prompt + registry version, saved
  // next to the take (user decision 2026-08-31). In resume mode `body` is
  // undefined — the take already has its prompt.txt from the submit run.
  if (typeof body !== 'undefined') {
    await writeFile(
      join(outDir, 'prompt.txt'),
      `model: ${opts.model ?? 'kling'}
promptVersion: ${model.promptVersion}

${(body as { prompt?: string }).prompt ?? ''}
`,
    );
  }
  return {
    videoPath,
    videoSha256: sha256(videoBytes),
    quotedCostUsd: Number((DURATION_SECONDS * model.priceUsdPerSecondAudioOn).toFixed(4)),
  };
}
