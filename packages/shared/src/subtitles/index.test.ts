import { describe, expect, test } from 'bun:test';
import {
  assTimestamp,
  buildAssDocument,
  chunkSubtitleText,
  chunkSubtitles,
  subtitleAtSeconds,
} from './index.ts';

describe('chunkSubtitleText', () => {
  test('9 words over 9s → three 3-word chunks with even timing', () => {
    const chunks = chunkSubtitleText('one two three four five six seven eight nine', 0, 9);
    expect(chunks.map((c) => c.text)).toEqual([
      'one two three',
      'four five six',
      'seven eight nine',
    ]);
    expect(chunks[0]).toMatchObject({ from: 0, to: 3 });
    expect(chunks[1]).toMatchObject({ from: 3, to: 6 });
    expect(chunks[2]!.to).toBeCloseTo(9, 6);
  });

  test('10 words → 4/3/3 (remainder distributed from the front)', () => {
    const chunks = chunkSubtitleText('a b c d e f g h i j', 0, 10);
    expect(chunks.map((c) => c.text.split(' ').length)).toEqual([4, 3, 3]);
    // Timing is proportional to word count.
    expect(chunks[0]!.to).toBeCloseTo(4, 6);
    expect(chunks[2]!.to).toBeCloseTo(10, 6);
  });

  test('timing proportional to word count (2 chunks of 2 words over 8s)', () => {
    const chunks = chunkSubtitleText('aa bb cc dd', 0, 8, 2);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({ from: 0, to: 4 });
    expect(chunks[1]).toMatchObject({ from: 4, to: 8 });
  });

  test('empty text or zero-length window → no cues', () => {
    expect(chunkSubtitleText('   ', 0, 5)).toEqual([]);
    expect(chunkSubtitleText('hi', 5, 5)).toEqual([]);
  });
});

describe('chunkSubtitles + subtitleAtSeconds', () => {
  const subs = chunkSubtitles([
    { from: 0, to: 4, text: 'one two three four five' },
    { from: 4, to: 8, text: 'six seven eight' },
  ]);

  test('chunks never cross a clip boundary', () => {
    for (const c of subs) expect((c.from < 4 && c.to <= 4) || c.from >= 4).toBe(true);
  });

  test('lookup inside a window and at the exact end (last cue inclusive)', () => {
    expect(subtitleAtSeconds(subs, 0.5)!.text).toBe('one two three');
    expect(subtitleAtSeconds(subs, 5)!.text).toBe('six seven eight');
    expect(subtitleAtSeconds(subs, 8)!.text).toBe('six seven eight');
    expect(subtitleAtSeconds(subs, 8.01)).toBeNull();
  });
});

describe('ASS generation', () => {
  test('assTimestamp formats centiseconds', () => {
    expect(assTimestamp(0)).toBe('0:00:00.00');
    expect(assTimestamp(65.34)).toBe('0:01:05.34');
    expect(assTimestamp(3600 + 61 + 0.5)).toBe('1:01:01.50');
  });

  test('document carries PlayRes, Roboto style and escaped Dialogue lines', () => {
    const doc = buildAssDocument(
      [
        { from: 0, to: 2.5, text: 'Hello {world}' },
        { from: 2.5, to: 4, text: 'second line' },
      ],
      { playResX: 1080, playResY: 1920, fontName: 'Roboto', fontSize: 64, marginV: 240 },
    );
    expect(doc).toContain('PlayResX: 1080');
    expect(doc).toContain('Style: Default,Roboto,64');
    expect(doc).toContain('Dialogue: 0,0:00:00.00,0:00:02.50,Default,,0,0,0,,Hello \\{world\\}');
    expect(doc).toContain('Dialogue: 0,0:00:02.50,0:00:04.00,Default,,0,0,0,,second line');
  });
});
