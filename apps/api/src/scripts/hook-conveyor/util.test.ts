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
