# Kling Animation Provider (fal.ai) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Kling-via-fal.ai animation provider (Kling TTS + Kling AI Avatar v2) behind the existing `AnimationProvider` seam, with a curated en voice catalog, leaving HeyGen untouched as a legacy option.

**Architecture:** `KlingAnimationProvider` composes two fal.ai queue calls inside `submit()` (TTS → mp3 cached in our storage → Avatar image+audio) and maps fal queue statuses in `fetchResult()`. Selected via `ANIMATION_PROVIDER=kling`; runner/FSM/credits unchanged except a structural retryable-error check in the runner.

**Tech Stack:** Bun, TypeScript, Elysia (api), `@coji/shared` (voice vocabulary + provider seams), plain `fetch` against `https://queue.fal.run` (no SDK — repo convention).

**Spec:** `docs/superpowers/specs/2026-08-01-kling-animation-provider-design.md`

## Global Constraints

- Bun runtime, `bun:test` for tests — NOT vitest, NOT jest.
- CI must stay free of paid calls: all tests mock `globalThis.fetch`; Noop stays the default provider (`ANIMATION_PROVIDER` default `'noop'`).
- Provider seam rules (AGENTS.md): new integrations live in `apps/api/src/providers/` behind a `@coji/shared/providers` interface; provider modules NEVER import from the job runner.
- Error contract: transient (429/5xx) → error class with `readonly kind = 'retryable'`; other 4xx → `kind = 'terminal'` (refund). Runner discriminates structurally on `kind`.
- `packages/shared` `./style` export maps to `src/style/presets.ts` — the Kling voice catalog goes IN that file (no package.json export changes).
- fal facts (verified 2026-08-01): auth header `Authorization: Key $FAL_KEY`; submit `POST https://queue.fal.run/{model}` → `{request_id}`; status `GET …/{model}/requests/{id}/status` → `{status: "IN_QUEUE"|"IN_PROGRESS"|"COMPLETED"}`; result `GET …/{model}/requests/{id}`. TTS model `fal-ai/kling-video/v1/tts` `{text, voice_id, voice_speed}` → `{audio:{url}}`. Avatar `fal-ai/kling-video/ai-avatar/v2/standard` `{image_url, audio_url, prompt}` → `{video:{url}, duration}`.
- Plain commit messages, no AI-attribution trailer (AGENTS.md).
- Gates after every task: `bun run typecheck` clean for touched workspaces; before final commit: `bun run typecheck && bun run lint && bun run test` all green.

---

### Task 1: Kling voice catalog in `@coji/shared`

**Files:**
- Modify: `packages/shared/src/style/presets.ts` (append catalog; imports unchanged)
- Test: `packages/shared/src/style/presets.test.ts` (append describe block)
- Modify: `packages/shared/src/providers/voices.ts` (append `KlingStaticVoicesProvider`)
- Test: `packages/shared/src/providers/voices.test.ts` (new)
- Modify: `packages/shared/src/providers/index.ts` (export the new provider)

**Interfaces:**
- Consumes: existing `Gender` type and `resolveGender` from `presets.ts`; `Voice`, `VoicesProvider` from `providers/voices.ts`.
- Produces: `KLING_VOICES: KlingVoice[]`, `KLING_VOICE_IDS: string[]`, `KLING_VOICE_DEFAULTS: Record<Gender, string>`, `defaultVoiceIdForProvider(provider, locale, gender): string` (all from `@coji/shared/style`); `KlingStaticVoicesProvider` (from `@coji/shared/providers`). Task 2 imports `KLING_VOICE_IDS`; Task 4 imports the rest.

- [ ] **Step 1: Write the failing tests**

Append to `packages/shared/src/style/presets.test.ts` (keep existing imports; add `KLING_VOICES, KLING_VOICE_DEFAULTS, KLING_VOICE_IDS, defaultVoiceIdForProvider, VOICE_DEFAULTS` to the import from `./presets.ts` as needed):

```ts
describe('Kling voice catalog', () => {
  it('has unique ids', () => {
    expect(new Set(KLING_VOICE_IDS).size).toBe(KLING_VOICE_IDS.length);
  });

  it('defaults are members of the catalog', () => {
    for (const id of Object.values(KLING_VOICE_DEFAULTS)) {
      expect(KLING_VOICE_IDS).toContain(id);
    }
  });

  it('has at least one voice per gender', () => {
    expect(KLING_VOICES.some((v) => v.gender === 'female')).toBe(true);
    expect(KLING_VOICES.some((v) => v.gender === 'male')).toBe(true);
  });
});

describe('defaultVoiceIdForProvider', () => {
  it('returns the kling en default for kling, any locale', () => {
    expect(defaultVoiceIdForProvider('kling', 'ru-RU', 'male')).toBe(KLING_VOICE_DEFAULTS.male);
    expect(defaultVoiceIdForProvider('kling', 'en-US', 'female')).toBe(KLING_VOICE_DEFAULTS.female);
  });

  it('returns the locale+gender HeyGen default for other providers', () => {
    expect(defaultVoiceIdForProvider('heygen', 'en-US', 'female')).toBe(
      VOICE_DEFAULTS['en-US'].female,
    );
    expect(defaultVoiceIdForProvider('noop', 'ru-RU', 'male')).toBe(VOICE_DEFAULTS['ru-RU'].male);
  });
});
```

Create `packages/shared/src/providers/voices.test.ts`:

```ts
import { describe, expect, it } from 'bun:test';
import { KLING_VOICES } from '../style/presets.ts';
import { KlingStaticVoicesProvider } from './voices.ts';

describe('KlingStaticVoicesProvider', () => {
  it('lists the curated kling voices as en-US Voice entries', async () => {
    const voices = await new KlingStaticVoicesProvider().list();
    expect(voices).toHaveLength(KLING_VOICES.length);
    for (const v of voices) {
      expect(v.locale).toBe('en-US');
      expect(KLING_VOICES.map((k) => k.id)).toContain(v.id);
      expect(v.gender).toBe(KLING_VOICES.find((k) => k.id === v.id)?.gender);
    }
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test packages/shared/src/style/presets.test.ts packages/shared/src/providers/voices.test.ts`
Expected: FAIL — `KLING_VOICES` / `KlingStaticVoicesProvider` are not exported yet.

- [ ] **Step 3: Implement the catalog + provider**

Append to `packages/shared/src/style/presets.ts`:

```ts
// ---------------------------------------------------------------------------
// Kling TTS voices (fal.ai `fal-ai/kling-video/v1/tts`) — curated en subset.
// Kling TTS speaks only zh/en, so ru-RU stays HeyGen-only. Ids/genders to be
// confirmed by a live run of apps/api/scripts/verify-kling-voices.ts (needs
// FAL_KEY); see docs/api-verification.md.
// ---------------------------------------------------------------------------

export interface KlingVoice {
  /** Provider voice id (→ projects.voice_id when ANIMATION_PROVIDER=kling). */
  id: string;
  /** Human label for the UI picker. */
  name: string;
  gender: Gender;
  /** One-line UI description. */
  description: string;
}

export const KLING_VOICES: KlingVoice[] = [
  {
    id: 'commercial_lady_en_f-v1',
    name: 'Commercial Lady',
    gender: 'female',
    description: 'Polished English female, ad-read style',
  },
  {
    id: 'reader_en_m-v1',
    name: 'Reader',
    gender: 'male',
    description: 'Neutral English male narrator',
  },
  {
    id: 'oversea_male1',
    name: 'Oversea Male',
    gender: 'male',
    description: 'General English male',
  },
  {
    id: 'uk_boy1',
    name: 'UK Boy',
    gender: 'male',
    description: 'Young English (UK) male',
  },
  {
    id: 'uk_man2',
    name: 'UK Man',
    gender: 'male',
    description: 'Adult English (UK) male',
  },
  {
    id: 'uk_oldman3',
    name: 'UK Old Man',
    gender: 'male',
    description: 'Senior English (UK) male',
  },
];

/** Ids accepted by the Kling provider (fail-fast validation at submit). */
export const KLING_VOICE_IDS: string[] = KLING_VOICES.map((v) => v.id);

/** Default kling voice per gender (en). */
export const KLING_VOICE_DEFAULTS: Record<Gender, string> = {
  female: 'commercial_lady_en_f-v1',
  male: 'reader_en_m-v1',
};

/**
 * Provider-aware default voice. Kling has only en voices, so under
 * ANIMATION_PROVIDER=kling any locale maps to the kling en default for the
 * gender; every other provider keeps the locale+gender VOICE_DEFAULTS.
 */
export function defaultVoiceIdForProvider(
  animationProvider: string,
  locale: string | null | undefined,
  gender: string | null | undefined,
): string {
  if (animationProvider === 'kling') {
    return KLING_VOICE_DEFAULTS[resolveGender(gender)];
  }
  return defaultVoiceId(locale, gender);
}
```

Append to `packages/shared/src/providers/voices.ts` (and add `KLING_VOICES` to the existing import from `'../style/presets.ts'`):

```ts
/**
 * Deterministic Kling (fal.ai) VoicesProvider — the curated en TTS catalog
 * from @coji/shared/style. Selected when ANIMATION_PROVIDER=kling; never calls
 * a paid API.
 */
export class KlingStaticVoicesProvider implements VoicesProvider {
  async list(): Promise<Voice[]> {
    return KLING_VOICES.map((v) => ({
      id: v.id,
      name: v.name,
      locale: 'en-US',
      gender: v.gender,
    }));
  }
}
```

In `packages/shared/src/providers/index.ts`, add `KlingStaticVoicesProvider` to the `export { ... } from './voices.ts'` block:

```ts
export {
  KlingStaticVoicesProvider,
  StaticVoicesProvider,
  STATIC_VOICES,
  type Voice,
  type VoicesProvider,
} from './voices.ts';
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test packages/shared/src/style/presets.test.ts packages/shared/src/providers/voices.test.ts`
Expected: PASS (all tests).

- [ ] **Step 5: Typecheck + commit**

Run: `bun run typecheck` (expect clean) then:

```bash
git add packages/shared/src/style/presets.ts packages/shared/src/style/presets.test.ts packages/shared/src/providers/voices.ts packages/shared/src/providers/voices.test.ts packages/shared/src/providers/index.ts
git commit -m "feat(shared): curated Kling en voice catalog + static voices provider"
```

---

### Task 2: `KlingAnimationProvider`

**Files:**
- Create: `apps/api/src/providers/kling.ts`
- Test: `apps/api/src/providers/kling.test.ts`

**Interfaces:**
- Consumes: `AnimationProvider`, `AnimationResult`, `AnimationSubmitInput`, `StorageProvider` from `@coji/shared/providers`; `KLING_VOICE_IDS` from `@coji/shared/style` (Task 1).
- Produces: `KlingAnimationProvider(apiKey, storage, opts?)` implementing `AnimationProvider`; `KlingRetryableError`, `KlingTerminalError`; `ttsCacheKey(voiceId, script): string`. Task 3 imports `KlingRetryableError`; Task 4 wires the class into the factory.

- [ ] **Step 1: Write the failing test (happy path + cache)**

Create `apps/api/src/providers/kling.test.ts`:

```ts
/**
 * Unit tests for KlingAnimationProvider (fal.ai queue API).
 * All fetch calls are intercepted via mock — no real API calls are made.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { StorageProvider } from '@coji/shared/providers';
import {
  KlingAnimationProvider,
  KlingRetryableError,
  KlingTerminalError,
  ttsCacheKey,
} from './kling.ts';

const FAKE_KEY = 'fal-test-key';
const FRAME_REF = 'frames/proj-1/frame-0.jpg';
const TTS_AUDIO = { mode: 'tts' as const, script: 'Hello there', voiceId: 'reader_en_m-v1' };
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
const AVATAR_MODEL = 'fal-ai/kling-video/ai-avatar/v2/standard';
const TTS_MODEL = 'fal-ai/kling-video/v1/tts';

/** Minimal StorageProvider stub recording puts; exists() is controllable. */
function makeStorage(opts: { ttsExists?: boolean } = {}) {
  const puts: { key: string; bytes: Uint8Array; contentType: string }[] = [];
  const storage: StorageProvider = {
    getBytes: async () => new Uint8Array([1]),
    put: async (key, bytes, contentType) => {
      puts.push({ key, bytes, contentType });
      return { key, contentType, size: bytes.length };
    },
    getSignedUrl: async (key) => `https://storage.test/signed/${key}`,
    exists: async () => opts.ttsExists ?? false,
    getRange: async () => {
      throw new Error('unused by kling provider');
    },
  };
  return { storage, puts };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type FetchCall = { url: string; method: string; body?: unknown; auth?: string };

/**
 * Fetch router for the full submit() flow: TTS submit → TTS status → TTS result
 * → mp3 download → avatar submit. Records calls for assertions.
 */
function stubSubmitFlow(calls: FetchCall[]) {
  return mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body, auth });

    if (method === 'POST' && url === `https://queue.fal.run/${TTS_MODEL}`) {
      return jsonResponse({ request_id: 'tts-1' });
    }
    if (url === `https://queue.fal.run/${TTS_MODEL}/requests/tts-1/status`) {
      return jsonResponse({ status: 'COMPLETED' });
    }
    if (url === `https://queue.fal.run/${TTS_MODEL}/requests/tts-1`) {
      return jsonResponse({ audio: { url: 'https://fal.media/tts-1.mp3' } });
    }
    if (url === 'https://fal.media/tts-1.mp3') {
      return new Response(MP3_BYTES, { status: 200 });
    }
    if (method === 'POST' && url === `https://queue.fal.run/${AVATAR_MODEL}`) {
      return jsonResponse({ request_id: 'av-1' });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

describe('KlingAnimationProvider.submit', () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('throws if apiKey is empty', () => {
    expect(() => new KlingAnimationProvider('', makeStorage().storage)).toThrow('FAL_KEY');
  });

  it('tts cache miss: runs TTS, caches mp3, submits avatar with signed urls', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage, puts } = makeStorage();

    const provider = new KlingAnimationProvider(FAKE_KEY, storage, { ttsPollIntervalMs: 1 });
    const { externalId } = await provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'job-1' });

    expect(externalId).toBe('av-1');
    // mp3 cached under the deterministic key
    expect(puts).toHaveLength(1);
    expect(puts[0]?.key).toBe(ttsCacheKey(TTS_AUDIO.voiceId, TTS_AUDIO.script));
    expect(puts[0]?.contentType).toBe('audio/mpeg');
    expect(Array.from(puts[0]?.bytes ?? [])).toEqual(Array.from(MP3_BYTES));
    // avatar submit carries signed frame + cached-audio urls
    const avatarCall = calls.find((c) => c.method === 'POST' && c.url.includes(AVATAR_MODEL));
    expect(avatarCall?.auth).toBe(`Key ${FAKE_KEY}`);
    expect(avatarCall?.body).toMatchObject({
      image_url: `https://storage.test/signed/${FRAME_REF}`,
      audio_url: `https://storage.test/signed/${ttsCacheKey(TTS_AUDIO.voiceId, TTS_AUDIO.script)}`,
    });
    expect(typeof (avatarCall?.body as { prompt?: string }).prompt).toBe('string');
  });

  it('tts cache hit: skips the TTS calls entirely', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage, puts } = makeStorage({ ttsExists: true });

    const provider = new KlingAnimationProvider(FAKE_KEY, storage, { ttsPollIntervalMs: 1 });
    await provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'job-1' });

    expect(puts).toHaveLength(0);
    expect(calls.some((c) => c.url.includes(TTS_MODEL))).toBe(false);
    expect(calls.some((c) => c.url.includes(AVATAR_MODEL))).toBe(true);
  });

  it('audio_url mode: passes the url through, no TTS', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage } = makeStorage();

    const provider = new KlingAnimationProvider(FAKE_KEY, storage, { ttsPollIntervalMs: 1 });
    await provider.submit({
      frameRef: FRAME_REF,
      audio: { mode: 'audio_url', audioUrl: 'https://example.com/vo.mp3' },
      callbackId: 'job-1',
    });

    expect(calls.some((c) => c.url.includes(TTS_MODEL))).toBe(false);
    const avatarCall = calls.find((c) => c.method === 'POST' && c.url.includes(AVATAR_MODEL));
    expect(avatarCall?.body).toMatchObject({ audio_url: 'https://example.com/vo.mp3' });
  });

  it('rejects an unknown voice_id terminally without any fetch', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage } = makeStorage();

    const provider = new KlingAnimationProvider(FAKE_KEY, storage);
    const err = await provider
      .submit({ frameRef: FRAME_REF, audio: { mode: 'tts', script: 'x', voiceId: 'nope' }, callbackId: 'j' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(KlingTerminalError);
    expect(calls).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/providers/kling.test.ts`
Expected: FAIL — `./kling.ts` does not exist.

- [ ] **Step 3: Implement the provider (submit path)**

Create `apps/api/src/providers/kling.ts`:

```ts
/**
 * KlingAnimationProvider — Kling AI via fal.ai, implementing the AnimationProvider
 * seam as a composition of two fal queue jobs:
 *   1. Kling TTS (`fal-ai/kling-video/v1/tts`): the clip's VO line + curated
 *      voice_id → mp3, cached in OUR storage under a content hash so retries
 *      never re-pay TTS and never depend on fal.media URL lifetimes;
 *   2. Kling AI Avatar v2 (`fal-ai/kling-video/ai-avatar/v2/standard` by default):
 *      signed frame URL + signed mp3 URL → talking-head video.
 *
 * API facts (verified against fal.ai docs 2026-08-01; live verification pending
 * FAL_KEY — see docs/api-verification.md):
 *   - Auth:   `Authorization: Key $FAL_KEY`
 *   - Submit: POST https://queue.fal.run/{model}            → { request_id }
 *   - Status: GET  https://queue.fal.run/{model}/requests/{id}/status
 *   - Result: GET  https://queue.fal.run/{model}/requests/{id}
 *
 * NEVER import from the job runner — this module is pure provider logic.
 * Unit tests mock globalThis.fetch; CI never calls the paid API.
 */

import { createHash } from 'node:crypto';
import type {
  AnimationProvider,
  AnimationResult,
  AnimationSubmitInput,
  StorageProvider,
} from '@coji/shared/providers';
import { KLING_VOICE_IDS } from '@coji/shared/style';

/** Transient error (429 / 5xx / timeout) — runner retries with backoff, no refund. */
export class KlingRetryableError extends Error {
  readonly kind = 'retryable' as const;
  constructor(
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'KlingRetryableError';
  }
}

/** Terminal error — job has definitively failed; runner should refund the hold. */
export class KlingTerminalError extends Error {
  readonly kind = 'terminal' as const;
  constructor(
    message: string,
    public readonly failureCode?: string,
  ) {
    super(message);
    this.name = 'KlingTerminalError';
  }
}

const FAL_QUEUE_BASE = 'https://queue.fal.run';
const TTS_MODEL = 'fal-ai/kling-video/v1/tts';
const DEFAULT_AVATAR_MODEL = 'fal-ai/kling-video/ai-avatar/v2/standard';
const DEFAULT_AVATAR_PROMPT = 'A person speaking naturally to camera.';
/** Must outlive fal's fetch window (M2) — matches STORAGE_SIGNED_URL_TTL_SECONDS. */
const SIGNED_URL_TTL_SECONDS = 1_800;

/**
 * Deterministic storage key for a synthesized TTS track: same voice+script →
 * same key, so a retried submit reuses the cached mp3 instead of re-paying TTS.
 */
export function ttsCacheKey(voiceId: string, script: string): string {
  const hash = createHash('sha256').update(`${voiceId}\n${script}`).digest('hex').slice(0, 32);
  return `tts/kling/${hash}.mp3`;
}

export interface KlingProviderOptions {
  /** Avatar model override (cost/quality lever), e.g. `…/ai-avatar/v2/pro`. */
  avatarModel?: string;
  /** Emotion/tone prompt for the avatar (Kling-only; not part of the seam). */
  avatarPrompt?: string;
  /** TTS poll cadence/timeout — injectable for tests. */
  ttsPollIntervalMs?: number;
  ttsTimeoutMs?: number;
}

interface FalSubmitResponse {
  request_id: string;
}
interface FalStatusResponse {
  status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED';
}
interface FalTtsResult {
  audio?: { url?: string };
}
interface FalAvatarResult {
  video?: { url?: string };
  duration?: number;
}

export class KlingAnimationProvider implements AnimationProvider {
  readonly #apiKey: string;
  readonly #storage: StorageProvider;
  readonly #avatarModel: string;
  readonly #avatarPrompt: string;
  readonly #ttsPollIntervalMs: number;
  readonly #ttsTimeoutMs: number;

  constructor(apiKey: string, storage: StorageProvider, opts: KlingProviderOptions = {}) {
    if (!apiKey) throw new Error('FAL_KEY is required');
    this.#apiKey = apiKey;
    this.#storage = storage;
    this.#avatarModel = opts.avatarModel ?? DEFAULT_AVATAR_MODEL;
    this.#avatarPrompt = opts.avatarPrompt ?? DEFAULT_AVATAR_PROMPT;
    this.#ttsPollIntervalMs = opts.ttsPollIntervalMs ?? 2_000;
    this.#ttsTimeoutMs = opts.ttsTimeoutMs ?? 120_000;
  }

  async submit(input: AnimationSubmitInput): Promise<{ externalId: string }> {
    const audioUrl = await this.#resolveAudioUrl(input);
    const imageUrl = await this.#storage.getSignedUrl(input.frameRef, SIGNED_URL_TTL_SECONDS);
    const resp = await this.#submitJob(this.#avatarModel, {
      image_url: imageUrl,
      audio_url: audioUrl,
      prompt: this.#avatarPrompt,
    });
    return { externalId: resp.request_id };
  }

  async fetchResult(externalId: string): Promise<AnimationResult> {
    const status = await this.#getJobStatus(this.#avatarModel, externalId);
    if (status.status !== 'COMPLETED') {
      return { externalId, status: status.status === 'IN_QUEUE' ? 'pending' : 'processing' };
    }
    const result = await this.#getJobResult<FalAvatarResult>(this.#avatarModel, externalId);
    const videoUrl = result.video?.url;
    if (!videoUrl) {
      return {
        externalId,
        status: 'failed',
        failureMessage: 'fal avatar result payload has no video.url',
      };
    }
    return {
      externalId,
      status: 'completed',
      videoUrl,
      durationSeconds: typeof result.duration === 'number' ? result.duration : undefined,
    };
  }

  /** tts → cached mp3 signed URL (synthesizing on miss); audio_url → passthrough. */
  async #resolveAudioUrl(input: AnimationSubmitInput): Promise<string> {
    if (input.audio.mode === 'audio_url') return input.audio.audioUrl;

    const { script, voiceId } = input.audio;
    if (!KLING_VOICE_IDS.includes(voiceId)) {
      throw new KlingTerminalError(
        `unknown Kling voice_id '${voiceId}' (not in the curated en catalog)`,
      );
    }

    const cacheKey = ttsCacheKey(voiceId, script);
    if (!(await this.#storage.exists(cacheKey))) {
      const submitted = await this.#submitJob(TTS_MODEL, {
        text: script,
        voice_id: voiceId,
        voice_speed: 1,
      });
      const result = await this.#waitForResult<FalTtsResult>(TTS_MODEL, submitted.request_id);
      const ttsUrl = result.audio?.url;
      if (!ttsUrl) {
        throw new KlingTerminalError('fal TTS result payload has no audio.url');
      }
      const bytes = await this.#download(ttsUrl);
      await this.#storage.put(cacheKey, bytes, 'audio/mpeg');
    }
    return this.#storage.getSignedUrl(cacheKey, SIGNED_URL_TTL_SECONDS);
  }

  /** Poll a short-lived fal job (TTS) until COMPLETED; timeout → retryable. */
  async #waitForResult<T>(model: string, requestId: string): Promise<T> {
    const deadline = Date.now() + this.#ttsTimeoutMs;
    for (;;) {
      const status = await this.#getJobStatus(model, requestId);
      if (status.status === 'COMPLETED') return this.#getJobResult<T>(model, requestId);
      if (Date.now() >= deadline) {
        throw new KlingRetryableError(
          `fal request ${requestId} not COMPLETED within ${this.#ttsTimeoutMs}ms`,
        );
      }
      await new Promise((r) => setTimeout(r, this.#ttsPollIntervalMs));
    }
  }

  async #submitJob(model: string, body: unknown): Promise<FalSubmitResponse> {
    const res = await fetch(`${FAL_QUEUE_BASE}/${model}`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${this.#apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    await this.#throwOnError(res, `POST ${model}`);
    const json = (await res.json()) as FalSubmitResponse;
    if (!json.request_id) {
      throw new KlingTerminalError(`fal POST ${model}: response has no request_id`);
    }
    return json;
  }

  async #getJobStatus(model: string, requestId: string): Promise<FalStatusResponse> {
    const res = await fetch(`${FAL_QUEUE_BASE}/${model}/requests/${requestId}/status`, {
      headers: { Authorization: `Key ${this.#apiKey}` },
    });
    await this.#throwOnError(res, `GET ${model}/requests/${requestId}/status`);
    return res.json() as Promise<FalStatusResponse>;
  }

  async #getJobResult<T>(model: string, requestId: string): Promise<T> {
    const res = await fetch(`${FAL_QUEUE_BASE}/${model}/requests/${requestId}`, {
      headers: { Authorization: `Key ${this.#apiKey}` },
    });
    await this.#throwOnError(res, `GET ${model}/requests/${requestId}`);
    return res.json() as Promise<T>;
  }

  async #download(url: string): Promise<Uint8Array> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new KlingRetryableError(`download of fal media returned ${res.status}`, res.status);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async #throwOnError(res: Response, context: string): Promise<void> {
    if (res.ok) return;
    // 429 and 5xx are transient — runner retries with backoff, no refund yet
    if (res.status === 429 || res.status >= 500) {
      throw new KlingRetryableError(`fal ${context} returned ${res.status} (retryable)`, res.status);
    }
    // 4xx (other than 429) are terminal — job fails, hold is refunded
    let detail = '';
    try {
      const body = (await res.json()) as { detail?: string; message?: string };
      detail = body.detail ?? body.message ?? '';
    } catch {
      // ignore parse errors
    }
    throw new KlingTerminalError(`fal ${context} returned ${res.status}: ${detail}`);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/providers/kling.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Write the failing tests (fetchResult + error mapping)**

Append to `apps/api/src/providers/kling.test.ts`:

```ts
describe('KlingAnimationProvider.fetchResult', () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function stubStatus(statusBody: unknown, resultBody?: unknown, statusCode = 200) {
    return mock(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/status')) return jsonResponse(statusBody, statusCode);
      return jsonResponse(resultBody);
    }) as unknown as typeof fetch;
  }

  it('maps IN_QUEUE → pending and IN_PROGRESS → processing', async () => {
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage);

    globalThis.fetch = stubStatus({ status: 'IN_QUEUE' });
    expect((await provider.fetchResult('av-1')).status).toBe('pending');

    globalThis.fetch = stubStatus({ status: 'IN_PROGRESS' });
    expect((await provider.fetchResult('av-1')).status).toBe('processing');
  });

  it('maps COMPLETED → completed with videoUrl + durationSeconds', async () => {
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage);

    globalThis.fetch = stubStatus(
      { status: 'COMPLETED' },
      { video: { url: 'https://fal.media/av-1.mp4' }, duration: 4.2 },
    );
    const res = await provider.fetchResult('av-1');
    expect(res.status).toBe('completed');
    expect(res.videoUrl).toBe('https://fal.media/av-1.mp4');
    expect(res.durationSeconds).toBe(4.2);
  });

  it('COMPLETED without video.url → failed', async () => {
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage);

    globalThis.fetch = stubStatus({ status: 'COMPLETED' }, {});
    const res = await provider.fetchResult('av-1');
    expect(res.status).toBe('failed');
    expect(res.failureMessage).toContain('video.url');
  });

  it('4xx on status poll throws terminal', async () => {
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage);

    globalThis.fetch = stubStatus({ detail: 'not found' }, undefined, 404);
    await expect(provider.fetchResult('av-1')).rejects.toBeInstanceOf(KlingTerminalError);
  });
});

describe('KlingAnimationProvider error mapping', () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('429 on TTS submit → retryable', async () => {
    globalThis.fetch = mock(async () => jsonResponse({ detail: 'rate limited' }, 429)) as unknown as typeof fetch;
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage);
    await expect(
      provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'j' }),
    ).rejects.toBeInstanceOf(KlingRetryableError);
  });

  it('400 on avatar submit → terminal', async () => {
    const calls: FetchCall[] = [];
    const base = stubSubmitFlow(calls);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if ((init?.method ?? 'GET') === 'POST' && url.includes(AVATAR_MODEL)) {
        return jsonResponse({ detail: 'bad input' }, 400);
      }
      return base(input, init);
    }) as typeof fetch;
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage, { ttsPollIntervalMs: 1 });
    await expect(
      provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'j' }),
    ).rejects.toBeInstanceOf(KlingTerminalError);
  });

  it('TTS poll timeout → retryable', async () => {
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if ((init?.method ?? 'GET') === 'POST') return jsonResponse({ request_id: 'tts-1' });
      return jsonResponse({ status: 'IN_PROGRESS' }); // never completes
    }) as unknown as typeof fetch;
    const { storage } = makeStorage();
    const provider = new KlingAnimationProvider(FAKE_KEY, storage, {
      ttsPollIntervalMs: 1,
      ttsTimeoutMs: 10,
    });
    await expect(
      provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'j' }),
    ).rejects.toBeInstanceOf(KlingRetryableError);
  });
});
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `bun test apps/api/src/providers/kling.test.ts`
Expected: PASS (all tests — implementation from Step 3 already covers these paths; if any fail, fix the implementation, not the test).

- [ ] **Step 7: Typecheck + commit**

Run: `bun run typecheck` (expect clean) then:

```bash
git add apps/api/src/providers/kling.ts apps/api/src/providers/kling.test.ts
git commit -m "feat(api): KlingAnimationProvider — fal.ai TTS + Avatar v2 behind the animation seam"
```

---

### Task 3: Runner — provider-agnostic retryable discrimination

**Files:**
- Modify: `apps/api/src/modules/jobs/runner.ts:23` (remove import) and `runner.ts:196-198` (structural check)
- Test: `apps/api/src/modules/jobs/runner-execute.test.ts` (new)

**Interfaces:**
- Consumes: `KlingRetryableError` (Task 2), `HeyGenRetryableError` (existing), exported `ClaimedJob` + `executeJob` from `./runner.ts`.
- Produces: `executeJob` returns `{ kind: 'retry' }` for ANY error carrying `kind: 'retryable'` — both providers' transient classes.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/modules/jobs/runner-execute.test.ts`:

```ts
/**
 * executeJob animation-submit retry discrimination: ANY provider error with
 * `kind: 'retryable'` (HeyGen 429/5xx, Kling 429/5xx, TTS timeout) must yield
 * `{ kind: 'retry' }` (backoff, no refund) — not a terminal failure (refund).
 * No DB: the submit path of executeJob touches only the provider bundle.
 */
import { describe, expect, it } from 'bun:test';
import type { Providers } from '@coji/shared/providers';
import { HeyGenRetryableError } from '../../providers/heygen.ts';
import { KlingRetryableError, KlingTerminalError } from '../../providers/kling.ts';
import { type ClaimedJob, executeJob } from './runner.ts';

const ANIMATION_JOB: ClaimedJob = {
  id: 'job-1',
  projectId: 'proj-1',
  kind: 'animation',
  provider: 'kling',
  externalId: null,
  attempts: 0,
  payload: {
    clipId: 'clip-1',
    frameId: 'frame-1',
    frameRef: 'frames/proj-1/frame-0.jpg',
    audio: { mode: 'tts', script: 'hi', voiceId: 'reader_en_m-v1' },
  },
};

/** Providers whose animation.submit throws `err`; other seams unused on this path. */
function providersThrowing(err: Error): Providers {
  return {
    animation: {
      submit: async () => {
        throw err;
      },
      fetchResult: async () => {
        throw new Error('unused');
      },
    },
    image: {} as Providers['image'],
    render: {} as Providers['render'],
    storage: {} as Providers['storage'],
  };
}

describe('executeJob animation submit retry discrimination', () => {
  it('HeyGenRetryableError → retry (regression: existing behaviour kept)', async () => {
    const outcome = await executeJob(
      ANIMATION_JOB,
      providersThrowing(new HeyGenRetryableError('throttled', 429)),
    );
    expect(outcome).toEqual({ kind: 'retry', reason: 'throttled' });
  });

  it('KlingRetryableError → retry (was terminal before the structural check)', async () => {
    const outcome = await executeJob(
      ANIMATION_JOB,
      providersThrowing(new KlingRetryableError('fal 429')),
    );
    expect(outcome).toEqual({ kind: 'retry', reason: 'fal 429' });
  });

  it('KlingTerminalError → throws (terminal → applied as failed with refund)', async () => {
    await expect(
      executeJob(ANIMATION_JOB, providersThrowing(new KlingTerminalError('bad voice'))),
    ).rejects.toBeInstanceOf(KlingTerminalError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/jobs/runner-execute.test.ts`
Expected: FAIL — the KlingRetryableError case currently throws instead of returning `{ kind: 'retry' }`.

- [ ] **Step 3: Make the runner check structural**

In `apps/api/src/modules/jobs/runner.ts`, remove line 23 (`import { HeyGenRetryableError } from '../../providers/heygen.ts';`) and replace the catch block (lines 195-200):

```ts
        } catch (err) {
          // Provider-agnostic: every animation provider's transient error class
          // (HeyGenRetryableError, KlingRetryableError) carries `kind: 'retryable'`
          // for 429/5xx — retry with backoff, NO refund. Anything else is
          // terminal and propagates to runOnce → applied as failed (refund).
          if ((err as { kind?: unknown }).kind === 'retryable') {
            return { kind: 'retry', reason: err instanceof Error ? err.message : String(err) };
          }
          throw err;
        }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/modules/jobs/runner-execute.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Typecheck + commit**

Run: `bun run typecheck` (expect clean) then:

```bash
git add apps/api/src/modules/jobs/runner.ts apps/api/src/modules/jobs/runner-execute.test.ts
git commit -m "fix(api): retry animation submits on any provider's retryable error, not just HeyGen's"
```

---

### Task 4: Wiring — env, factory, voices service, project voice defaults

**Files:**
- Modify: `apps/api/src/env.ts` (after the `heygenResolution` block, ~line 86)
- Modify: `apps/api/src/config/providers.ts` (imports + `resolveAnimation`)
- Modify: `apps/api/src/modules/voices/service.ts` (provider selection)
- Modify: `apps/api/src/modules/projects/service.ts:14` (import) and `service.ts:256` (default voice)
- Test: `apps/api/src/modules/voices/service.test.ts` (new)

**Interfaces:**
- Consumes: `KlingAnimationProvider` (Task 2), `KlingStaticVoicesProvider` + `defaultVoiceIdForProvider` (Task 1).
- Produces: `ANIMATION_PROVIDER=kling` boots the API on Kling end-to-end; `GET /v2/voices` serves the kling catalog under kling; project create defaults to a kling voice under kling.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/modules/voices/service.test.ts`:

```ts
/**
 * Voices-service provider selection: under ANIMATION_PROVIDER=kling the
 * catalog is the curated Kling en list; otherwise the curated HeyGen list.
 * env.animationProvider is read at service-construction time.
 */
import { describe, expect, it } from 'bun:test';
import { KLING_VOICES, VOICE_DEFAULTS } from '@coji/shared/style';
import { createVoicesService, resolveVoicesProvider } from './service.ts';

describe('resolveVoicesProvider', () => {
  it('defaults to the HeyGen curated list when ANIMATION_PROVIDER is not kling', async () => {
    // CI/test env never sets ANIMATION_PROVIDER=kling.
    const voices = await createVoicesService(resolveVoicesProvider()).list();
    expect(voices.map((v) => v.id)).toContain(VOICE_DEFAULTS['en-US'].female);
  });
});

describe('createVoicesService with the kling provider', () => {
  it('serves the kling catalog (en-US locale entries)', async () => {
    const { KlingStaticVoicesProvider } = await import('@coji/shared/providers');
    const voices = await createVoicesService(new KlingStaticVoicesProvider()).list();
    expect(voices).toHaveLength(KLING_VOICES.length);
    expect(voices.map((v) => v.id)).toEqual(KLING_VOICES.map((v) => v.id));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/voices/service.test.ts`
Expected: FAIL — `resolveVoicesProvider` is not exported yet.

- [ ] **Step 3: Implement the wiring**

`apps/api/src/env.ts` — after the `heygenResolution` entry (line 86), add:

```ts
  heygenResolution: str('HEYGEN_RESOLUTION', '720p'),

  // fal.ai (ANIMATION_PROVIDER=kling): Kling TTS + Kling AI Avatar v2.
  // KLING_AVATAR_MODEL is the cost/quality lever: v2/standard (default,
  // $0.0562/s) or v2/pro ($0.115/s). Empty → provider default (standard).
  falApiKey: str('FAL_KEY', ''),
  klingAvatarModel: str('KLING_AVATAR_MODEL', ''),
```

`apps/api/src/config/providers.ts` — add the import and the case:

```ts
import { KlingAnimationProvider } from '../providers/kling.ts';
```

```ts
    case 'kling':
      // Kling via fal.ai (TTS + Avatar v2). Requires FAL_KEY. Polling-only:
      // the reconciler resolves results — no webhook. HeyGen stays available.
      return new KlingAnimationProvider(env.falApiKey, resolveStorage(), {
        avatarModel: env.klingAvatarModel || undefined,
      });
```

and update the default-throw message in `resolveAnimation` to:

```ts
      throw new Error(
        `Unknown ANIMATION_PROVIDER='${env.animationProvider}'. Use 'noop' (default), 'heygen', or 'kling'.`,
      );
```

`apps/api/src/modules/voices/service.ts` — replace the imports and the default provider:

```ts
import {
  KlingStaticVoicesProvider,
  StaticVoicesProvider,
  type Voice,
  type VoicesProvider,
} from '@coji/shared/providers';
import { env } from '../../env.ts';
```

```ts
/**
 * Pick the voices catalog matching the active animation provider: Kling speaks
 * only en (its own curated list); everything else gets the HeyGen curated list.
 * Read at service-construction time (app boot), like every other env switch.
 */
export function resolveVoicesProvider(): VoicesProvider {
  return env.animationProvider === 'kling'
    ? new KlingStaticVoicesProvider()
    : new StaticVoicesProvider();
}

export function createVoicesService(
  provider: VoicesProvider = resolveVoicesProvider(),
  ttlMs: number = VOICES_CACHE_TTL_MS,
): VoicesService {
```

`apps/api/src/modules/projects/service.ts` — line 14 import becomes:

```ts
import {
  defaultVoiceIdForProvider,
  localeForStyle,
  resolveGender,
  resolveStyle,
} from '@coji/shared/style';
```

add `import { env } from '../../env.ts';` with the other relative imports, and line 256 becomes:

```ts
  const voiceId = input.voiceId ?? defaultVoiceIdForProvider(env.animationProvider, locale, gender);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/api/src/modules/voices/service.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the wider affected suites + typecheck**

Run: `bun test apps/api/src/modules/projects apps/api/src/modules/voices apps/api/src/config 2>/dev/null; bun run typecheck`
Expected: PASS — existing project/voice tests are unaffected (env default is `noop`, so defaults resolve exactly as before).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/env.ts apps/api/src/config/providers.ts apps/api/src/modules/voices/service.ts apps/api/src/modules/voices/service.test.ts apps/api/src/modules/projects/service.ts
git commit -m "feat(api): wire ANIMATION_PROVIDER=kling through env, factory, voices and voice defaults"
```

---

### Task 5: `.env.example`, verify script, docs

**Files:**
- Modify: `.env.example`
- Create: `apps/api/scripts/verify-kling-voices.ts`
- Modify: `docs/wiki/Providers.md` (append a Kling section; follow the file's existing section structure)
- Modify: `docs/api-verification.md` (append a fal.ai contract section)
- Modify: `docs/wiki/Follow-ups.md` (update + new follow-ups)

**Interfaces:**
- Consumes: `KLING_VOICES` from `@coji/shared/style` (Task 1).
- Produces: no code interfaces; the script is standalone/manual.

- [ ] **Step 1: Update `.env.example`**

Replace the `# animation: noop | heygen` line with:

```
# animation: noop | heygen | kling
```

After the `HEYGEN_RESOLUTION=720p` block add:

```
# fal.ai (ANIMATION_PROVIDER=kling) — Kling TTS + Kling AI Avatar v2.
# KLING_AVATAR_MODEL: fal-ai/kling-video/ai-avatar/v2/standard (default) or
# fal-ai/kling-video/ai-avatar/v2/pro (quality lever).
FAL_KEY=
KLING_AVATAR_MODEL=
```

- [ ] **Step 2: Write the voice-verification script**

Create `apps/api/scripts/verify-kling-voices.ts`:

```ts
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
      await fal(`${MODEL}/requests/${submit.request_id}/status`)
    ).json()) as { status: string };
    if (status.status === 'COMPLETED') {
      const result = (await (
        await fal(`${MODEL}/requests/${submit.request_id}`)
      ).json()) as { audio?: { url?: string } };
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
```

Smoke-check it compiles: `bun run typecheck`.

- [ ] **Step 3: Document in the wiki + verification log**

Append to `docs/wiki/Providers.md` (new section after the HeyGen material, matching the file's heading style):

```markdown
## Kling via fal.ai (ANIMATION_PROVIDER=kling)

Talking-head animation alternative to HeyGen: **Kling TTS** (`fal-ai/kling-video/v1/tts`,
text + curated en `voice_id` → mp3, cached in storage under `tts/kling/<hash>.mp3`)
feeding **Kling AI Avatar v2** (`fal-ai/kling-video/ai-avatar/v2/standard`,
`image_url` + `audio_url` → talking-head video). Auth: `Authorization: Key $FAL_KEY`
against `https://queue.fal.run` (submit → poll status/result; the reconciler polls —
no webhook wired).

- **Languages: zh/en only.** ru-RU requires `ANIMATION_PROVIDER=heygen`.
- Voices: curated en catalog in `@coji/shared/style` (`KLING_VOICES`); the voices
  service and the project voice default follow `ANIMATION_PROVIDER`.
- Cost: TTS sub-cent per clip; avatar per second — `v2/standard` $0.0562/s,
  `v2/pro` $0.115/s (`KLING_AVATAR_MODEL` lever).
- Limits: lip-sync-era clips 2–60s; avatar is audio-length driven. Retryable
  (429/5xx) vs terminal (other 4xx) mirrors HeyGen; the runner retries any
  provider error carrying `kind: 'retryable'`.
```

Append to `docs/api-verification.md` (end of file):

```markdown
## fal.ai (Kling) — 2026-08-01

Contract taken from fal.ai public docs (queue API + model schemas):
`POST https://queue.fal.run/{model}` → `{request_id}`; `GET …/{model}/requests/{id}/status`
(`IN_QUEUE|IN_PROGRESS|COMPLETED`); `GET …/{model}/requests/{id}` → result.
TTS `fal-ai/kling-video/v1/tts` `{text, voice_id, voice_speed}` → `{audio:{url}}`;
voice_id is a fixed enum (~47, `voice_language` zh/en only). Avatar
`fal-ai/kling-video/ai-avatar/v2/standard` `{image_url, audio_url, prompt}` →
`{video:{url}, duration}`.

**PENDING live verification** (needs FAL_KEY): run
`FAL_KEY=… bun run apps/api/scripts/verify-kling-voices.ts` — confirms each
curated voice id's language/gender and drops preview mp3s into
`apps/web/public/voices/kling/`; then submit one real avatar job end-to-end.
```

In `docs/wiki/Follow-ups.md`, in the "Still open from this area" list, replace the `**Voice picker UI**` bullet with:

```markdown
- [~] **Voice picker UI** — backed by `GET /v2/voices`; the catalog follows `ANIMATION_PROVIDER` (kling → curated en `KLING_VOICES`, else HeyGen standard voices). Remaining: live-verify kling voice ids + preview audio (`apps/api/scripts/verify-kling-voices.ts` needs FAL_KEY).
```

and append to the "New follow-ups" list at the end of the clip-composer section:

```markdown
- [ ] **fal/Kling webhook fast path.** Kling results arrive via reconciler polling only; fal supports `webhookUrl` on submit — wire it like the HeyGen receiver for a faster path.
- [ ] **Kling avatar quality lever per project.** `KLING_AVATAR_MODEL` is global; expose standard/pro as a project quality flag (like draft/max for images).
- [ ] **Live-verify kling voices** (`verify-kling-voices.ts`) once FAL_KEY exists; trim `KLING_VOICES` + add `previewUrl`s.
```

- [ ] **Step 4: Commit**

```bash
git add .env.example apps/api/scripts/verify-kling-voices.ts docs/wiki/Providers.md docs/api-verification.md docs/wiki/Follow-ups.md
git commit -m "docs: Kling/fal provider — env example, voice verify script, wiki + follow-ups"
```

---

### Task 6: Final gates

- [ ] **Step 1: Full gate run**

Run: `bun run typecheck && bun run lint && bun run test`
Expected: all green. Fix anything red in place (do not weaken tests).

- [ ] **Step 2: Commit the spec + plan**

```bash
git add docs/superpowers/specs/2026-08-01-kling-animation-provider-design.md docs/superpowers/plans/2026-08-01-kling-animation-provider.md
git commit -m "docs: Kling animation provider design + implementation plan"
```

---

## Self-Review Notes (filled after writing)

- Spec coverage: provider (Task 2), runner check (Task 3), voices catalog (Task 1) + service/default wiring (Task 4), env/example/docs/script (Task 5), gates (Task 6). Spec's "Вне скоупа" items are untouched.
- Type consistency: `KlingAnimationProvider(apiKey, storage, opts)` used identically in Tasks 2/4; `KLING_VOICE_IDS` (string[]) from Task 1 used in Task 2; `defaultVoiceIdForProvider(provider, locale, gender)` signature matches Task 1 definition and Task 4 call; `resolveVoicesProvider` exported from `modules/voices/service.ts` matches the Task 4 test import.
