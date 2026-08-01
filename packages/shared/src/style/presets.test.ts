import { describe, expect, it } from 'bun:test';
import {
  KLING_VOICES,
  KLING_VOICE_DEFAULTS,
  KLING_VOICE_IDS,
  STYLE_PRESETS,
  VOICE_DEFAULTS,
  defaultVoiceId,
  defaultVoiceIdForProvider,
  localeForStyle,
  resolveGender,
  resolveLocale,
  resolveStyle,
  splitScriptForFrames,
} from './presets.ts';

describe('style presets', () => {
  it('resolves known styles and falls back to american', () => {
    expect(resolveStyle('russian').id).toBe('russian');
    expect(resolveStyle('american').id).toBe('american');
    expect(resolveStyle('nope').id).toBe('american');
    expect(resolveStyle(null).id).toBe('american');
  });

  it('maps style → default locale', () => {
    expect(localeForStyle('american')).toBe('en-US');
    expect(localeForStyle('russian')).toBe('ru-RU');
    expect(localeForStyle(undefined)).toBe('en-US');
  });

  it('every style has a non-empty image preamble', () => {
    for (const s of STYLE_PRESETS) expect(s.imagePreamble.length).toBeGreaterThan(0);
  });
});

describe('locale/gender/voice resolution', () => {
  it('coerces unknown locale/gender to defaults', () => {
    expect(resolveLocale('fr-FR')).toBe('en-US');
    expect(resolveLocale('ru-RU')).toBe('ru-RU');
    expect(resolveGender('nonbinary')).toBe('female');
    expect(resolveGender('male')).toBe('male');
  });

  it('picks a distinct voice per locale + gender', () => {
    const enF = defaultVoiceId('en-US', 'female');
    const enM = defaultVoiceId('en-US', 'male');
    const ruF = defaultVoiceId('ru-RU', 'female');
    const ruM = defaultVoiceId('ru-RU', 'male');
    expect(new Set([enF, enM, ruF, ruM]).size).toBe(4);
    // Unknown inputs fall back to en-US/female.
    expect(defaultVoiceId('xx', 'yy')).toBe(enF);
  });
});

describe('splitScriptForFrames', () => {
  it('returns exactly n non-empty lines for a multi-sentence script', () => {
    const out = splitScriptForFrames('One. Two. Three. Four.', 4);
    expect(out).toHaveLength(4);
    expect(out.every((s) => s.trim().length > 0)).toBe(true);
  });

  it('buckets more sentences than frames without dropping any', () => {
    const out = splitScriptForFrames('A. B. C. D. E. F.', 4);
    expect(out).toHaveLength(4);
    expect(out.join(' ')).toContain('E');
    expect(out.join(' ')).toContain('F');
  });

  it('falls back to word chunks when fewer sentences than frames', () => {
    const out = splitScriptForFrames('alpha beta gamma delta epsilon', 4);
    expect(out).toHaveLength(4);
    expect(out.every((s) => s.trim().length > 0)).toBe(true);
  });

  it('cycles words when there are fewer words than frames', () => {
    const out = splitScriptForFrames('hello world', 4);
    expect(out).toHaveLength(4);
    expect(out.every((s) => s.trim().length > 0)).toBe(true);
  });

  it('returns n empty strings for an empty script', () => {
    expect(splitScriptForFrames('   ', 4)).toEqual(['', '', '', '']);
  });
});

describe('Kling voice catalog', () => {
  it('has unique ids', () => {
    expect(new Set(KLING_VOICE_IDS).size).toBe(KLING_VOICE_IDS.length);
  });

  it('defaults are members of the catalog', () => {
    for (const id of Object.values(KLING_VOICE_DEFAULTS)) {
      expect(KLING_VOICE_IDS).toContain(id);
    }
  });

  it('is currently en-male only (fal has no live en female — live-verified)', () => {
    // 2026-08-01 sweep: both en-marked female ids are dead upstream. When an en
    // female is added back, restore the per-gender coverage assertion.
    expect(KLING_VOICES.length).toBeGreaterThan(0);
    expect(KLING_VOICES.every((v) => v.gender === 'male')).toBe(true);
  });
});

describe('defaultVoiceIdForProvider', () => {
  it('returns the kling en default for kling, any locale', () => {
    expect(defaultVoiceIdForProvider('kling', 'ru-RU', 'male')).toBe(KLING_VOICE_DEFAULTS.male);
    expect(defaultVoiceIdForProvider('kling', 'en-US', 'female')).toBe(KLING_VOICE_DEFAULTS.female);
  });

  it('returns the locale+gender HeyGen default for other providers', () => {
    expect(defaultVoiceIdForProvider('heygen', 'en-US', 'female')).toBe(
      VOICE_DEFAULTS['en-US'].female,
    );
    expect(defaultVoiceIdForProvider('noop', 'ru-RU', 'male')).toBe(VOICE_DEFAULTS['ru-RU'].male);
  });
});
