import { describe, expect, test } from 'bun:test';
import { parseQcFailures } from './parseQcReport.ts';

describe('parseQcFailures', () => {
  test('structured QC JSON → failure items', () => {
    const msg = JSON.stringify([
      { rule: 'fps', expected: '30', actual: '24.00' },
      { rule: 'duration', expected: '59s ±1s', actual: '62.00s' },
    ]);
    expect(parseQcFailures(msg)).toEqual([
      { rule: 'fps', expected: '30', actual: '24.00' },
      { rule: 'duration', expected: '59s ±1s', actual: '62.00s' },
    ]);
  });

  test('plain text / garbage / empty → null (generic failure UI)', () => {
    expect(parseQcFailures('ffmpeg exited 1: boom')).toBeNull();
    expect(parseQcFailures('not json at all')).toBeNull();
    expect(parseQcFailures('[]')).toBeNull();
    expect(parseQcFailures('[{"rule":1}]')).toBeNull();
    expect(parseQcFailures(null)).toBeNull();
    expect(parseQcFailures(undefined)).toBeNull();
  });
});
