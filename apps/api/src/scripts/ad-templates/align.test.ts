import { describe, expect, test } from 'bun:test';
import { normalizeAlignmentResponse } from './align.ts';

describe('normalizeAlignmentResponse', () => {
  test('legacy parallel-arrays shape passes through', () => {
    const j = {
      characters: ['H', 'I'],
      character_start_times_seconds: [0, 0.1],
      character_end_times_seconds: [0.1, 0.2],
    };
    expect(normalizeAlignmentResponse(j)).toEqual(j);
  });

  test('wrapped in .alignment passes through', () => {
    const inner = {
      characters: ['A'],
      character_start_times_seconds: [0],
      character_end_times_seconds: [0.1],
    };
    expect(normalizeAlignmentResponse({ alignment: inner })).toEqual(inner);
  });

  test('character objects → parallel arrays', () => {
    const j = {
      characters: [
        { text: 'H', start: 0, end: 0.1 },
        { text: 'I', start: 0.1, end: 0.2 },
      ],
    };
    expect(normalizeAlignmentResponse(j)).toEqual({
      characters: ['H', 'I'],
      character_start_times_seconds: [0, 0.1],
      character_end_times_seconds: [0.1, 0.2],
    });
  });

  test('mismatched array lengths → throw', () => {
    expect(() =>
      normalizeAlignmentResponse({
        characters: ['A', 'B'],
        character_start_times_seconds: [0],
        character_end_times_seconds: [0.1, 0.2],
      }),
    ).toThrow(/length/);
  });

  test('garbage → throw with key list', () => {
    expect(() => normalizeAlignmentResponse({ foo: 1 })).toThrow(/unexpected response shape/);
  });
});
