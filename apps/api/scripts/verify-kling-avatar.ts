/**
 * Manual one-off: end-to-end smoke of the Kling avatar path on live fal —
 * Kling TTS (en voice) → Kling AI Avatar v2 standard (portrait + mp3) → mp4.
 *
 * Usage:  FAL_KEY=... bun run apps/api/scripts/verify-kling-avatar.ts
 *
 * Uses fal's public example portrait. Downloads the result to
 * .storage/kling-probe/avatar-test.mp4. PAID: one TTS call (sub-cent) + one
 * avatar job (~$0.0562 × seconds of audio).
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const apiKey = process.env.FAL_KEY;
if (!apiKey) {
  console.error('FAL_KEY is required');
  process.exit(1);
}

const BASE = 'https://queue.fal.run';
const APP_BASE = 'fal-ai/kling-video';
const TTS_MODEL = 'fal-ai/kling-video/v1/tts';
const AVATAR_MODEL = 'fal-ai/kling-video/ai-avatar/v2/standard';
const IMAGE_URL =
  'https://storage.googleapis.com/falserverless/example_inputs/kling_ai_avatar_input.jpg';
const OUT_DIR = resolve(import.meta.dir, '../../../.storage/kling-probe');

const VOICE_ID = process.env.KLING_VOICE_ID ?? 'oversea_male1';
const TEXT =
  'Hi! This is a live end-to-end test of the coji Kling provider: text to speech, then a talking avatar.';

async function fal(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${BASE}/${path}`, {
    ...init,
    headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${await res.text()}`);
  return res;
}

async function submit(model: string, body: unknown): Promise<string> {
  const json = (await (
    await fal(model, { method: 'POST', body: JSON.stringify(body) })
  ).json()) as { request_id: string };
  return json.request_id;
}

async function waitResult<T>(requestId: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = (await (await fal(`${APP_BASE}/requests/${requestId}/status`)).json()) as {
      status: string;
    };
    if (status.status === 'COMPLETED') {
      return (await (await fal(`${APP_BASE}/requests/${requestId}`)).json()) as T;
    }
    if (Date.now() >= deadline)
      throw new Error(`request ${requestId} not COMPLETED in ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

await mkdir(OUT_DIR, { recursive: true });

console.log(`1/2 TTS (${VOICE_ID})…`);
const ttsId = await submit(TTS_MODEL, { text: TEXT, voice_id: VOICE_ID, voice_speed: 1 });
const tts = await waitResult<{ audio?: { url?: string } }>(ttsId, 120_000);
if (!tts.audio?.url) throw new Error(`TTS result has no audio.url: ${JSON.stringify(tts)}`);
console.log(`    audio: ${tts.audio.url}`);

console.log('2/2 Avatar (standard)…');
const avId = await submit(AVATAR_MODEL, {
  image_url: IMAGE_URL,
  audio_url: tts.audio.url,
  prompt: 'A person speaking naturally to camera.',
});
const av = await waitResult<{ video?: { url?: string }; duration?: number }>(avId, 600_000);
if (!av.video?.url) throw new Error(`avatar result has no video.url: ${JSON.stringify(av)}`);
const bytes = new Uint8Array(await (await fetch(av.video.url)).arrayBuffer());
const out = resolve(OUT_DIR, 'avatar-test.mp4');
await Bun.write(out, bytes);
console.log(
  `OK: ${out} — ${bytes.length} bytes, duration=${av.duration ?? '?'}s, url=${av.video.url}`,
);
