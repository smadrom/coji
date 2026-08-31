/** Batch file parsing + validation. Format: hooks-batch.json — a JSON array
 *  of variants (JSON, not YAML: the project has no YAML parser and Bun reads
 *  JSON natively — zero new dependencies). */
import { readFile } from 'node:fs/promises';

export interface HookVariant {
  id: string;
  persona: string;
  background: string;
  line: string;
  /** ElevenLabs voice_id for the STS re-voice; default Matilda when omitted. */
  voice?: string;
  /** Avatar subject; drives pronouns in the fixed prompt blocks. Default woman. */
  subject?: SubjectId;
  /** START-frame off-camera gaze side (cards V01/V03/V05 = right, V02/V04 =
   *  left). Default 'left' keeps every historical prompt byte-identical. */
  gaze?: GazeSide;
}

export const SUBJECT_IDS = ['woman', 'man'] as const;
export type SubjectId = (typeof SUBJECT_IDS)[number];

export const GAZE_SIDES = ['left', 'right'] as const;
export type GazeSide = (typeof GAZE_SIDES)[number];

/** ~2s of speech; must fit the 5s video after the held-surprise beat. */
export const MAX_LINE_CHARS = 120;

const ID_PATTERN = /^[A-Za-z0-9._-]+$/; // id becomes an output directory name

export function parseBatch(raw: unknown): HookVariant[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('BATCH_INVALID: batch must be a non-empty JSON array of variants');
  }
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const where = `variant[${index}]`;
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`BATCH_INVALID: ${where} must be an object`);
    }
    const fields = entry as Record<string, unknown>;
    for (const name of ['id', 'persona', 'background', 'line'] as const) {
      const value = fields[name];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`BATCH_INVALID: ${where}.${name} must be a non-empty string`);
      }
    }
    if (fields.voice !== undefined && (typeof fields.voice !== 'string' || !fields.voice.trim())) {
      throw new Error(`BATCH_INVALID: ${where}.voice must be a non-empty string when present`);
    }
    if (
      fields.subject !== undefined &&
      !SUBJECT_IDS.includes(fields.subject as (typeof SUBJECT_IDS)[number])
    ) {
      throw new Error(
        `BATCH_INVALID: ${where}.subject must be one of ${SUBJECT_IDS.join(', ')}`,
      );
    }
    if (
      fields.gaze !== undefined &&
      !GAZE_SIDES.includes(fields.gaze as (typeof GAZE_SIDES)[number])
    ) {
      throw new Error(
        `BATCH_INVALID: ${where}.gaze must be one of ${GAZE_SIDES.join(', ')}`,
      );
    }
    const variant: HookVariant = {
      id: (fields.id as string).trim(),
      persona: (fields.persona as string).trim(),
      background: (fields.background as string).trim(),
      line: (fields.line as string).trim(),
      ...(typeof fields.voice === 'string' ? { voice: fields.voice.trim() } : {}),
      ...(fields.subject !== undefined ? { subject: fields.subject as HookVariant['subject'] } : {}),
      ...(fields.gaze !== undefined ? { gaze: fields.gaze as HookVariant['gaze'] } : {}),
    };
    if (!ID_PATTERN.test(variant.id)) {
      throw new Error(`BATCH_INVALID: ${where}.id "${variant.id}" is unsafe for a directory name`);
    }
    // Case-insensitive: ids become directory names, and Windows/macOS
    // filesystems collide H02V01 with h02v01 (shared state.json, double-spend).
    const key = variant.id.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`BATCH_INVALID: duplicate id "${variant.id}"`);
    }
    seen.add(key);
    if (variant.line.length > MAX_LINE_CHARS) {
      throw new Error(
        `BATCH_INVALID: ${where}.line is ${variant.line.length} chars (max ${MAX_LINE_CHARS}; must fit the 5s video)`,
      );
    }
    return variant;
  });
}

export async function loadBatchFile(path: string): Promise<HookVariant[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `BATCH_INVALID: cannot read/parse ${path}: ${error instanceof Error ? error.message : error}`,
    );
  }
  return parseBatch(parsed);
}
