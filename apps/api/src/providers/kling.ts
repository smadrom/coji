/**
 * KlingAnimationProvider — Kling AI via fal.ai, implementing the AnimationProvider
 * seam as a composition of two fal queue jobs:
 *   1. Kling TTS (`fal-ai/kling-video/v1/tts`): the clip's VO line + curated
 *      voice_id → mp3, cached in OUR storage under a content hash so retries
 *      never re-pay TTS and never depend on fal.media URL lifetimes;
 *   2. Kling AI Avatar v2 (`fal-ai/kling-video/ai-avatar/v2/standard` by default):
 *      signed frame URL + signed mp3 URL → talking-head video.
 *
 * API facts (verified LIVE 2026-08-01 — see docs/api-verification.md):
 *   - Auth:   `Authorization: Key $FAL_KEY`
 *   - Submit: POST https://queue.fal.run/{model}            → { request_id, … }
 *   - Status: GET  https://queue.fal.run/{appBase}/requests/{id}/status
 *   - Result: GET  https://queue.fal.run/{appBase}/requests/{id}
 *   ⚠️ status/result URLs are scoped to the APP ({owner}/{name} — e.g.
 *   `fal-ai/kling-video`), NOT the full model id: polling
 *   `…/fal-ai/kling-video/v1/tts/requests/{id}/status` returns 405. (The submit
 *   response also carries ready-made `status_url`/`response_url`; we rebuild
 *   them from the model so `fetchResult` works with only a request_id.)
 *   ⚠️ job-level input validation errors (e.g. unknown voice_id) surface in
 *   the RESULT payload with status COMPLETED — not as an HTTP error.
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
 * fal scopes request status/result URLs to the APP ({owner}/{name} — the first
 * two path segments of the model id), not the full model id. Verified live:
 * `…/fal-ai/kling-video/v1/tts/requests/{id}/status` → 405, while
 * `…/fal-ai/kling-video/requests/{id}/status` → 200.
 */
function falAppBase(model: string): string {
  return model.split('/').slice(0, 2).join('/');
}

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
      // Per-call prompt (the beat's avatarAction) wins over the provider default.
      prompt: input.prompt ?? this.#avatarPrompt,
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
    const res = await fetch(`${FAL_QUEUE_BASE}/${falAppBase(model)}/requests/${requestId}/status`, {
      headers: { Authorization: `Key ${this.#apiKey}` },
    });
    await this.#throwOnError(res, `GET ${model}/requests/${requestId}/status`);
    return res.json() as Promise<FalStatusResponse>;
  }

  async #getJobResult<T>(model: string, requestId: string): Promise<T> {
    const res = await fetch(`${FAL_QUEUE_BASE}/${falAppBase(model)}/requests/${requestId}`, {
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
      throw new KlingRetryableError(
        `fal ${context} returned ${res.status} (retryable)`,
        res.status,
      );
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
