# Hook Conveyor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Batch-produce H01V01-shaped hook videos (contact-sheet pair → human gate → Kling v3 Pro i2v → Matilda re-voice) from a batch file of variants differing only in `persona`, `background`, and `line`.

**Architecture:** A new module `apps/api/src/scripts/hook-conveyor/` holds a batch parser, prompt assembly (fixed blocks + variant slots), a per-variant state machine (`output/hooks/<id>/state.json`), four stage modules, and a thin CLI orchestrator. The three existing one-off scripts are slimmed to CLIs that delegate to the new stage functions with their historical constants — their commands keep working unchanged.

**Tech Stack:** Bun, TypeScript, OpenRouter images (Gemini 3 Pro), fal queue (Kling v3 Pro i2v + lipsync), ElevenLabs v3 TTS, ffmpeg-static/ffprobe-static, Jimp, bun test.

**Spec:** `docs/superpowers/specs/2026-08-28-hook-conveyor-design.md`

## Global Constraints

- **No new npm dependencies.** The spec's example batch file was YAML; the project has no YAML parser and Bun parses JSON natively, so the batch file is **`hooks-batch.json`** (deviation from spec, flagged to user).
- Existing CLI behavior of `generate-contact-sheet-pair-gemini3.ts`, `probe-kling-v3-hook.ts`, `revoice-h01v01-hook.ts` must keep working byte-for-byte (same env vars, same output dirs for the historical runs).
- Fail-loud everywhere: no silent fallbacks; a stage either completes or throws and marks the variant `failed`.
- Raw artifacts are written BEFORE any post-processing; paid `requestId`s are persisted BEFORE polling (never pay twice for the same step).
- The visual gate is human-only: `gate.accepted` is set exclusively via `--accept` / `--reject`.
- Quoted costs: frames $0.14, video $0.84 (5s × $0.168 audio-on), lipsync $0.014, TTS cents. Reference: ~$1.00 per variant.
- Spend rule (user decision 2026-08-27): do not economize on the video model (Kling v3 Pro); economize only on technical passes.
- Tests run with `bun test <path>` from the repo root. All commands run from the repo root.
- Artifacts (code comments, manifests, docs) in English, matching existing scripts.

---

### Task 1: Shared helpers (`hook-conveyor/util.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/util.ts`
- Test: `apps/api/src/scripts/hook-conveyor/util.test.ts`

**Interfaces:**
- Consumes: nothing (leaf module).
- Produces: `sha256(bytes: Uint8Array): string`, `loadEnvFile(path: string, override?: boolean): Promise<void>`, `loadEnvChain(root: string): Promise<void>`, `required(name: string): string`, `safeDiagnostic(value: unknown): string`, `falAppBase(model: string): string`, `falRequest<T>(apiKey: string, method: string, url: string, body?: unknown): Promise<T>`, `falWaitCompletion(apiKey: string, model: string, requestId: string, timeoutMs?: number): Promise<void>`, `FAL_QUEUE_BASE: string`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/scripts/hook-conveyor/util.test.ts
import { describe, expect, test } from 'bun:test';
import { falAppBase, safeDiagnostic, sha256 } from './util.ts';

describe('falAppBase', () => {
  test('returns the first two path segments (status/result base)', () => {
    expect(falAppBase('fal-ai/kling-video/v3/pro/image-to-video')).toBe('fal-ai/kling-video');
    expect(falAppBase('fal-ai/kling-video/lipsync/audio-to-video')).toBe('fal-ai/kling-video');
  });
});

describe('safeDiagnostic', () => {
  test('redacts fal keys and truncates', () => {
    expect(safeDiagnostic(new Error('fal HTTP 405: Key abc123_-:xyz denied'))).toBe(
      'fal HTTP 405: [REDACTED] denied',
    );
    expect(safeDiagnostic('x'.repeat(2_000)).length).toBe(1_000);
  });
});

describe('sha256', () => {
  test('hashes bytes hex', () => {
    expect(sha256(new TextEncoder().encode('coji'))).toMatch(/^[0-9a-f]{64}$/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/hook-conveyor/util.test.ts`
Expected: FAIL — `Cannot find module "./util.ts"`

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/scripts/hook-conveyor/util.ts
/** Shared helpers for the hook conveyor. Behavior copied verbatim from the
 *  2026-08-27 one-off scripts (see their headers for provenance). */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const FAL_QUEUE_BASE = 'https://queue.fal.run';

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function loadEnvFile(path: string, override = false): Promise<void> {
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

/** The standard three-file chain used by every script in this repo. */
export async function loadEnvChain(root: string): Promise<void> {
  await loadEnvFile(join(root, '.env.local'));
  await loadEnvFile(join(root, 'apps/api/.env'));
  await loadEnvFile(join(root, 'apps/api/.env.local'), true);
}

export function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function safeDiagnostic(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value);
  return raw
    .replace(/Key [A-Za-z0-9:_-]+/g, '[REDACTED]')
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .slice(0, 1_000);
}

/** fal status/result live under the app base (first two model path segments). */
export function falAppBase(model: string): string {
  return model.split('/').slice(0, 2).join('/');
}

export async function falRequest<T>(
  apiKey: string,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Key ${apiKey}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`fal HTTP ${response.status}: ${safeDiagnostic(text)}`);
  return JSON.parse(text) as T;
}

/** Poll a submitted fal queue request until COMPLETED. Throws on timeout —
 *  the caller's persisted requestId makes the retry free. */
export async function falWaitCompletion(
  apiKey: string,
  model: string,
  requestId: string,
  timeoutMs = 15 * 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await falRequest<{ status?: unknown }>(
      apiKey,
      'GET',
      `${FAL_QUEUE_BASE}/${falAppBase(model)}/requests/${requestId}/status`,
    );
    if (status.status === 'COMPLETED') return;
    if (status.status === 'FAILED') {
      throw new Error(`fal request ${requestId} failed: ${safeDiagnostic(JSON.stringify(status))}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`fal timeout for ${requestId}; rerun the same variant to resume for free`);
    }
    await Bun.sleep(5_000);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/hook-conveyor/util.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/util.ts apps/api/src/scripts/hook-conveyor/util.test.ts
git commit -m "feat(hook-conveyor): shared fal/env/diagnostic helpers"
```

---

### Task 2: Batch parser (`batch.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/batch.ts`
- Test: `apps/api/src/scripts/hook-conveyor/batch.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `HookVariant { id: string; persona: string; background: string; line: string }`, `parseBatch(raw: unknown): HookVariant[]`, `loadBatchFile(path: string): Promise<HookVariant[]>`, `MAX_LINE_CHARS = 120`. All errors are prefixed `BATCH_INVALID:`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/scripts/hook-conveyor/batch.test.ts
import { describe, expect, test } from 'bun:test';
import { MAX_LINE_CHARS, parseBatch } from './batch.ts';

const valid = {
  id: 'H02V01',
  persona: 'long dark curly hair, green eyes',
  background: 'cozy kitchen, morning light',
  line: 'giiirl… what is that?',
};

describe('parseBatch', () => {
  test('accepts a valid batch and trims fields', () => {
    const [v] = parseBatch([{ ...valid, line: '  hi there  ' }]);
    expect(v).toEqual({ ...valid, line: 'hi there' });
  });
  test('rejects a non-array and an empty array', () => {
    expect(() => parseBatch({})).toThrow('BATCH_INVALID');
    expect(() => parseBatch([])).toThrow('BATCH_INVALID');
  });
  test('rejects missing/empty fields', () => {
    expect(() => parseBatch([{ ...valid, line: '' }])).toThrow('BATCH_INVALID');
    expect(() => parseBatch([{ id: 'X' }])).toThrow('BATCH_INVALID');
  });
  test('rejects unsafe and duplicate ids', () => {
    expect(() => parseBatch([{ ...valid, id: '../evil' }])).toThrow('BATCH_INVALID');
    expect(() => parseBatch([valid, valid])).toThrow('BATCH_INVALID');
  });
  test('rejects a line that cannot fit the 5s video tail', () => {
    expect(() => parseBatch([{ ...valid, line: 'x'.repeat(MAX_LINE_CHARS + 1) }])).toThrow(
      'BATCH_INVALID',
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/hook-conveyor/batch.test.ts`
Expected: FAIL — `Cannot find module "./batch.ts"`

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/scripts/hook-conveyor/batch.ts
/** Batch file parsing + validation. Format: hooks-batch.json — a JSON array
 *  of variants (JSON, not YAML: the project has no YAML parser and Bun reads
 *  JSON natively — zero new dependencies). */
import { readFile } from 'node:fs/promises';

export interface HookVariant {
  id: string;
  persona: string;
  background: string;
  line: string;
}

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
    const variant: HookVariant = {
      id: (fields.id as string).trim(),
      persona: (fields.persona as string).trim(),
      background: (fields.background as string).trim(),
      line: (fields.line as string).trim(),
    };
    if (!ID_PATTERN.test(variant.id)) {
      throw new Error(`BATCH_INVALID: ${where}.id "${variant.id}" is unsafe for a directory name`);
    }
    if (seen.has(variant.id)) {
      throw new Error(`BATCH_INVALID: duplicate id "${variant.id}"`);
    }
    seen.add(variant.id);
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/hook-conveyor/batch.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/batch.ts apps/api/src/scripts/hook-conveyor/batch.test.ts
git commit -m "feat(hook-conveyor): batch file parser and validation"
```

---

### Task 3: Prompt assembly (`prompts.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/prompts.ts`
- Test: `apps/api/src/scripts/hook-conveyor/prompts.test.ts`

**Interfaces:**
- Consumes: `HookVariant` from `./batch.ts`.
- Produces: `ORIGINAL_SCENE_PROMPT: string`, `PERSONA_PARAGRAPH: string` (the exact paragraph of `ORIGINAL_SCENE_PROMPT` that gets swapped per variant), `PURITY_BLOCK: string`, `contactSheetPrompt(variant?: HookVariant): string`, `videoPrompt(line: string): string`, `ORIGINAL_LINE = 'giiirl… what is that?'`.

The constants below are copied VERBATIM from `generate-contact-sheet-pair-gemini3.ts` (lines 39–71) and `probe-kling-v3-hook.ts` (lines 28–33). Byte-identical copies are what keeps the fixed choreography intact.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/scripts/hook-conveyor/prompts.test.ts
import { describe, expect, test } from 'bun:test';
import {
  ORIGINAL_SCENE_PROMPT,
  PERSONA_PARAGRAPH,
  PURITY_BLOCK,
  contactSheetPrompt,
  videoPrompt,
} from './prompts.ts';

describe('contactSheetPrompt', () => {
  test('without a variant returns the byte-identical historical prompt', () => {
    const prompt = contactSheetPrompt();
    expect(prompt).toBe(`${ORIGINAL_SCENE_PROMPT}\n\n${PURITY_BLOCK}`);
    expect(prompt).toContain(PERSONA_PARAGRAPH);
  });
  test('with a variant swaps ONLY the persona paragraph', () => {
    const variant = {
      id: 'H02V01',
      persona: 'long dark curly hair, green eyes',
      background: 'cozy kitchen, morning light',
      line: 'irrelevant here',
    };
    const prompt = contactSheetPrompt(variant);
    expect(prompt).toContain('long dark curly hair, green eyes');
    expect(prompt).toContain('cozy kitchen, morning light');
    expect(prompt).not.toContain(PERSONA_PARAGRAPH);
    // Everything else stays fixed: layout, choreography, identity lock, purity.
    expect(prompt).toContain('LEFT / START: strong spontaneous surprise');
    expect(prompt).toContain('identical face, hairstyle and eye color');
    expect(prompt.endsWith(PURITY_BLOCK)).toBe(true);
  });
});

describe('videoPrompt', () => {
  test('is the fixed four-beat recipe with the line verbatim in beat three', () => {
    const prompt = videoPrompt('hey, look at this!');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'She looks ahead in surprise, frozen, holding the reaction, hand on her chest. ' +
        'Then she turns her face to the camera, brings her open palm to her cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/hook-conveyor/prompts.test.ts`
Expected: FAIL — `Cannot find module "./prompts.ts"`

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/scripts/hook-conveyor/prompts.ts
/** Fixed prompt blocks + per-variant slot merge. The constants are verbatim
 *  copies from the 2026-08-27 winning runs — do not reword them (the
 *  choreography and purity blocks are what made the runs pass the gate). */
import type { HookVariant } from './batch.ts';

/** The persona/background paragraph inside ORIGINAL_SCENE_PROMPT that the
 *  conveyor swaps per variant. Must match ORIGINAL_SCENE_PROMPT exactly. */
export const PERSONA_PARAGRAPH =
  'A 30-year-old American woman casually films herself at home. Generate a new believable woman, casual outfit and lived-in contemporary American home on every iteration.';

export const ORIGINAL_SCENE_PROMPT = `Create a single 9:8 contact-sheet image consisting of exactly two tall portrait photographs placed side by side.

The canvas is divided vertically into two equal halves:

- LEFT HALF = one complete 9:16 portrait photo
- RIGHT HALF = one complete 9:16 portrait photo

Each photo occupies 50% of the total canvas width and 100% of the total canvas height.

DO NOT make the individual photos square, 1:1, 4:5, or landscape. Both individual panels must be visibly tall smartphone-video frames with an exact 9:16 portrait composition. Do not crop their top or bottom.

These are START and END frames from the same handheld front-camera smartphone video, filmed a few seconds apart.

${PERSONA_PARAGRAPH}

LEFT / START: strong spontaneous surprise, wide eyes, open mouth, one hand instinctively on her chest, looking slightly away from camera.

RIGHT / END: exact same woman with identical face, hairstyle and eye color (same iris shade in both frames), same clothes and same room a few seconds later, now turning toward the phone with sincere curiosity: brows slightly lifted, eyes engaged, the open palm of one hand pressed flat against her cheek and jawline with fingers held together pointing up along the cheek, mouth fully visible. No peace sign, no V sign, no spread fingers, no waving.

The smartphone naturally moves between frames: slightly different position, tilt, framing and background parallax. The environment and objects remain consistent. It must feel like two frames extracted from one continuous handheld recording.

Authentic casual UGC smartphone quality: front-facing wide-angle camera, ordinary available indoor/daylight lighting, slightly imperfect exposure and white balance, natural skin texture, mild smartphone sharpening/compression. No cinematic lighting, no studio photography, no professional color grading.

LAYOUT IS CRITICAL: final canvas = 9:8. Two equal columns. Each column = exactly 9:16. Both portrait frames extend from the very top to the very bottom of the output image.`;

export const PURITY_BLOCK = `CRITICAL OUTPUT PURITY (for frame extraction):
- The two photographs fill the entire canvas edge-to-edge: no outer margins, borders, frames, matte, background canvas, or colored edges anywhere.
- Absolutely no text, letters, words, captions, labels, watermarks, or UI elements anywhere in the image.
- The two panels touch each other directly at the vertical center; at most a thin 2px neutral divider line, no gap.
- Each panel is a complete uncropped 9:16 frame: photo content reaches the exact top and bottom edges of the canvas.
- Identity lock: the woman's eye color, iris shade, face shape and hairstyle must be pixel-consistent between the two panels.`;

/** The spoken line of the historical H01V01 run; default for the old CLIs. */
export const ORIGINAL_LINE = 'giiirl… what is that?';

export function contactSheetPrompt(variant?: HookVariant): string {
  const scene = variant
    ? ORIGINAL_SCENE_PROMPT.replace(
        PERSONA_PARAGRAPH,
        `A 30-year-old American woman with ${variant.persona} casually films herself in ${variant.background}. Casual outfit, lived-in contemporary setting.`,
      )
    : ORIGINAL_SCENE_PROMPT;
  if (variant && scene === ORIGINAL_SCENE_PROMPT) {
    throw new Error('PROMPT_ASSEMBLY_FAILED: persona paragraph not found in scene prompt');
  }
  return `${scene}\n\n${PURITY_BLOCK}`;
}

export function videoPrompt(line: string): string {
  return [
    'Handheld front-camera selfie at home.',
    'She looks ahead in surprise, frozen, holding the reaction, hand on her chest.',
    `Then she turns her face to the camera, brings her open palm to her cheek, and says: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/hook-conveyor/prompts.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/prompts.ts apps/api/src/scripts/hook-conveyor/prompts.test.ts
git commit -m "feat(hook-conveyor): fixed-block prompt assembly with variant slots"
```

---

### Task 4: Variant state machine (`state.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/state.ts`
- Test: `apps/api/src/scripts/hook-conveyor/state.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type StageName = 'frames' | 'gate' | 'video' | 'revoice' | 'done'`
  - `interface VariantState { schemaVersion: 1; id: string; stage: StageName; failed: { at: string; stage: StageName; message: string } | null; spendUsd: number; gate: { accepted: boolean | null; note: string | null; at: string | null }; requestIds: Record<string, string>; artifacts: Record<string, string>; updatedAt: string }`
  - `initialState(id: string): VariantState`
  - `loadState(variantDir: string): Promise<VariantState | null>`
  - `saveState(variantDir: string, state: VariantState): Promise<void>` (writes `state.json`, bumps `updatedAt`)
  - `type Action = { type: 'run'; stage: 'frames' | 'video' | 'revoice' } | { type: 'await-gate' } | { type: 'done' }`
  - `nextAction(state: VariantState): Action`

Semantics: `state.stage` is the NEXT stage to run. `frames` completes → `stage='gate'`. At `gate`, an explicit `accepted: true` advances (`nextAction` returns `run video`); `accepted: false` (rejected) is terminal (`done`); `null` waits. A `failed` record means: retry that same stage (`failed.stage` is never `gate` — the gate is not a runnable stage).

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/scripts/hook-conveyor/state.test.ts
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialState, loadState, nextAction, saveState } from './state.ts';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = '';
});

describe('nextAction', () => {
  test('fresh state runs frames', () => {
    expect(nextAction(initialState('H02V01'))).toEqual({ type: 'run', stage: 'frames' });
  });
  test('after frames the gate waits for a human verdict', () => {
    const s = { ...initialState('H02V01'), stage: 'gate' as const };
    expect(nextAction(s)).toEqual({ type: 'await-gate' });
  });
  test('accepted gate runs video; rejected gate is terminal', () => {
    const accepted = { ...initialState('H02V01'), stage: 'gate' as const };
    accepted.gate = { accepted: true, note: null, at: 'x' };
    expect(nextAction(accepted)).toEqual({ type: 'run', stage: 'video' });
    const rejected = { ...initialState('H02V01'), stage: 'gate' as const };
    rejected.gate = { accepted: false, note: 'eyes differ', at: 'x' };
    expect(nextAction(rejected)).toEqual({ type: 'done' });
  });
  test('a failed stage is retried, not skipped', () => {
    const s = { ...initialState('H02V01'), stage: 'video' as const };
    s.failed = { at: 'x', stage: 'video', message: 'fal timeout' };
    expect(nextAction(s)).toEqual({ type: 'run', stage: 'video' });
  });
  test('done stays done', () => {
    expect(nextAction({ ...initialState('H02V01'), stage: 'done' as const })).toEqual({
      type: 'done',
    });
  });
});

describe('save/load roundtrip', () => {
  test('persists and reloads the full state', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hook-state-'));
    expect(await loadState(dir)).toBeNull();
    const s = initialState('H02V01');
    s.spendUsd = 0.14;
    await saveState(dir, s);
    const loaded = await loadState(dir);
    expect(loaded?.id).toBe('H02V01');
    expect(loaded?.spendUsd).toBe(0.14);
    expect(loaded?.updatedAt >= s.updatedAt).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/hook-conveyor/state.test.ts`
Expected: FAIL — `Cannot find module "./state.ts"`

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/scripts/hook-conveyor/state.ts
/** Per-variant state: output/hooks/<id>/state.json. The orchestrator is
 *  idempotent because this file is the single source of truth: current stage,
 *  paid requestIds, spend, and the human gate verdict. */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type StageName = 'frames' | 'gate' | 'video' | 'revoice' | 'done';

export interface VariantState {
  schemaVersion: 1;
  id: string;
  /** Next stage to run. */
  stage: StageName;
  failed: { at: string; stage: StageName; message: string } | null;
  spendUsd: number;
  gate: { accepted: boolean | null; note: string | null; at: string | null };
  /** stage name -> fal requestId, persisted BEFORE polling. */
  requestIds: Record<string, string>;
  /** stage name -> primary artifact path. */
  artifacts: Record<string, string>;
  updatedAt: string;
}

export type Action =
  | { type: 'run'; stage: 'frames' | 'video' | 'revoice' }
  | { type: 'await-gate' }
  | { type: 'done' };

export function initialState(id: string): VariantState {
  return {
    schemaVersion: 1,
    id,
    stage: 'frames',
    failed: null,
    spendUsd: 0,
    gate: { accepted: null, note: null, at: null },
    requestIds: {},
    artifacts: {},
    updatedAt: new Date().toISOString(),
  };
}

export function nextAction(state: VariantState): Action {
  if (state.failed) {
    if (state.failed.stage === 'gate' || state.failed.stage === 'done') {
      throw new Error(`STATE_INVALID: cannot retry stage "${state.failed.stage}"`);
    }
    return { type: 'run', stage: state.failed.stage };
  }
  switch (state.stage) {
    case 'frames':
      return { type: 'run', stage: 'frames' };
    case 'gate':
      if (state.gate.accepted === true) return { type: 'run', stage: 'video' };
      if (state.gate.accepted === false) return { type: 'done' }; // rejected: terminal
      return { type: 'await-gate' };
    case 'video':
      return { type: 'run', stage: 'video' };
    case 'revoice':
      return { type: 'run', stage: 'revoice' };
    case 'done':
      return { type: 'done' };
  }
}

export async function loadState(variantDir: string): Promise<VariantState | null> {
  const path = join(variantDir, 'state.json');
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(await Bun.file(path).text()) as VariantState;
  if (parsed.schemaVersion !== 1) {
    throw new Error(`STATE_INVALID: unsupported schemaVersion in ${path}`);
  }
  return parsed;
}

export async function saveState(variantDir: string, state: VariantState): Promise<void> {
  await mkdir(variantDir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  await writeFile(join(variantDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/hook-conveyor/state.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/state.ts apps/api/src/scripts/hook-conveyor/state.test.ts
git commit -m "feat(hook-conveyor): per-variant state machine with human gate"
```

---

### Task 5: Frames stage + contact-sheet CLI delegation

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/stages/frames.ts`
- Modify: `apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts` (slim to a CLI delegating to the stage)

**Interfaces:**
- Consumes: `HookVariant` from `../batch.ts`, `contactSheetPrompt` from `../prompts.ts`, helpers from `../util.ts`, `detectPanelBoxes`/`extractPanels` from `../../contact-sheet-crop.ts`.
- Produces: `interface FramesResult { startPath: string; endPath: string; reviewPath: string; manifestPath: string; rawPath: string; exactCostUsd: number | null }`, `generateFrames(opts: { outDir: string; variant?: HookVariant; dryRun?: boolean; fromRaw?: string }): Promise<FramesResult | null>` (returns `null` on dry-run). Task 9 calls this with `variant` always set; the old CLI calls it without.

- [ ] **Step 1: Write the stage implementation**

The body is the logic of today's `generate-contact-sheet-pair-gemini3.ts` re-homed as one exported function: same endpoint/model/provider constants, same raw-before-crop order, same fail-loud crop, same manifest shape. Differences: the prompt comes from `contactSheetPrompt(opts.variant)`; output goes to `opts.outDir` (created by the caller); helpers come from `../util.ts`; `fromRaw` reprocessing is an option instead of an env var.

```ts
// apps/api/src/scripts/hook-conveyor/stages/frames.ts
/** Stage 1: one paid Gemini 3 contact-sheet call -> deterministic crop ->
 *  START/END PNGs + review collage + manifest. Raw is written before any
 *  post-processing; fromRaw re-crops an existing raw for free. */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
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
```

- [ ] **Step 2: Slim the old CLI to delegate**

Rewrite `apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts` so its `main()` reproduces today's behavior exactly — same run-id scheme, same env vars, same output layout — by calling the stage:

```ts
/**
 * CLI for the historical one-off contact-sheet pair runs. Unchanged behavior:
 *   CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *   bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *   CONTACT_SHEET_FROM_RAW=output/<run>/contact_sheet_raw.jpg bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 * Logic lives in hook-conveyor/stages/frames.ts; this file is the thin CLI.
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generateFrames } from './hook-conveyor/stages/frames.ts';
import { loadEnvChain, safeDiagnostic } from './hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../..');

function timestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, '')
    .replace('T', '-');
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const dryRun =
    process.env.CONTACT_SHEET_DRY_RUN?.trim() === 'true' || Bun.argv.includes('--dry-run');
  const fromRaw = process.env.CONTACT_SHEET_FROM_RAW?.trim();
  const outDir = fromRaw
    ? resolve(dirname_of(fromRaw)) // see below: fromRaw writes next to the raw
    : resolve(ROOT, 'output', `contact-sheet-pair-gemini3-${dryRun ? 'preflight' : 'run'}-${timestamp()}`);
  await mkdir(outDir, { recursive: !fromRaw ? false : true });
  const result = await generateFrames({ outDir, dryRun, fromRaw });
  console.log(JSON.stringify({ dryRun, fromRaw: fromRaw ?? null, result }, null, 2));
}

function dirname_of(path: string): string {
  return path.replace(/[\\/][^\\/]+$/, '');
}

main().catch((error) => {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
});
```

(Note: the historical runs also wrote `manifest.json`; the stage writes `frames-manifest.json`. The old CLI is a developer tool, and downstream consumers of the historical manifests read the already-written files in `output/contact-sheet-pair-gemini3-run-*/`, which are untouched. New runs via this CLI get the new manifest name — acceptable and recorded here as a deliberate, reviewed change.)

- [ ] **Step 3: Run the existing crop tests and the conveyor tests**

Run: `bun test apps/api/src/scripts/contact-sheet-crop.test.ts apps/api/src/scripts/hook-conveyor/`
Expected: PASS (8 crop tests + all hook-conveyor tests)

- [ ] **Step 4: Preflight the old CLI (zero cost)**

Run: `CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts`
Expected: exit 0, prints JSON with `dryRun: true`, writes a new `output/contact-sheet-pair-gemini3-preflight-*/frames-manifest.json`

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/stages/frames.ts apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
git commit -m "feat(hook-conveyor): frames stage; contact-sheet CLI delegates"
```

---

### Task 6: Video stage + probe CLI delegation

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/stages/video.ts`
- Modify: `apps/api/src/scripts/probe-kling-v3-hook.ts` (slim to CLI)

**Interfaces:**
- Consumes: `videoPrompt`/`ORIGINAL_LINE` from `../prompts.ts`, helpers from `../util.ts`, `S3StorageProvider` from `../../providers/s3.ts`.
- Produces: `interface VideoResult { videoPath: string; videoSha256: string; quotedCostUsd: number }`, `generateVideo(opts: { startFramePath: string; startFrameSha256?: string; line: string; outDir: string; storagePrefix: string; resumeRequestId?: string; onRequestId?: (id: string) => Promise<void> }): Promise<VideoResult>`.

- [ ] **Step 1: Write the stage implementation**

Logic of today's `probe-kling-v3-hook.ts` re-homed: same model, duration, audio flag, price constant, same S3 upload + signed URL, same submit/poll/download, requestId reported via `onRequestId` BEFORE polling.

```ts
// apps/api/src/scripts/hook-conveyor/stages/video.ts
/** Stage 3: Kling v3 Pro i2v with native audio (the model speaks the line
 *  with its own timing). One paid fal call: 5s x $0.168 = $0.84. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Jimp } from 'jimp';
import { S3StorageProvider } from '../../providers/s3.ts';
import { videoPrompt } from '../prompts.ts';
import {
  FAL_QUEUE_BASE,
  falAppBase,
  falRequest,
  falWaitCompletion,
  required,
  sha256,
} from '../util.ts';

const MODEL = 'fal-ai/kling-video/v3/pro/image-to-video';
const PRICE_USD_PER_SECOND_AUDIO_ON = 0.168;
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
  outDir: string;
  storagePrefix: string;
  resumeRequestId?: string;
  onRequestId?: (id: string) => Promise<void>;
}): Promise<VideoResult> {
  const frameBytes = new Uint8Array(await readFile(opts.startFramePath));
  const frameHash = sha256(frameBytes);
  if (opts.startFrameSha256 && opts.startFrameSha256 !== frameHash) {
    throw new Error('START frame does not match the gate-accepted manifest hash');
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

  let requestId = opts.resumeRequestId;
  if (!requestId) {
    const imageUrl = await storage.getSignedUrl(frameKey, 1800);
    const submitted = await falRequest<{ request_id?: unknown }>(
      apiKey,
      'POST',
      `${FAL_QUEUE_BASE}/${MODEL}`,
      {
        start_image_url: imageUrl,
        prompt: videoPrompt(opts.line),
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
```

- [ ] **Step 2: Slim the old probe CLI to delegate**

Rewrite `apps/api/src/scripts/probe-kling-v3-hook.ts`: keep the header comment, env loading, gate check against the historical pair manifest (`output/contact-sheet-pair-gemini3-run-20260827-110429/manifest.json` — note: the OLD manifest filename, which exists on disk and is never rewritten), resume manifest (`H01V01_v3_manifest.json` with `generation.requestId`), and env overrides (`H01_V3_RUN_ID`, `H01_V3_OUTPUT_DIR`). Its `main()` resolves those, then calls `generateVideo` with `line: ORIGINAL_LINE`, `storagePrefix: 'h01/<runId>'`, `resumeRequestId` from the old manifest, and `onRequestId` writing the old manifest shape. The generated video file keeps the historical name — pass `outDir` and rename after the call:

```ts
// inside old main(), after generateVideo resolves:
import { rename } from 'node:fs/promises';
await rename(result.videoPath, join(outDir, 'H01V01_hook_v3pro_source.mp4'));
```

The old manifest is updated to `status: 'completed'` with `generation.videoPath/videoSha256` from the result, exactly as today.

- [ ] **Step 3: Verify the module compiles and tests still pass**

Run: `bun test apps/api/src/scripts/hook-conveyor/ && bun build --target bun --no-bundle apps/api/src/scripts/probe-kling-v3-hook.ts --outfile /dev/null`
Expected: tests PASS; build exits 0 (no type/import errors surfaced by the bundler parse)

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/stages/video.ts apps/api/src/scripts/probe-kling-v3-hook.ts
git commit -m "feat(hook-conveyor): kling v3 video stage; probe CLI delegates"
```

---

### Task 7: Re-voice audio builder (`stages/revoice-audio.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/stages/revoice-audio.ts`
- Test: `apps/api/src/scripts/hook-conveyor/stages/revoice-audio.test.ts`

**Interfaces:**
- Consumes: `ElevenLabsSpeechProvider` from `../../providers/elevenlabs.ts` (`synthesize({ voiceId, modelId, text, outputFormat, settings })` → `{ bytes, alignment }`), `resolveFfmpegPath`/`resolveFfprobePath` from `../../providers/ffmpeg-bin.ts`, helpers from `../util.ts`.
- Produces: `MATILDA_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX'`, `VOICE_SETTINGS`, `parseSpeechOnset(stderr: string): number`, `assertLineFits(rawSeconds: number, onsetSeconds: number, videoSeconds: number): void`, `interface RevoiceAudio { audioPath: string; audioSha256: string; speechOnsetSeconds: number; rawDurationSeconds: number }`, `buildRevoiceAudio(opts: { line: string; videoPath: string; outDir: string }): Promise<RevoiceAudio>`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/scripts/hook-conveyor/stages/revoice-audio.test.ts
import { describe, expect, test } from 'bun:test';
import { assertLineFits, parseSpeechOnset } from './revoice-audio.ts';

const SILENCEDETECT_STDERR = `[silencedetect @ 00000204] silence_start: 0
[silencedetect @ 00000204] silence_end: 3.00855 | silence_duration: 3.00855
[silencedetect @ 00000204] silence_start: 4.9`;

describe('parseSpeechOnset', () => {
  test('returns the first silence_end (end of leading silence = speech onset)', () => {
    expect(parseSpeechOnset(SILENCEDETECT_STDERR)).toBe(3.00855);
  });
  test('fails loud when the video has no leading silence', () => {
    expect(() => parseSpeechOnset('no silence here')).toThrow('SPEECH_ONSET_FAILED');
  });
});

describe('assertLineFits', () => {
  test('passes when the take fits the tail after the onset', () => {
    expect(() => assertLineFits(1.8, 3.0, 5.04)).not.toThrow();
  });
  test('fails loud when the take overruns the video', () => {
    expect(() => assertLineFits(2.5, 3.0, 5.04)).toThrow('VOICE_TIMING_FAILED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/hook-conveyor/stages/revoice-audio.test.ts`
Expected: FAIL — `Cannot find module "./revoice-audio.ts"`

- [ ] **Step 3: Write the implementation**

```ts
// apps/api/src/scripts/hook-conveyor/stages/revoice-audio.ts
/** Stage 4a: build the Matilda re-voice track for a variant's line.
 *  Measure the video's speech onset (silencedetect), TTS the line with the
 *  locked Matilda voice, then adelay to the onset + trim to the video length.
 *  Silence insert only — never time-stretch (2026-08-27 lessons). */
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ElevenLabsSpeechProvider } from '../../providers/elevenlabs.ts';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { required, sha256 } from '../util.ts';

export const MATILDA_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX';
export const VOICE_SETTINGS = {
  stability: 0.5,
  similarityBoost: 0.75,
  style: 0,
  useSpeakerBoost: true,
  speed: 1,
} as const;

export interface RevoiceAudio {
  audioPath: string;
  audioSha256: string;
  speechOnsetSeconds: number;
  rawDurationSeconds: number;
}

function probeDuration(path: string): number {
  const out = spawnSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  );
  const seconds = Number(out.stdout.trim());
  if (out.status !== 0 || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`ffprobe returned invalid duration for ${path}: ${out.stdout} ${out.stderr}`);
  }
  return seconds;
}

/** The first silence_end marks the end of the leading silence = speech onset. */
export function parseSpeechOnset(stderr: string): number {
  const match = /silence_end:\s*([\d.]+)/.exec(stderr);
  if (!match) {
    throw new Error('SPEECH_ONSET_FAILED: no silence_end in silencedetect output');
  }
  return Number(match[1]);
}

export function assertLineFits(
  rawSeconds: number,
  onsetSeconds: number,
  videoSeconds: number,
): void {
  const tail = videoSeconds - onsetSeconds;
  if (rawSeconds > tail) {
    throw new Error(
      `VOICE_TIMING_FAILED: take is ${rawSeconds.toFixed(2)}s but only ${tail.toFixed(2)}s remains after the ${onsetSeconds.toFixed(2)}s onset; shorten the line`,
    );
  }
}

function detectSpeechOnset(videoPath: string): number {
  const out = spawnSync(
    resolveFfmpegPath(),
    ['-i', videoPath, '-af', 'silencedetect=noise=-35dB:d=0.25', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  return parseSpeechOnset(out.stderr);
}

export async function buildRevoiceAudio(opts: {
  line: string;
  videoPath: string;
  outDir: string;
}): Promise<RevoiceAudio> {
  const videoSeconds = probeDuration(opts.videoPath);
  const onset = detectSpeechOnset(opts.videoPath);

  const speech = new ElevenLabsSpeechProvider({ apiKey: required('ELEVENLABS_API_KEY') });
  const result = await speech.synthesize({
    voiceId: MATILDA_VOICE_ID,
    modelId: 'eleven_v3',
    text: opts.line,
    outputFormat: 'mp3_44100_128',
    settings: VOICE_SETTINGS,
  });
  const outDir = resolve(opts.outDir);
  const rawPath = join(outDir, 'revoice_raw.mp3');
  await writeFile(rawPath, result.bytes);
  const rawSeconds = probeDuration(rawPath);
  assertLineFits(rawSeconds, onset, videoSeconds);

  const ms = Math.round(onset * 1000);
  const audioPath = join(outDir, 'revoice.wav');
  const laid = spawnSync(resolveFfmpegPath(), [
    '-y', '-loglevel', 'error',
    '-i', rawPath,
    '-af', `adelay=${ms}|${ms},apad,atrim=0:${videoSeconds}`,
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    audioPath,
  ]);
  if (laid.status !== 0) throw new Error(`ffmpeg layout failed: ${laid.stderr}`);
  const finalSeconds = probeDuration(audioPath);
  if (Math.abs(finalSeconds - videoSeconds) > 0.05) {
    throw new Error(`revoice.wav must match the video length ${videoSeconds}s, got ${finalSeconds}`);
  }
  const audioBytes = new Uint8Array(await Bun.file(audioPath).arrayBuffer());
  return {
    audioPath,
    audioSha256: sha256(audioBytes),
    speechOnsetSeconds: onset,
    rawDurationSeconds: rawSeconds,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/hook-conveyor/stages/revoice-audio.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/stages/revoice-audio.ts apps/api/src/scripts/hook-conveyor/stages/revoice-audio.test.ts
git commit -m "feat(hook-conveyor): matilda re-voice audio builder (tts + onset layout)"
```

---

### Task 8: Lipsync stage + revoice CLI delegation

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/stages/lipsync.ts`
- Modify: `apps/api/src/scripts/revoice-h01v01-hook.ts` (slim to CLI)

**Interfaces:**
- Consumes: helpers from `../util.ts`, `S3StorageProvider` from `../../providers/s3.ts`.
- Produces: `interface LipsyncResult { videoPath: string; videoSha256: string; quotedCostUsd: number }`, `lipsyncRevoice(opts: { videoPath: string; audioPath: string; outDir: string; storagePrefix: string; resumeRequestId?: string; onRequestId?: (id: string) => Promise<void> }): Promise<LipsyncResult>`.

- [ ] **Step 1: Write the stage implementation**

Logic of today's `revoice-h01v01-hook.ts` re-homed: same model, price, S3 upload of both inputs, submit `{video_url, audio_url}`, poll, download.

```ts
// apps/api/src/scripts/hook-conveyor/stages/lipsync.ts
/** Stage 4b: fal Kling LipSync (audio-to-video, $0.014 per 5s) — re-voices
 *  the source video to the Matilda track built by revoice-audio.ts. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { S3StorageProvider } from '../../providers/s3.ts';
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
```

- [ ] **Step 2: Slim the old revoice CLI to delegate**

Rewrite `apps/api/src/scripts/revoice-h01v01-hook.ts`: keep the header comment, env loading, input paths (`output/h01/runs/H01V01-hook-kling-v3pro-2026-08-27T1229/...`), resume manifest (`H01V01_revoice_manifest.json` with `revoice.requestId`), env overrides (`H01_REVOICE_RUN_ID`, `H01_REVOICE_OUTPUT_DIR`). `main()` resolves those, calls `lipsyncRevoice` with `storagePrefix: 'h01/<runId>'`, then renames `final_matilda.mp4` to the historical `H01V01_hook_matilda_revoice.mp4` and completes the old manifest exactly as today.

- [ ] **Step 3: Verify compile + tests**

Run: `bun test apps/api/src/scripts/hook-conveyor/ && bun build --target bun --no-bundle apps/api/src/scripts/revoice-h01v01-hook.ts --outfile /dev/null`
Expected: tests PASS; build exits 0

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/stages/lipsync.ts apps/api/src/scripts/revoice-h01v01-hook.ts
git commit -m "feat(hook-conveyor): lipsync stage; revoice CLI delegates"
```

---

### Task 9: Orchestrator CLI (`run-hook-batch.ts`)

**Files:**
- Create: `apps/api/src/scripts/hook-conveyor/run-hook-batch.ts`
- Create: `hooks-batch.example.json` (repo root)
- Modify: `apps/api/package.json` (add script `"hooks:batch": "bun run src/scripts/hook-conveyor/run-hook-batch.ts"`)

**Interfaces:**
- Consumes: `loadBatchFile` from `./batch.ts`, `initialState`/`loadState`/`saveState`/`nextAction` from `./state.ts`, `generateFrames` from `./stages/frames.ts`, `generateVideo` from `./stages/video.ts`, `buildRevoiceAudio` from `./stages/revoice-audio.ts`, `lipsyncRevoice` from `./stages/lipsync.ts`, `loadEnvChain`/`safeDiagnostic`/`sha256` from `./util.ts`.
- Produces: the CLI contract below (Task 10 and the user depend on it).

CLI contract:

```text
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json [--dry-run] [--max-spend 10]
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --accept H02V01 [--note "ok"]
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --reject H02V01 --note "eyes differ"
```

- [ ] **Step 1: Write the orchestrator**

```ts
// apps/api/src/scripts/hook-conveyor/run-hook-batch.ts
/** Hook conveyor orchestrator. Idempotent: output/hooks/<id>/state.json is the
 *  single source of truth; re-runs resume and never repay a completed step.
 *
 *  Run:    bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json [--dry-run] [--max-spend 10]
 *  Gate:   ... --batch hooks-batch.json --accept <id> [--note "..."] | --reject <id> [--note "..."]
 */
import { mkdir, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadBatchFile } from './batch.ts';
import { initialState, loadState, nextAction, saveState, type VariantState } from './state.ts';
import { generateFrames } from './stages/frames.ts';
import { lipsyncRevoice } from './stages/lipsync.ts';
import { buildRevoiceAudio } from './stages/revoice-audio.ts';
import { generateVideo } from './stages/video.ts';
import { loadEnvChain, safeDiagnostic } from './util.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
/** Quoted cost per paid stage, used by --dry-run and --max-spend. */
const QUOTED_COST_USD = { frames: 0.14, video: 0.84, revoice: 0.02 } as const;

interface Args {
  batch: string;
  dryRun: boolean;
  maxSpend: number | null;
  accept: string | null;
  reject: string | null;
  note: string | null;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 ? (argv[i + 1] ?? null) : null;
  };
  const batch = get('--batch');
  if (!batch) throw new Error('USAGE: --batch <hooks-batch.json> [--dry-run] [--max-spend N] [--accept|--reject <id> [--note "..."]]');
  const maxSpendRaw = get('--max-spend');
  const maxSpend = maxSpendRaw === null ? null : Number(maxSpendRaw);
  if (maxSpend !== null && (!Number.isFinite(maxSpend) || maxSpend <= 0)) {
    throw new Error('USAGE: --max-spend must be a positive number');
  }
  return {
    batch,
    dryRun: argv.includes('--dry-run'),
    maxSpend,
    accept: get('--accept'),
    reject: get('--reject'),
    note: get('--note'),
  };
}

async function setGate(args: Args): Promise<void> {
  const id = args.accept ?? args.reject;
  if (!id) throw new Error('USAGE: --accept or --reject needs a variant id');
  const dir = resolve(ROOT, 'output/hooks', id);
  const state = await loadState(dir);
  if (!state) throw new Error(`No state for variant ${id} (has its frames stage run?)`);
  state.gate = { accepted: Boolean(args.accept), note: args.note, at: new Date().toISOString() };
  await saveState(dir, state);
  console.log(JSON.stringify({ id, gate: state.gate }, null, 2));
}

/** Runs one stage of one variant; updates state in place. Caller persists. */
async function runStage(
  state: VariantState,
  stage: 'frames' | 'video' | 'revoice',
  variant: { persona: string; background: string; line: string },
): Promise<void> {
  const dir = resolve(ROOT, 'output/hooks', state.id);
  await mkdir(dir, { recursive: true });
  const persist = () => saveState(dir, state);
  if (stage === 'frames') {
    // Free resume: if a raw already exists from a crashed run, re-crop it.
    const result = await generateFrames({
      outDir: dir,
      variant: { id: state.id, ...variant },
      fromRaw: state.artifacts.framesRaw,
    });
    if (!result) throw new Error('frames stage returned null outside dry-run');
    state.artifacts.framesRaw = result.rawPath;
    state.artifacts.frames = result.reviewPath;
    state.spendUsd += result.exactCostUsd ?? QUOTED_COST_USD.frames;
    state.stage = 'gate';
    return;
  }
  if (stage === 'video') {
    const framesManifest = JSON.parse(
      await Bun.file(resolve(dir, 'frames-manifest.json')).text(),
    ) as { frames: { START: { path: string; sha256: string } } };
    const result = await generateVideo({
      startFramePath: framesManifest.frames.START.path,
      startFrameSha256: framesManifest.frames.START.sha256,
      line: variant.line,
      outDir: dir,
      storagePrefix: `hook-conveyor/${state.id}`,
      resumeRequestId: state.requestIds.video,
      onRequestId: async (id) => {
        state.requestIds.video = id;
        await persist();
      },
    });
    state.artifacts.video = result.videoPath;
    state.spendUsd += result.quotedCostUsd;
    state.stage = 'revoice';
    return;
  }
  // revoice = build Matilda audio, then the lipsync pass.
  const audio = await buildRevoiceAudio({ line: variant.line, videoPath: state.artifacts.video!, outDir: dir });
  const result = await lipsyncRevoice({
    videoPath: state.artifacts.video!,
    audioPath: audio.audioPath,
    outDir: dir,
    storagePrefix: `hook-conveyor/${state.id}`,
    resumeRequestId: state.requestIds.revoice,
    onRequestId: async (id) => {
      state.requestIds.revoice = id;
      await persist();
    },
  });
  await rename(result.videoPath, resolve(dir, 'final.mp4'));
  state.artifacts.final = resolve(dir, 'final.mp4');
  state.spendUsd += result.quotedCostUsd;
  state.stage = 'done';
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const args = parseArgs(Bun.argv.slice(2));
  const variants = await loadBatchFile(args.batch);

  if (args.accept || args.reject) {
    await setGate(args);
    return;
  }

  if (args.dryRun) {
    const perVariant = QUOTED_COST_USD.frames + QUOTED_COST_USD.video + QUOTED_COST_USD.revoice;
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          variants: variants.map((v) => v.id),
          quotedPerVariantUsd: perVariant,
          quotedTotalUsd: Number((perVariant * variants.length).toFixed(2)),
          maxSpendUsd: args.maxSpend,
          paidCalls: 0,
        },
        null,
        2,
      ),
    );
    return;
  }

  // Batch-wide spend guard: existing states count toward the budget.
  const states = new Map<string, VariantState>();
  let batchSpend = 0;
  for (const v of variants) {
    const dir = resolve(ROOT, 'output/hooks', v.id);
    const state = (await loadState(dir)) ?? initialState(v.id);
    states.set(v.id, state);
    batchSpend += state.spendUsd;
  }

  const pendingGates: string[] = [];
  for (const v of variants) {
    const state = states.get(v.id)!;
    const dir = resolve(ROOT, 'output/hooks', v.id);
    for (;;) {
      const action = nextAction(state);
      if (action.type === 'done') break;
      if (action.type === 'await-gate') {
        pendingGates.push(`${v.id}: ${dir}/review_START-left_END-right_1440x1280.png`);
        break;
      }
      const quoted = QUOTED_COST_USD[action.stage];
      if (args.maxSpend !== null && batchSpend + quoted > args.maxSpend) {
        console.log(`[budget] stopping: $${batchSpend.toFixed(2)} spent, next stage ${action.stage} quotes $${quoted} over --max-spend $${args.maxSpend}`);
        break;
      }
      state.failed = null;
      await saveState(dir, state);
      try {
        await runStage(state, action.stage, v);
      } catch (error) {
        state.failed = {
          at: new Date().toISOString(),
          stage: action.stage,
          message: error instanceof Error ? error.message : String(error),
        };
        await saveState(dir, state);
        console.error(`[failed] ${v.id}@${action.stage}: ${safeDiagnostic(error)}`);
        break; // next variant
      }
      batchSpend = [...states.values()].reduce((sum, s) => sum + s.spendUsd, 0);
      await saveState(dir, state);
    }
  }

  console.log(
    JSON.stringify(
      {
        variants: variants.map((v) => {
          const s = states.get(v.id)!;
          return { id: v.id, stage: s.stage, failed: s.failed?.message ?? null, spendUsd: Number(s.spendUsd.toFixed(3)) };
        }),
        batchSpendUsd: Number(batchSpend.toFixed(3)),
        pendingGates,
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
```

- [ ] **Step 2: Add the example batch and npm script**

`hooks-batch.example.json` (repo root):

```json
[
  {
    "id": "H02V01",
    "persona": "long dark curly hair, green eyes",
    "background": "cozy kitchen, morning light",
    "line": "giiirl… what is that?"
  },
  {
    "id": "H02V02",
    "persona": "short blonde bob, blue eyes, freckles",
    "background": "living room couch, afternoon light, plants",
    "line": "wait… you got paid for THAT?"
  }
]
```

In `apps/api/package.json` scripts add (keep alphabetical neighbors style):

```json
"hooks:batch": "bun run src/scripts/hook-conveyor/run-hook-batch.ts"
```

- [ ] **Step 3: Run all conveyor tests**

Run: `bun test apps/api/src/scripts/hook-conveyor/ apps/api/src/scripts/contact-sheet-crop.test.ts`
Expected: PASS (all)

- [ ] **Step 4: Dry-run end-to-end (zero cost)**

Run: `bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.example.json --dry-run --max-spend 5`
Expected: exit 0, JSON with `variants: ["H02V01","H02V02"]`, `quotedPerVariantUsd: 1`, `quotedTotalUsd: 2`, `paidCalls: 0`, and NO new directories under `output/hooks/`

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts/hook-conveyor/run-hook-batch.ts hooks-batch.example.json apps/api/package.json
git commit -m "feat(hook-conveyor): batch orchestrator with gate, resume, and spend guard"
```

---

### Task 10: Session note + acceptance

**Files:**
- Create: `docs/session-notes/2026-08-28-hook-conveyor.md`

**Interfaces:**
- Consumes: everything above.
- Produces: the reproduce/commands reference the user runs next.

- [ ] **Step 1: Write the session note**

Content: what was built (module map), the variant contract (`persona`/`background`/`line`), the exact commands (dry-run, run, --accept/--reject, --max-spend), the resume guarantees, the per-variant cost (~$1.00), and the deviations from the 2026-08-27 one-off scripts (JSON batch instead of YAML; stage manifests named `frames-manifest.json`; final artifact `output/hooks/<id>/final.mp4`). Link the spec and this plan.

- [ ] **Step 2: Acceptance smoke (one paid variant, only when the user asks)**

Not part of this implementation round — the user triggers the first paid variant explicitly. The plan's paid acceptance check: `--batch` with ONE variant, `--max-spend 1.2`, then `--accept <id>` after eyeballing the collage, expecting `output/hooks/<id>/final.mp4` and `batchSpendUsd ≈ 1.0`.

- [ ] **Step 3: Commit**

```bash
git add docs/session-notes/2026-08-28-hook-conveyor.md
git commit -m "docs: hook conveyor session note"
```

---

## Self-Review Notes

- **Spec coverage:** batch file (T2), prompt merge (T3), state/resume (T4), frames+gate (T5, T9), video (T6), revoice TTS+lipsync (T7, T8), assemble→`final.mp4` folded into the revoice stage (T9 `rename`), cost guard + dry-run (T9), CLI preservation (T5/T6/T8), tests (every task), docs (T10). The spec's separate `assemble` stage was folded into `revoice` — one rename, not a stage.
- **Deviation flagged:** batch format is JSON, not the spec's YAML example (no YAML parser in the project; zero new dependencies). Manifest filenames changed to `frames-manifest.json` for new runs.
- **Type consistency:** `FramesResult`/`VideoResult`/`RevoiceAudio`/`LipsyncResult`, `Action`, `StageName`, and stage option signatures are used identically in T9's orchestrator.
