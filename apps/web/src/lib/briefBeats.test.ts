import { describe, expect, test } from 'bun:test';
import { centsToDollars, dollarsToCents, reindexBeats, validateBeats } from './briefBeats.ts';

const row = (over: Record<string, unknown> = {}) => ({
  idx: 1,
  timeFrom: 0,
  timeTo: 7,
  voLine: 'Line.',
  avatarAction: 'talks',
  uiTemplate: 'none' as const,
  ...over,
});

describe('reindexBeats', () => {
  test('idx becomes the 1-based position', () => {
    const beats = reindexBeats([row({ idx: 9 }), row({ idx: 3 })]);
    expect(beats.map((b) => b.idx)).toEqual([1, 2]);
  });
});

describe('validateBeats', () => {
  test('clean rows → no errors', () => {
    expect(validateBeats([row(), row({ idx: 2, timeFrom: 7, timeTo: 14 })])).toEqual([]);
  });

  test('empty voLine / bad timing are reported per beat idx', () => {
    const errors = validateBeats([
      row({ idx: 1, voLine: '   ' }),
      row({ idx: 2, timeFrom: 8, timeTo: 8 }),
    ]);
    expect(errors).toEqual([
      { beatIdx: 1, message: 'VO line is empty' },
      { beatIdx: 2, message: 'timeFrom must be < timeTo' },
    ]);
  });
});

describe('money helpers', () => {
  test('dollars → cents (rounds half up, rejects garbage)', () => {
    expect(dollarsToCents('42')).toBe(4200);
    expect(dollarsToCents('3.05')).toBe(305);
    expect(dollarsToCents('abc')).toBeNull();
    expect(dollarsToCents('')).toBeNull();
  });

  test('cents → dollars input value', () => {
    expect(centsToDollars(4200)).toBe('42.00');
    expect(centsToDollars(305)).toBe('3.05');
  });
});
