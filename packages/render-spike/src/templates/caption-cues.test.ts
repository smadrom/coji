import { describe, expect, test } from 'bun:test';
import {
  type AlignWord,
  type CharAlignment,
  buildCaptionCues,
  wordsFromAlignment,
} from './caption-cues.ts';

function word(text: string, start: number, end: number): AlignWord {
  return { text, start, end };
}

/** n words, 0.4s each, back-to-back. Lowercase on purpose — the uppercase
 *  assertion below must actually exercise the mapping. */
function words(n: number, startAt = 0): AlignWord[] {
  return Array.from({ length: n }, (_, i) =>
    word(`word${i}`, startAt + i * 0.4, startAt + i * 0.4 + 0.35),
  );
}

describe('wordsFromAlignment', () => {
  test('characters → words with timings', () => {
    const a: CharAlignment = {
      characters: ['H', 'I', ' ', 'G', 'O'],
      character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4],
      character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5],
    };
    expect(wordsFromAlignment(a)).toEqual([
      { text: 'HI', start: 0, end: 0.2 },
      { text: 'GO', start: 0.3, end: 0.5 },
    ]);
  });
});

describe('buildCaptionCues', () => {
  test('empty input → no cues', () => {
    expect(buildCaptionCues([])).toEqual([]);
  });

  test('one cue per word, back-to-back, exactly one hot span, uppercase', () => {
    const cues = buildCaptionCues(words(10));
    expect(cues.length).toBe(10);
    for (let i = 0; i < cues.length - 1; i++) {
      expect(cues[i]!.end).toBeCloseTo(cues[i + 1]!.start, 6);
    }
    const last = cues[cues.length - 1]!;
    expect(last.end).toBeCloseTo(9 * 0.4 + 0.35 + 0.2, 6);
    for (const cue of cues) {
      expect(cue.style).toBe('Body');
      const hot = cue.lines.flat().filter((s) => s.hot);
      expect(hot.length).toBe(1);
      for (const span of cue.lines.flat()) expect(span.t).toBe(span.t.toUpperCase());
    }
  });

  test('pages respect the limits: 10 words (5 chars each) → two 5-word pages (32-char cap hits before 6 words)', () => {
    const cues = buildCaptionCues(words(10));
    // 'word0'..'word4' = 5 words * 5 chars + 4 spaces = 29 ≤ 32; a 6th → 35 > 32.
    // 'WORDn' is wide (~359px @ size 100), so each 5-word page wraps to 2 lines
    // after word 2 (3 words ≈ 1137px > 950px). Non-first spans on a line carry
    // their own leading space (CaptionBlock concatenates span.t without
    // separators — same contract as parseCues).
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual([
      'WORD0',
      ' WORD1',
      'WORD2',
      ' WORD3',
      ' WORD4',
    ]);
    expect(cues[5]!.lines.flat().map((s) => s.t)).toEqual([
      'WORD5',
      ' WORD6',
      'WORD7',
      ' WORD8',
      ' WORD9',
    ]);
    // page text fixed within the page, only the hot flag moves
    expect(cues[4]!.lines.flat().map((s) => s.t)).toEqual(cues[0]!.lines.flat().map((s) => s.t));
    expect(
      cues[4]!.lines
        .flat()
        .filter((s) => s.hot)
        .map((s) => s.t),
    ).toEqual([' WORD4']);
    // joined line text reads as normal spaced words
    expect(cues[0]!.lines.map((l) => l.map((s) => s.t).join(''))).toEqual([
      'WORD0 WORD1',
      'WORD2 WORD3 WORD4',
    ]);
  });

  test('punctuation ends a phrase', () => {
    const cues = buildCaptionCues([
      word('HELLO.', 0, 0.3),
      word('WORLD', 0.35, 0.65),
      word('THIS', 0.7, 1.0),
      word('IS', 1.05, 1.25),
      word('IT', 1.3, 1.5),
    ]);
    // "HELLO. WORLD" (2 words) merges forward into the 3-word phrase → one 5-word page
    expect(cues[0]!.lines.flat().length).toBe(5);
  });

  test('a >=0.3s gap ends a phrase', () => {
    const cues = buildCaptionCues([
      word('ONE', 0, 0.3),
      word('TWO', 0.35, 0.6),
      word('THREE', 0.65, 0.95),
      word('FOUR', 1.5, 1.8),
      word('FIVE', 1.85, 2.1),
      word('SIX', 2.15, 2.4),
    ]);
    // gap 0.55s before FOUR → two 3-word pages
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual(['ONE', ' TWO', ' THREE']);
    expect(cues[3]!.lines.flat().map((s) => s.t)).toEqual(['FOUR', ' FIVE', ' SIX']);
  });

  test('a page spanning > 3.0s is halved', () => {
    // single letters stay under the 32-char cap, so the 3.0s span rule is what splits
    const slow = ['A', 'B', 'C', 'D', 'E', 'F'].map((t, i) => word(t, i * 0.6, i * 0.6 + 0.55));
    const cues = buildCaptionCues(slow);
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual(['A', ' B', ' C']);
    expect(cues[3]!.lines.flat().map((s) => s.t)).toEqual(['D', ' E', ' F']);
  });

  test('wide words wrap to a second line (<=2 lines, 950px @ size 100)', () => {
    const cues = buildCaptionCues([
      word('WWWWWWWW', 0, 0.4),
      word('WWWWWWWW', 0.45, 0.85),
      word('GO', 0.9, 1.2),
    ]);
    expect(cues[0]!.lines.length).toBe(2);
    expect(cues[0]!.lines[0]!.map((s) => s.t)).toEqual(['WWWWWWWW']);
  });

  test('dangling comma/period stripped at line ends, "?" kept', () => {
    const cues = buildCaptionCues([
      word('READ', 0, 0.3),
      word('EACH', 0.35, 0.6),
      word('TASK,', 0.65, 0.95),
      word('READY?', 1.0, 1.3),
      word('GO', 1.35, 1.6),
      word('NOW', 1.65, 1.9),
    ]);
    // "TASK," is last word of the first 3-word line/page → comma stripped; "READY?" keeps "?"
    const first = cues[0]!.lines.flat().map((s) => s.t);
    expect(first).toContain(' TASK');
    expect(first).not.toContain(' TASK,');
    const second = cues[3]!.lines.flat().map((s) => s.t);
    expect(second).toContain('READY?');
  });
});
