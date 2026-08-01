/**
 * Manual one-off: verify the curated Kling en voices against the live fal TTS.
 *
 * Usage:  FAL_KEY=... bun run apps/api/scripts/verify-kling-voices.ts
 *
 * Per curated voice: submit a TTS job ("Hello, this is a voice preview."),
 * poll until COMPLETED (≤120s), download the mp3 to
 * apps/web/public/voices/kling/<id>.mp3. Then LISTEN to each file, confirm
 * language=en + gender, trim KLING_VOICES in packages/shared/src/style/presets.ts
 * to match reality, record the outcome in docs/api-verification.md, and wire
 * previewUrl in the catalog. PAID: ~6 tiny TTS calls (sub-cent).
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { KLING_VOICES } from '@coji/shared/style';

const apiKey = process.env.FAL_KEY;
if (!apiKey) {
  console.error('FAL_KEY is required');
  process.exit(1);
}

const BASE = 'https://queue.fal.run';
const MODEL = 'fal-ai/kling-video/v1/tts';
/** Live fal scheme: request status/result are scoped to the APP, not the full model id. */
const APP_BASE = 'fal-ai/kling-video';
const OUT_DIR = resolve(import.meta.dir, '../../../apps/web/public/voices/kling');
const PREVIEW_TEXT = 'Hello, this is a voice preview.';

async function fal(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${BASE}/${path}`, {
    ...init,
    headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${await res.text()}`);
  return res;
}

await mkdir(OUT_DIR, { recursive: true });

for (const voice of KLING_VOICES) {
  const submit = (await (
    await fal(MODEL, {
      method: 'POST',
      body: JSON.stringify({ text: PREVIEW_TEXT, voice_id: voice.id, voice_speed: 1 }),
    })
  ).json()) as { request_id: string };

  const deadline = Date.now() + 120_000;
  let audioUrl: string | undefined;
  while (Date.now() < deadline) {
    const status = (await (
      await fal(`${APP_BASE}/requests/${submit.request_id}/status`)
    ).json()) as { status: string };
    if (status.status === 'COMPLETED') {
      const result = (await (await fal(`${APP_BASE}/requests/${submit.request_id}`)).json()) as {
        audio?: { url?: string };
      };
      audioUrl = result.audio?.url;
      break;
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  if (!audioUrl) {
    console.error(`✗ ${voice.id}: no audio (timeout or empty result)`);
    continue;
  }
  const bytes = new Uint8Array(await (await fetch(audioUrl)).arrayBuffer());
  await Bun.write(resolve(OUT_DIR, `${voice.id}.mp3`), bytes);
  console.log(`✓ ${voice.id} (${voice.name}) → ${bytes.length} bytes`);
}
console.log(`Done. Files in ${OUT_DIR} — listen and trim KLING_VOICES to match.`);
