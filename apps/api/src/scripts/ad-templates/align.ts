/** Forced alignment of the FINAL (revoiced) narration → work/alignment.json.
 *  Ported from forceAlign() in h01-series/produce-h01-voicetest.ts: the response
 *  is normalized to the legacy parallel-arrays shape consumed by
 *  wordsFromAlignment(). Idempotent: an existing artifact is reused ($0). */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { CharAlignment } from '../../../../../packages/render-spike/src/templates/caption-cues.ts';
import { required } from '../hook-conveyor/util.ts';

export function normalizeAlignmentResponse(j: unknown): CharAlignment {
  const obj = j as Record<string, unknown>;
  const src = (obj.alignment ?? obj) as Record<string, unknown>;
  let normalized: CharAlignment;
  if (
    Array.isArray(src.characters) &&
    (src.characters.length === 0 || typeof src.characters[0] === 'string')
  ) {
    normalized = src as unknown as CharAlignment;
  } else if (Array.isArray(src.characters)) {
    const chars = src.characters as Array<{ text: string; start: number; end: number }>;
    normalized = {
      characters: chars.map((c) => c.text),
      character_start_times_seconds: chars.map((c) => c.start),
      character_end_times_seconds: chars.map((c) => c.end),
    };
  } else {
    throw new Error(
      `forced-alignment: unexpected response shape (keys: ${Object.keys(obj).join(', ')})`,
    );
  }
  if (
    normalized.characters.length !== normalized.character_start_times_seconds.length ||
    normalized.characters.length !== normalized.character_end_times_seconds.length
  ) {
    throw new Error(
      `forced-alignment: array length mismatch (${normalized.characters.length}/${normalized.character_start_times_seconds.length}/${normalized.character_end_times_seconds.length})`,
    );
  }
  return normalized;
}

export async function forceAlign(opts: {
  wavPath: string;
  text: string;
  outPath: string;
}): Promise<string> {
  if (existsSync(opts.outPath)) {
    console.log('[align] forced alignment reused');
    return opts.outPath;
  }
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(await readFile(opts.wavPath))], { type: 'audio/wav' }),
    'narration.wav',
  );
  form.append('text', opts.text);
  const r = await fetch('https://api.elevenlabs.io/v1/forced-alignment', {
    method: 'POST',
    headers: { 'xi-api-key': required('ELEVENLABS_API_KEY') },
    body: form,
  });
  if (!r.ok)
    throw new Error(`forced-alignment HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  const normalized = normalizeAlignmentResponse(await r.json());
  await writeFile(opts.outPath, `${JSON.stringify(normalized)}\n`);
  console.log(`[align] forced alignment saved (${normalized.characters.length} chars)`);
  return opts.outPath;
}
