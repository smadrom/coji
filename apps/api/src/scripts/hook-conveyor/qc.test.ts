import { describe, expect, test } from 'bun:test';
import {
  MIN_SPEECH_ONSET_SEC,
  lineMatches,
  normalizeSpeech,
  parseSpeechOnsetSec,
} from './stages/qc.ts';

describe('parseSpeechOnsetSec', () => {
  test('reads the first silence_end as speech onset', () => {
    const stderr =
      '[silencedetect @ 0x1] silence_start: 0\n' +
      '[silencedetect @ 0x1] silence_end: 2.48082 | silence_duration: 2.48082\n' +
      '[silencedetect @ 0x1] silence_start: 4.36506\n';
    expect(parseSpeechOnsetSec(stderr)).toBeCloseTo(2.48082);
  });
  test('no silence markers means fully non-silent track: onset 0 handled by caller convention', () => {
    expect(parseSpeechOnsetSec('size= 0kB time=00:00:00.00')).toBeNull();
  });
});

describe('normalizeSpeech', () => {
  test('collapses elongated letters and strips punctuation', () => {
    expect(normalizeSpeech('giiirl… what is that?')).toBe('girl what is that');
  });
  test('case and whitespace insensitive', () => {
    expect(normalizeSpeech('  GIRL,   what  is THAT ')).toBe('girl what is that');
  });
});

describe('lineMatches', () => {
  const line = 'giiirl… what is that?';
  test('accepts a clean transcript regardless of elongation/case', () => {
    expect(lineMatches('Girl, what is that?', line)).toBe(true);
    expect(lineMatches('giiirl... what is that?', line)).toBe(true);
  });
  test('rejects Kling spelling out letters (take3 defect)', () => {
    expect(lineMatches('G girl, what is that?', line)).toBe(false);
    expect(lineMatches('G, girl, what is that?', line)).toBe(false);
  });
  test('rejects word substitution (H03V01: "bro" became "But")', () => {
    expect(lineMatches('But are you seeing this?', 'bro… are you seeing this?')).toBe(false);
  });
  test('rejects missing words', () => {
    expect(lineMatches('what is that?', line)).toBe(false);
  });
});

describe('timing rule', () => {
  test('take1 defect (speech at ~1s) fails, take3 pass (2.48s) passes', () => {
    expect(1.0 < MIN_SPEECH_ONSET_SEC).toBe(true);
    expect(2.48 < MIN_SPEECH_ONSET_SEC).toBe(false);
  });
});
