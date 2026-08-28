/** Stage 1: one paid Gemini 3 contact-sheet call -> deterministic crop ->
 *  START/END PNGs + review collage + manifest. Raw is written before any
 *  post-processing; fromRaw re-crops an existing raw for free. */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import {
  type ExtractedPanels,
  type PanelBoxes,
  detectPanelBoxes,
  extractPanels,
} from '../../contact-sheet-crop.ts';
import type { HookVariant } from '../batch.ts';
import { contactSheetPrompt } from '../prompts.ts';
import { required, safeDiagnostic, sha256 } from '../util.ts';

const IMAGE_ENDPOINT = 'https://openrouter.ai/api/v1/images';
const MODEL = 'google/gemini-3-pro-image';
const PROVIDER_TAG = 'google-ai-studio/global';
const ASPECT_RATIO = '1:1'; // no 9:8 enum on this endpoint; prompt drives layout
const RESOLUTION = '2K';
const TARGET_WIDTH = 720;
const TARGET_HEIGHT = 1280;

export interface FramesResult {
  startPath: string;
  endPath: string;
  reviewPath: string;
  manifestPath: string;
  rawPath: string;
  exactCostUsd: number | null;
}

interface ImageResponse {
  id?: unknown;
  model?: unknown;
  provider?: unknown;
  error?: { message?: unknown };
  data?: Array<{ b64_json?: unknown; media_type?: unknown }>;
  usage?: { cost?: unknown };
}

function extensionForMime(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  return '.png';
}

function mimeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

function scalarString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function scalarNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function writePanelsAndReview(sheet: InstanceType<typeof Jimp>, outDir: string) {
  const boxes: PanelBoxes = detectPanelBoxes(sheet.bitmap);
  const panels: ExtractedPanels = await extractPanels(sheet, boxes, TARGET_WIDTH, TARGET_HEIGHT);
  const startPath = join(outDir, 'START_720x1280.png');
  const endPath = join(outDir, 'END_720x1280.png');
  await Promise.all([
    writeFile(startPath, panels.start.bytes),
    writeFile(endPath, panels.end.bytes),
  ]);
  const review = new Jimp({ width: TARGET_WIDTH * 2, height: TARGET_HEIGHT, color: 0x000000ff });
  review.composite(await Jimp.read(Buffer.from(panels.start.bytes)), 0, 0);
  review.composite(await Jimp.read(Buffer.from(panels.end.bytes)), TARGET_WIDTH, 0);
  const reviewBytes = new Uint8Array(await review.getBuffer('image/png'));
  const reviewPath = join(outDir, 'review_START-left_END-right_1440x1280.png');
  await writeFile(reviewPath, reviewBytes);
  return { boxes, panels, startPath, endPath, reviewPath, reviewBytes };
}

/** Returns null on dry-run (manifest written, zero paid calls). */
export async function generateFrames(opts: {
  outDir: string;
  variant?: HookVariant;
  dryRun?: boolean;
  fromRaw?: string;
  /** Fired right after the paid raw is written, before crop — lets the caller
   *  persist the raw path so a crop crash re-crops for free instead of re-paying. */
  onRawWritten?: (rawPath: string) => Promise<void>;
}): Promise<FramesResult | null> {
  const outDir = resolve(opts.outDir);
  const prompt = contactSheetPrompt(opts.variant);
  const manifestPath = join(outDir, 'frames-manifest.json');

  const baseManifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    stage: 'frames',
    variant: opts.variant ?? null,
    provider: 'openrouter',
    endpoint: IMAGE_ENDPOINT,
    model: MODEL,
    providerTag: PROVIDER_TAG,
    dryRun: Boolean(opts.dryRun),
    paidImageCalls: opts.dryRun || opts.fromRaw ? 0 : 1,
    promptVerbatim: prompt,
    requestContract: {
      aspectRatio: ASPECT_RATIO,
      aspectRatioNote: 'endpoint has no 9:8 enum; 1:1 is the closest supported value',
      resolution: RESOLUTION,
      n: 1,
    },
  };

  if (opts.dryRun) {
    await writeFile(manifestPath, `${JSON.stringify(baseManifest, null, 2)}\n`);
    return null;
  }

  let rawPath: string;
  let payload: ImageResponse | null = null;
  if (opts.fromRaw) {
    rawPath = resolve(opts.fromRaw);
  } else {
    const apiKey = required('OPENROUTER_API_KEY');
    const response = await fetch(IMAGE_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.OPENROUTER_SITE_URL?.trim() || 'http://localhost:5173',
        'X-Title': process.env.OPENROUTER_APP_NAME?.trim() || 'coji',
      },
      body: JSON.stringify({
        model: MODEL,
        prompt,
        n: 1,
        aspect_ratio: ASPECT_RATIO,
        resolution: RESOLUTION,
        provider: { only: [PROVIDER_TAG], allow_fallbacks: false },
      }),
    });
    const headerRequestId = response.headers.get('x-request-id');
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`OpenRouter HTTP ${response.status}: ${safeDiagnostic(responseText)}`);
    }
    try {
      payload = JSON.parse(responseText) as ImageResponse;
    } catch {
      throw new Error('OpenRouter returned invalid JSON');
    }
    if (payload.error?.message) {
      throw new Error(`OpenRouter image error: ${safeDiagnostic(payload.error.message)}`);
    }
    const image = payload.data?.find((c) => typeof c.b64_json === 'string');
    if (!image || typeof image.b64_json !== 'string') {
      throw new Error('OpenRouter returned no generated image');
    }
    const rawBytes = new Uint8Array(Buffer.from(image.b64_json, 'base64'));
    const rawMime = scalarString(image.media_type) || 'image/png';
    rawPath = join(outDir, `contact_sheet_raw${extensionForMime(rawMime)}`);
    // Raw first, before any post-processing — a crashed crop keeps the paid asset.
    await Promise.all([
      writeFile(rawPath, rawBytes),
      writeFile(
        join(outDir, 'openrouter-response.json'),
        `${JSON.stringify({ ...payload, requestId: scalarString(payload.id) || scalarString(headerRequestId) }, null, 2)}\n`,
      ),
    ]);
    // Let the orchestrator persist framesRaw NOW, so a crop crash below
    // re-crops this raw for free on the next run instead of re-paying.
    await opts.onRawWritten?.(rawPath);
  }

  const rawBytes = new Uint8Array(await readFile(rawPath));
  // Jimp.read's structural return type is not assignable to InstanceType<typeof Jimp>
  // (jimp 1.x conditional-type quirk); same runtime object, cast once at the boundary.
  const sheet = (await Jimp.read(Buffer.from(rawBytes))) as InstanceType<typeof Jimp>;
  const { boxes, panels, startPath, endPath, reviewPath, reviewBytes } =
    await writePanelsAndReview(sheet, outDir);

  const manifest = {
    ...baseManifest,
    dryRun: false,
    fromRaw: opts.fromRaw ?? null,
    raw: {
      path: rawPath,
      mime: mimeForPath(rawPath),
      sha256: sha256(rawBytes),
      width: sheet.bitmap.width,
      height: sheet.bitmap.height,
    },
    crop: {
      boxes,
      diagnostics: {
        marginFractionW: (sheet.bitmap.width - boxes.outer.w) / sheet.bitmap.width,
        marginFractionH: (sheet.bitmap.height - boxes.outer.h) / sheet.bitmap.height,
      },
    },
    frames: {
      START: { path: startPath, sha256: sha256(panels.start.bytes) },
      END: { path: endPath, sha256: sha256(panels.end.bytes) },
    },
    review: { path: reviewPath, sha256: sha256(reviewBytes) },
    cost: {
      exactUsd: payload ? scalarNumber(payload.usage?.cost) : null,
      source: payload ? 'OpenRouter usage.cost' : 'reprocessed from existing raw',
    },
  };
  // Never clobber an existing manifest from an earlier stage run of this variant.
  const finalManifestPath = existsSync(manifestPath) && opts.fromRaw
    ? join(outDir, 'frames-manifest-recrop.json')
    : manifestPath;
  await writeFile(finalManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return {
    startPath,
    endPath,
    reviewPath,
    manifestPath: finalManifestPath,
    rawPath,
    exactCostUsd: manifest.cost.exactUsd,
  };
}
