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
const TTS_AUDIO = { mode: 'tts' as const, script: 'Hello there', voiceId: 'oversea_male1' };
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
    // Live fal scheme: status/result are scoped to the APP, not the full model id.
    if (url === 'https://queue.fal.run/fal-ai/kling-video/requests/tts-1/status') {
      return jsonResponse({ status: 'COMPLETED' });
    }
    if (url === 'https://queue.fal.run/fal-ai/kling-video/requests/tts-1') {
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
    const { externalId } = await provider.submit({
      frameRef: FRAME_REF,
      audio: TTS_AUDIO,
      callbackId: 'job-1',
    });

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

  it('per-call prompt overrides the provider default in the avatar submit body', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage } = makeStorage({ ttsExists: true });

    const provider = new KlingAnimationProvider(FAKE_KEY, storage, {
      ttsPollIntervalMs: 1,
      avatarPrompt: 'provider default',
    });
    await provider.submit({
      frameRef: FRAME_REF,
      audio: TTS_AUDIO,
      callbackId: 'job-1',
      prompt: 'holds up the phone',
    });
    let avatarCall = calls.find((c) => c.method === 'POST' && c.url.includes(AVATAR_MODEL));
    expect((avatarCall?.body as { prompt?: string }).prompt).toBe('holds up the phone');

    calls.length = 0;
    await provider.submit({ frameRef: FRAME_REF, audio: TTS_AUDIO, callbackId: 'job-1' });
    avatarCall = calls.find((c) => c.method === 'POST' && c.url.includes(AVATAR_MODEL));
    expect((avatarCall?.body as { prompt?: string }).prompt).toBe('provider default');
  });

  it('rejects an unknown voice_id terminally without any fetch', async () => {
    const calls: FetchCall[] = [];
    globalThis.fetch = stubSubmitFlow(calls);
    const { storage } = makeStorage();

    const provider = new KlingAnimationProvider(FAKE_KEY, storage);
    const err = await provider
      .submit({
        frameRef: FRAME_REF,
        audio: { mode: 'tts', script: 'x', voiceId: 'nope' },
        callbackId: 'j',
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(KlingTerminalError);
    expect(calls).toHaveLength(0);
  });
});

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
    globalThis.fetch = mock(async () =>
      jsonResponse({ detail: 'rate limited' }, 429),
    ) as unknown as typeof fetch;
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
