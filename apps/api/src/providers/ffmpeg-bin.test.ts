/**
 * Binary resolution chain: env lever → PATH → project-local packaged binary
 * → bare name (the spawn error then surfaces normally). Pure, no spawn.
 */
import { describe, expect, test } from 'bun:test';
import { resolveBinary } from './ffmpeg-bin.ts';

describe('resolveBinary', () => {
  test('env lever wins over everything', () => {
    expect(resolveBinary('ffmpeg', '/custom/ffmpeg', '/packaged/ffmpeg')).toBe('/custom/ffmpeg');
  });

  test('PATH hit beats the packaged fallback (bun is always on PATH under bun test)', () => {
    const resolved = resolveBinary('bun', '', null);
    expect(resolved).not.toBe('bun'); // absolute path from Bun.which
    expect(resolved.toLowerCase()).toContain('bun');
  });

  test('packaged binary when PATH misses; bare name as the last resort', () => {
    expect(resolveBinary('definitely-missing-xyz-123', '', '/packaged/ffmpeg')).toBe(
      '/packaged/ffmpeg',
    );
    expect(resolveBinary('definitely-missing-xyz-123', '', null)).toBe(
      'definitely-missing-xyz-123',
    );
  });
});
