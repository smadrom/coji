/**
 * Generate a START/END 9:16 pair from one Gemini 3 contact-sheet call and
 * deterministically crop it into two animation-ready 720x1280 PNGs.
 *
 * Preflight (zero paid calls):
 *   CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *
 * Live, exactly one paid OpenRouter image call:
 *   bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *
 * From-raw reprocessing (zero paid calls, no API key needed): re-crop an
 * already-generated raw image and write panels + manifest next to it:
 *   CONTACT_SHEET_FROM_RAW=output/<run>/contact_sheet_raw.jpg bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *
 * Spec: docs/superpowers/specs/2026-08-27-contact-sheet-pair-crop-ready-design.md
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import {
  type ExtractedPanels,
  type PanelBoxes,
  detectPanelBoxes,
  extractPanels,
} from './contact-sheet-crop.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const SCRIPT_PATH = resolve(import.meta.path);
const IMAGE_ENDPOINT = 'https://openrouter.ai/api/v1/images';
const MODEL = 'google/gemini-3-pro-image';
const PROVIDER_TAG = 'google-ai-studio/global';
const ASPECT_RATIO = '1:1'; // no 9:8 enum on this endpoint; prompt drives layout
const RESOLUTION = '2K';
const TARGET_WIDTH = 720;
const TARGET_HEIGHT = 1280;

const SCENE_PROMPT = `Create a single 9:8 contact-sheet image consisting of exactly two tall portrait photographs placed side by side.

The canvas is divided vertically into two equal halves:

- LEFT HALF = one complete 9:16 portrait photo
- RIGHT HALF = one complete 9:16 portrait photo

Each photo occupies 50% of the total canvas width and 100% of the total canvas height.

DO NOT make the individual photos square, 1:1, 4:5, or landscape. Both individual panels must be visibly tall smartphone-video frames with an exact 9:16 portrait composition. Do not crop their top or bottom.

These are START and END frames from the same handheld front-camera smartphone video, filmed a few seconds apart.

A 30-year-old American woman casually films herself at home. Generate a new believable woman, casual outfit and lived-in contemporary American home on every iteration.

LEFT / START: strong spontaneous surprise, wide eyes, open mouth, one hand instinctively on her chest, looking slightly away from camera.

RIGHT / END: exact same woman with identical face, hairstyle and eye color (same iris shade in both frames), same clothes and same room a few seconds later, now turning toward the phone with sincere curiosity: brows slightly lifted, eyes engaged, the open palm of one hand pressed flat against her cheek and jawline with fingers held together pointing up along the cheek, mouth fully visible. No peace sign, no V sign, no spread fingers, no waving.

The smartphone naturally moves between frames: slightly different position, tilt, framing and background parallax. The environment and objects remain consistent. It must feel like two frames extracted from one continuous handheld recording.

Authentic casual UGC smartphone quality: front-facing wide-angle camera, ordinary available indoor/daylight lighting, slightly imperfect exposure and white balance, natural skin texture, mild smartphone sharpening/compression. No cinematic lighting, no studio photography, no professional color grading.

LAYOUT IS CRITICAL: final canvas = 9:8. Two equal columns. Each column = exactly 9:16. Both portrait frames extend from the very top to the very bottom of the output image.`;

const PROMPT = `${SCENE_PROMPT}

CRITICAL OUTPUT PURITY (for frame extraction):
- The two photographs fill the entire canvas edge-to-edge: no outer margins, borders, frames, matte, background canvas, or colored edges anywhere.
- Absolutely no text, letters, words, captions, labels, watermarks, or UI elements anywhere in the image.
- The two panels touch each other directly at the vertical center; at most a thin 2px neutral divider line, no gap.
- Each panel is a complete uncropped 9:16 frame: photo content reaches the exact top and bottom edges of the canvas.
- Identity lock: the woman's eye color, iris shade, face shape and hairstyle must be pixel-consistent between the two panels.`;

interface ImageResponse {
  id?: unknown;
  model?: unknown;
  provider?: unknown;
  error?: { message?: unknown };
  data?: Array<{ b64_json?: unknown; media_type?: unknown }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    cost?: unknown;
  };
}

function timestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, '')
    .replace('T', '-');
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function scalarString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function scalarNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeDiagnostic(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value);
  return raw.replace(/sk-or-v1-[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 1_000);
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

const CROP_CONTRACT = {
  module: 'apps/api/src/scripts/contact-sheet-crop.ts',
  targetPerPanel: { width: TARGET_WIDTH, height: TARGET_HEIGHT },
  order: ['START left', 'END right'],
};

interface PostProcessedPanels {
  boxes: PanelBoxes;
  panels: ExtractedPanels;
  startPath: string;
  endPath: string;
  reviewPath: string;
  reviewBytes: Uint8Array;
}

async function writePanelsAndReview(
  sheet: InstanceType<typeof Jimp>,
  outDir: string,
): Promise<PostProcessedPanels> {
  const boxes = detectPanelBoxes(sheet.bitmap);
  const panels = await extractPanels(sheet, boxes, TARGET_WIDTH, TARGET_HEIGHT);
  const startPath = join(outDir, 'START_720x1280.png');
  const endPath = join(outDir, 'END_720x1280.png');
  await Promise.all([
    writeFile(startPath, panels.start.bytes),
    writeFile(endPath, panels.end.bytes),
  ]);

  const review = new Jimp({
    width: TARGET_WIDTH * 2,
    height: TARGET_HEIGHT,
    color: 0x000000ff,
  });
  review.composite(await Jimp.read(Buffer.from(panels.start.bytes)), 0, 0);
  review.composite(await Jimp.read(Buffer.from(panels.end.bytes)), TARGET_WIDTH, 0);
  const reviewBytes = new Uint8Array(await review.getBuffer('image/png'));
  const reviewPath = join(outDir, 'review_START-left_END-right_1440x1280.png');
  await writeFile(reviewPath, reviewBytes);

  return { boxes, panels, startPath, endPath, reviewPath, reviewBytes };
}

function cropManifestSection(sheet: InstanceType<typeof Jimp>, boxes: PanelBoxes) {
  return {
    boxes,
    diagnostics: {
      marginFractionW: (sheet.bitmap.width - boxes.outer.w) / sheet.bitmap.width,
      marginFractionH: (sheet.bitmap.height - boxes.outer.h) / sheet.bitmap.height,
    },
  };
}

const VISUAL_GATE_PENDING = {
  inspected: false,
  accepted: null,
  note: 'Must be completed after inspecting START, END and the review collage.',
};

/**
 * Reprocess an already-generated raw image without any paid call: crop it
 * into START/END panels and write the outputs plus a manifest into the raw
 * file's own directory. Never overwrites an existing manifest.json (the
 * original run's record) — falls back to manifest-recrop.json.
 */
async function reprocessFromRaw(fromRaw: string): Promise<void> {
  const rawPath = resolve(fromRaw);
  const outDir = dirname(rawPath);
  const rawBytes = new Uint8Array(await readFile(rawPath));
  // Jimp.read's structural return type is not assignable to
  // InstanceType<typeof Jimp> (jimp 1.x conditional-type quirk in `write`);
  // same runtime object, so cast once at the boundary.
  const sheet = (await Jimp.read(Buffer.from(rawBytes))) as InstanceType<typeof Jimp>;
  const { boxes, panels, startPath, endPath, reviewPath, reviewBytes } = await writePanelsAndReview(
    sheet,
    outDir,
  );

  const manifestPath = existsSync(join(outDir, 'manifest.json'))
    ? join(outDir, 'manifest-recrop.json')
    : join(outDir, 'manifest.json');
  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    checkedInScript: SCRIPT_PATH,
    fromRaw: rawPath,
    dryRun: false,
    paidImageCalls: 0,
    cropContract: CROP_CONTRACT,
    raw: {
      path: rawPath,
      mime: mimeForPath(rawPath),
      sha256: sha256(rawBytes),
      width: sheet.bitmap.width,
      height: sheet.bitmap.height,
    },
    crop: cropManifestSection(sheet, boxes),
    frames: {
      START: { path: startPath, sha256: sha256(panels.start.bytes) },
      END: { path: endPath, sha256: sha256(panels.end.bytes) },
    },
    review: { path: reviewPath, sha256: sha256(reviewBytes) },
    cost: {
      exactUsd: null,
      source: 'reprocessed from existing raw; see original run manifest',
    },
    visualGate: VISUAL_GATE_PENDING,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    JSON.stringify(
      {
        fromRaw: rawPath,
        paidImageCalls: 0,
        cropBoxes: boxes,
        startPath,
        endPath,
        reviewPath,
        manifestPath,
      },
      null,
      2,
    ),
  );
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

async function main(): Promise<void> {
  await loadEnvFile(join(ROOT, '.env.local'));
  await loadEnvFile(join(ROOT, 'apps/api/.env'));
  await loadEnvFile(join(ROOT, 'apps/api/.env.local'), true);

  const dryRun =
    process.env.CONTACT_SHEET_DRY_RUN?.trim() === 'true' || Bun.argv.includes('--dry-run');

  // From-raw reprocessing: no paid call, no API key, no new run directory.
  const fromRaw = process.env.CONTACT_SHEET_FROM_RAW?.trim();
  if (fromRaw) {
    await reprocessFromRaw(fromRaw);
    return;
  }

  const runId = `contact-sheet-pair-gemini3-${dryRun ? 'preflight' : 'run'}-${timestamp()}`;
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`Unsafe run id: ${runId}`);
  const outDir = resolve(ROOT, 'output', runId);

  const baseManifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    runId,
    provider: 'openrouter',
    endpoint: IMAGE_ENDPOINT,
    model: MODEL,
    providerTag: PROVIDER_TAG,
    checkedInScript: SCRIPT_PATH,
    dryRun,
    paidImageCalls: dryRun ? 0 : 1,
    promptVerbatim: PROMPT,
    scenePromptVerbatim: SCENE_PROMPT,
    requestContract: {
      aspectRatio: ASPECT_RATIO,
      aspectRatioNote: 'endpoint has no 9:8 enum; 1:1 is the closest supported value',
      resolution: RESOLUTION,
      n: 1,
    },
    cropContract: CROP_CONTRACT,
  };
  const manifestPath = join(outDir, 'manifest.json');

  if (dryRun) {
    await mkdir(outDir, { recursive: false });
    await writeFile(manifestPath, `${JSON.stringify(baseManifest, null, 2)}\n`);
    console.log(JSON.stringify({ dryRun, paidImageCalls: 0, manifestPath }, null, 2));
    return;
  }

  // Live path only: require credentials before creating the output directory,
  // so a keyless run fails fast and leaves no empty directory behind.
  const apiKey = required('OPENROUTER_API_KEY');
  const referer = process.env.OPENROUTER_SITE_URL?.trim() || 'http://localhost:5173';
  const title = process.env.OPENROUTER_APP_NAME?.trim() || 'coji';

  await mkdir(outDir, { recursive: false });

  const response = await fetch(IMAGE_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': referer,
      'X-Title': title,
    },
    body: JSON.stringify({
      model: MODEL,
      prompt: PROMPT,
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
  let payload: ImageResponse;
  try {
    payload = JSON.parse(responseText) as ImageResponse;
  } catch {
    throw new Error('OpenRouter returned invalid JSON');
  }
  if (payload.error?.message) {
    throw new Error(`OpenRouter image error: ${safeDiagnostic(payload.error.message)}`);
  }
  const image = payload.data?.find((candidate) => typeof candidate.b64_json === 'string');
  if (!image || typeof image.b64_json !== 'string') {
    throw new Error('OpenRouter returned no generated image');
  }
  const rawBytes = new Uint8Array(Buffer.from(image.b64_json, 'base64'));
  const rawMime = scalarString(image.media_type) || 'image/png';
  const rawPath = join(outDir, `contact_sheet_raw${extensionForMime(rawMime)}`);
  const responsePath = join(outDir, 'openrouter-response.json');
  await Promise.all([
    writeFile(rawPath, rawBytes),
    writeFile(responsePath, `${JSON.stringify(payload, null, 2)}\n`),
  ]);

  // Jimp.read's structural return type is not assignable to
  // InstanceType<typeof Jimp> (jimp 1.x conditional-type quirk in `write`);
  // same runtime object, so cast once at the boundary.
  const sheet = (await Jimp.read(Buffer.from(rawBytes))) as InstanceType<typeof Jimp>;
  const { boxes, panels, startPath, endPath, reviewPath, reviewBytes } = await writePanelsAndReview(
    sheet,
    outDir,
  );

  const manifest = {
    ...baseManifest,
    response: {
      path: responsePath,
      requestId: scalarString(payload.id) || scalarString(headerRequestId),
      model: scalarString(payload.model),
      provider: scalarString(payload.provider),
    },
    raw: {
      path: rawPath,
      mime: rawMime,
      sha256: sha256(rawBytes),
      width: sheet.bitmap.width,
      height: sheet.bitmap.height,
    },
    crop: cropManifestSection(sheet, boxes),
    frames: {
      START: { path: startPath, sha256: sha256(panels.start.bytes) },
      END: { path: endPath, sha256: sha256(panels.end.bytes) },
    },
    review: { path: reviewPath, sha256: sha256(reviewBytes) },
    cost: {
      exactUsd: scalarNumber(payload.usage?.cost),
      source: 'OpenRouter usage.cost',
    },
    visualGate: VISUAL_GATE_PENDING,
    downstream: { fal: false, kling: false, video: false, telegram: false },
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    JSON.stringify(
      {
        dryRun,
        paidImageCalls: 1,
        exactCostUsd: manifest.cost.exactUsd,
        cropBoxes: boxes,
        startPath,
        endPath,
        reviewPath,
        manifestPath,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
});
