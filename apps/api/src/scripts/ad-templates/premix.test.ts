import { describe, expect, test } from 'bun:test';
import { buildPremixFilter, computeBedGainDb, needsNarrationNormalization } from './premix.ts';

describe('needsNarrationNormalization', () => {
  test('quiet STS narration (−22.8, the T1-TEST failure) needs normalization', () => {
    expect(needsNarrationNormalization({ i: -22.8, truePeakDbfs: -6 })).toBe(true);
  });

  test('slammed true peak needs (re)normalization even at target level (T1-TEST2)', () => {
    expect(needsNarrationNormalization({ i: -19, truePeakDbfs: -0.4 })).toBe(true);
  });

  test('in-zone level with headroom → false (no rewrite)', () => {
    expect(needsNarrationNormalization({ i: -19.5, truePeakDbfs: -4 })).toBe(false);
    expect(needsNarrationNormalization({ i: -18.5, truePeakDbfs: -3 })).toBe(false);
  });

  test('hot narration needs normalization', () => {
    expect(needsNarrationNormalization({ i: -8, truePeakDbfs: -5 })).toBe(true);
  });
});

describe('computeBedGainDb', () => {
  test('bed lands bedBelowNarrationLu under the narration', () => {
    // narration -19 LUFS, bed -12 LUFS, target gap 9 → bed needs -28 → gain -16 dB
    expect(computeBedGainDb(-12, -19, 9)).toBeCloseTo(-16, 6);
  });

  test('default gap is 9 LU (H01 constant)', () => {
    expect(computeBedGainDb(-20, -19)).toBeCloseTo(-8, 6);
  });

  test('near-silent bed clamps the boost at +12 dB (H01 locked recipe)', () => {
    expect(computeBedGainDb(-70, -19)).toBe(12);
  });

  test('hot bed clamps the cut at -30 dB (H01 locked recipe)', () => {
    expect(computeBedGainDb(10, -19)).toBe(-30);
  });
});

describe('buildPremixFilter', () => {
  const f = buildPremixFilter({ bedStartSec: 8.348, totalSec: 12.16, bedGainDb: -16 });

  test('bed chain: mono downmix → gain → source trim → pad/cut to total → fade-out', () => {
    expect(f).toContain('[1:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,volume=-16.00dB');
    expect(f).toContain('atrim=start=8.348,asetpts=PTS-STARTPTS,apad,atrim=0:12.160');
    expect(f).toContain('afade=t=out:st=11.760:d=0.4[bed]');
  });

  test('sidechain + mix + limiter (H01 V03+ recipe, level=false)', () => {
    expect(f).toContain(
      '[bed][0:a]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=500:makeup=1[ducked]',
    );
    expect(f).toContain(
      '[0:a][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false[out]',
    );
  });

  test('totalSec < 0.4 clamps the fade start at 0', () => {
    expect(buildPremixFilter({ bedStartSec: 0, totalSec: 0.3, bedGainDb: 0 })).toContain(
      'afade=t=out:st=0.000:d=0.4',
    );
  });
});
