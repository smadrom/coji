import { describe, expect, test } from 'bun:test';
import { parseFps, parseProbeJson, resolveSlotPath } from './probe.ts';

describe('parseFps', () => {
  test('fractional and integer rates', () => {
    expect(parseFps('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFps('30/1')).toBe(30);
    expect(parseFps('25')).toBe(25);
  });

  test('garbage → 0 (validation catches it downstream)', () => {
    expect(parseFps('0/0')).toBe(0);
    expect(parseFps('')).toBe(0);
  });
});

describe('parseProbeJson', () => {
  test('video stream + format duration → ProbedVideo', () => {
    const json = JSON.stringify({
      streams: [{ width: 1080, height: 1920, r_frame_rate: '30/1' }],
      format: { duration: '30.040000' },
    });
    expect(parseProbeJson(json)).toEqual({
      durationSec: 30.04,
      width: 1080,
      height: 1920,
      fps: 30,
    });
  });

  test('no video stream → zeroed dims (validateProbedAssets rejects)', () => {
    const json = JSON.stringify({ streams: [], format: { duration: '5' } });
    const v = parseProbeJson(json);
    expect(v.width).toBe(0);
    expect(v.durationSec).toBe(5);
  });
});

describe('resolveSlotPath', () => {
  test('relative resolves against the manifest dir; absolute passes through', () => {
    const rel = resolveSlotPath('/repo/out/T1/manifest.json', 'assets/gen.mp4').replace(/\\/g, '/');
    // Windows prepends the current drive to '/repo/...' — assert the manifest-dir-relative suffix.
    expect(rel.endsWith('/repo/out/T1/assets/gen.mp4')).toBe(true);
    expect(resolveSlotPath('/repo/out/T1/manifest.json', 'G:/abs/gp.mp4')).toBe('G:/abs/gp.mp4');
  });
});
