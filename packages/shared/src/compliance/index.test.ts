import { describe, expect, test } from 'bun:test';
import {
  type AdBeat,
  type AdBriefLintInput,
  DEFAULT_LINT_CONFIG,
  hasLintErrors,
  lintAdBrief,
} from './index.ts';

/** 9 clean beats (~116 words → ~46s estimated VO, fits 55s available). */
function cleanBeats(): AdBeat[] {
  return [
    {
      idx: 1,
      timeFrom: 0,
      timeTo: 7,
      voLine: 'Okay, I have to show you guys something real quick before my laundry is done.',
      avatarAction: 'talks to camera',
      uiTemplate: 'none',
    },
    {
      idx: 2,
      timeFrom: 7,
      timeTo: 14,
      voLine: 'I finally downloaded this app called Game Cashouts and it actually works.',
      avatarAction: 'holds phone',
      uiTemplate: 'none',
    },
    {
      idx: 3,
      timeFrom: 14,
      timeTo: 21,
      voLine: 'You just play simple little games while you wait, and it adds up over time.',
      avatarAction: 'plays on phone',
      uiTemplate: 'none',
    },
    {
      idx: 4,
      timeFrom: 21,
      timeTo: 28,
      voLine: 'Last week I cashed out for the first time and it felt unreal honestly.',
      avatarAction: 'smiles',
      uiTemplate: 'none',
    },
    {
      idx: 5,
      timeFrom: 28,
      timeTo: 35,
      voLine: 'Let me show you the balance on my screen right here, see that?',
      avatarAction: 'shows phone',
      uiTemplate: 'balance',
    },
    {
      idx: 6,
      timeFrom: 35,
      timeTo: 42,
      voLine: 'The cashout took like a day to hit my account, super smooth process.',
      avatarAction: 'talks',
      uiTemplate: 'none',
    },
    {
      idx: 7,
      timeFrom: 42,
      timeTo: 49,
      voLine: 'And here is the PayPal notification, it literally just came through.',
      avatarAction: 'shows phone',
      uiTemplate: 'paypal',
    },
    {
      idx: 8,
      timeFrom: 49,
      timeTo: 55,
      voLine: 'If you want to try it, the download is free and takes ten seconds.',
      avatarAction: 'points down',
      uiTemplate: 'none',
    },
    {
      idx: 9,
      timeFrom: 55,
      timeTo: 59,
      voLine: 'Seriously, just check it out and thank me later, okay?',
      avatarAction: 'waves',
      uiTemplate: 'none',
    },
  ];
}

function cleanBrief(overrides: Partial<AdBriefLintInput> = {}): AdBriefLintInput {
  return {
    platform: 'applovin',
    balanceCents: 4200,
    lengthSeconds: 59,
    musicRef: 'music/track.mp3',
    beats: cleanBeats(),
    ...overrides,
  };
}

describe('lintAdBrief', () => {
  test('clean brief → no violations at all', () => {
    expect(lintAdBrief(cleanBrief())).toEqual([]);
  });

  test('banned phrase → error with beatIdx', () => {
    const beats = cleanBeats();
    beats[1]!.voLine = 'It is basically easy money while you wait.';
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(
      v.some((x) => x.rule === 'banned_phrase' && x.severity === 'error' && x.beatIdx === 2),
    ).toBe(true);
    expect(hasLintErrors(v)).toBe(true);
  });

  test('addicting → banned via "addict" substring (gambling context)', () => {
    const beats = cleanBeats();
    beats[2]!.voLine = 'This game is so addicting, I play it all day.';
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'banned_phrase' && x.beatIdx === 3)).toBe(true);
  });

  test('amount tied to a time promise → overpromise error', () => {
    const beats = cleanBeats();
    beats[3]!.voLine = 'I made forty bucks, like $40 in 20 minutes, no joke.';
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'overpromise_amount_time' && x.beatIdx === 4)).toBe(true);
  });

  test('two amounts in one line → comparison error', () => {
    const beats = cleanBeats();
    beats[4]!.voLine = 'I got $24 yesterday and $18 the day before that.';
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'amount_comparison' && x.beatIdx === 5)).toBe(true);
  });

  test('applovin balance limit: $50 ok, $50.01 error', () => {
    expect(lintAdBrief(cleanBrief({ balanceCents: 5000 }))).toEqual([]);
    const v = lintAdBrief(cleanBrief({ balanceCents: 5001 }));
    expect(v.some((x) => x.rule === 'balance_limit' && x.severity === 'error')).toBe(true);
  });

  test('google balance limit: $3–$10 strict, boundaries ok', () => {
    expect(lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 300 }))).toEqual([]);
    expect(lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 1000 }))).toEqual([]);
    expect(
      lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 299 })).some(
        (x) => x.rule === 'balance_limit',
      ),
    ).toBe(true);
    expect(
      lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 1001 })).some(
        (x) => x.rule === 'balance_limit',
      ),
    ).toBe(true);
  });

  test('money mention inside first 3s → error; after 3s → fine', () => {
    const beats = cleanBeats();
    beats[0]!.voLine = 'I just got paid and I have to show you something.';
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'first_seconds_money' && x.beatIdx === 1)).toBe(true);
    // Same line after the 3s window → no violation.
    const late = cleanBeats();
    late[1]!.voLine = 'I just got paid and I have to show you something.';
    expect(lintAdBrief(cleanBrief({ beats: late }))).toEqual([]);
  });

  test('beat with timeFrom >= timeTo → timing error', () => {
    const beats = cleanBeats();
    beats[0]!.timeTo = 0;
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'beat_timing' && x.beatIdx === 1)).toBe(true);
  });

  test('ui template not allowed on platform (custom config) → error', () => {
    const config = {
      ...DEFAULT_LINT_CONFIG,
      platformUiTemplates: {
        ...DEFAULT_LINT_CONFIG.platformUiTemplates,
        google: ['none', 'paypal'] as const,
      },
    };
    const beats = cleanBeats(); // beat 5 uses 'balance'
    const v = lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 500, beats }), config);
    expect(v.some((x) => x.rule === 'ui_template_platform' && x.beatIdx === 5)).toBe(true);
  });

  test('VO too long for the slot → error', () => {
    const beats = cleanBeats().map((b) => ({ ...b, voLine: Array(30).fill('word').join(' ') }));
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'vo_length' && x.severity === 'error')).toBe(true);
  });

  test('VO too short → warning (not an error)', () => {
    const beats: AdBeat[] = [
      {
        idx: 1,
        timeFrom: 0,
        timeTo: 30,
        voLine: 'Hi there friends.',
        avatarAction: 'x',
        uiTemplate: 'none',
      },
      {
        idx: 2,
        timeFrom: 30,
        timeTo: 59,
        voLine: 'Download it now.',
        avatarAction: 'x',
        uiTemplate: 'none',
      },
    ];
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'vo_length' && x.severity === 'warning')).toBe(true);
    expect(hasLintErrors(v)).toBe(false);
  });

  test('missing music → warning only', () => {
    const v = lintAdBrief(cleanBrief({ musicRef: null }));
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ rule: 'music_missing', severity: 'warning' });
    // Warning stays global (no beatIdx) so the web editor renders it in the banner, not a beat row.
    expect(v[0]!.beatIdx).toBeUndefined();
    expect(hasLintErrors(v)).toBe(false);
  });
});
