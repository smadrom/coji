import { describe, expect, test } from 'bun:test';
import { assertLineFits, parseSpeechOnset } from './revoice-audio.ts';

const SILENCEDETECT_STDERR = `[silencedetect @ 00000204] silence_start: 0
[silencedetect @ 00000204] silence_end: 3.00855 | silence_duration: 3.00855
[silencedetect @ 00000204] silence_start: 4.9`;

describe('parseSpeechOnset', () => {
  test('returns the first silence_end (end of leading silence = speech onset)', () => {
    expect(parseSpeechOnset(SILENCEDETECT_STDERR)).toBe(3.00855);
  });
  test('fails loud when the video has no leading silence', () => {
    expect(() => parseSpeechOnset('no silence here')).toThrow('SPEECH_ONSET_FAILED');
  });
});

describe('assertLineFits', () => {
  test('passes when the take fits the tail after the onset', () => {
    expect(() => assertLineFits(1.8, 3.0, 5.04)).not.toThrow();
  });
  test('fails loud when the take overruns the video', () => {
    expect(() => assertLineFits(2.5, 3.0, 5.04)).toThrow('VOICE_TIMING_FAILED');
  });
});
