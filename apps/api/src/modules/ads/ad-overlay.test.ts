/**
 * Unit tests for the pure ad-overlay builder. Zero DB, zero paid calls.
 */
import { describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { rejectionOf } from '../../db/testing.ts';
import {
  AD_END_CARD_SECONDS,
  AdOverlayError,
  type AdOverlayTemplateInput,
  buildAdOverlay,
  effectiveClipSeconds,
  formatAmountCents,
  loadAdOverlayForProject,
} from './ad-overlay.ts';

const TEMPLATES: AdOverlayTemplateInput[] = [
  {
    kind: 'balance',
    imageUrl: 'https://cdn/x/balance.png',
    textRegion: { x: 140, y: 1420, fontSize: 84 },
  },
  {
    kind: 'paypal',
    imageUrl: 'https://cdn/x/paypal.png',
    textRegion: { x: 140, y: 1420, fontSize: 84 },
  },
];

function beats(): AdBeat[] {
  return [
    {
      idx: 1,
      timeFrom: 0,
      timeTo: 7,
      voLine: 'Line one.',
      avatarAction: 'talks',
      uiTemplate: 'none',
    },
    {
      idx: 2,
      timeFrom: 7,
      timeTo: 14,
      voLine: 'Line two.',
      avatarAction: 'shows phone',
      uiTemplate: 'balance',
    },
    {
      idx: 3,
      timeFrom: 14,
      timeTo: 21,
      voLine: 'Line three.',
      avatarAction: 'shows phone',
      uiTemplate: 'paypal',
    },
  ];
}

function brief(overrides: Record<string, unknown> = {}) {
  return {
    balanceCents: 4200,
    lengthSeconds: 59,
    endCardSlogan: 'Play. Win. Cash out.',
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    beats: beats(),
    ...overrides,
  };
}

const clips6 = [
  { script: 'Line one.', durationSeconds: 6, trimStartFrame: null, trimEndFrame: null },
  { script: 'Line two.', durationSeconds: 6, trimStartFrame: null, trimEndFrame: null },
  { script: 'Line three.', durationSeconds: 6, trimStartFrame: null, trimEndFrame: null },
];

describe('effectiveClipSeconds + formatAmountCents', () => {
  test('trim wins over duration; duration wins over fallback', () => {
    expect(
      effectiveClipSeconds({ durationSeconds: 6, trimStartFrame: 30, trimEndFrame: 120 }),
    ).toBe(3);
    expect(
      effectiveClipSeconds({ durationSeconds: 6, trimStartFrame: null, trimEndFrame: null }),
    ).toBe(6);
    expect(
      effectiveClipSeconds({ durationSeconds: null, trimStartFrame: null, trimEndFrame: null }),
    ).toBe(6.5);
  });

  test('amount formatting', () => {
    expect(formatAmountCents(4200)).toBe('$42.00');
    expect(formatAmountCents(305)).toBe('$3.05');
  });
});

describe('buildAdOverlay', () => {
  test('timeline is cumulative real durations; subtitles are per-clip scripts', () => {
    const o = buildAdOverlay({ brief: brief(), clips: clips6, templates: TEMPLATES });
    expect(o.subtitles).toEqual([
      { from: 0, to: 6, text: 'Line one.' },
      { from: 6, to: 12, text: 'Line two.' },
      { from: 12, to: 18, text: 'Line three.' },
    ]);
    expect(o.expectedDurationSeconds).toBe(59);
    expect(o.disclaimerText).toBe('Earnings are not guaranteed. Results may vary.');
  });

  test('ui overlays land on their beat window with the auto-filled amount', () => {
    const o = buildAdOverlay({ brief: brief(), clips: clips6, templates: TEMPLATES });
    expect(o.uiOverlays).toHaveLength(2);
    expect(o.uiOverlays[0]).toMatchObject({
      from: 6,
      to: 12,
      templateUrl: 'https://cdn/x/balance.png',
      amountText: '$42.00',
      region: { x: 140, y: 1420, fontSize: 84 },
    });
    expect(o.uiOverlays[1]).toMatchObject({
      from: 12,
      to: 18,
      templateUrl: 'https://cdn/x/paypal.png',
    });
  });

  test('beats are sorted by idx before the positional clip mapping', () => {
    const shuffled = [...beats()].reverse();
    const o = buildAdOverlay({
      brief: brief({ beats: shuffled }),
      clips: clips6,
      templates: TEMPLATES,
    });
    expect(o.uiOverlays[0]!.from).toBe(6); // 'balance' is beat idx=2 → second clip
  });

  test('a missing template kind silently drops that overlay', () => {
    const o = buildAdOverlay({ brief: brief(), clips: clips6, templates: [TEMPLATES[0]!] });
    expect(o.uiOverlays).toHaveLength(1);
  });

  test('end card: icon optional; slogan + fixed duration always present', () => {
    const withIcon = buildAdOverlay({
      brief: brief(),
      clips: clips6,
      templates: TEMPLATES,
      endCardIconUrl: 'https://cdn/x/icon.png',
    });
    expect(withIcon.endCard).toEqual({
      iconUrl: 'https://cdn/x/icon.png',
      slogan: 'Play. Win. Cash out.',
      durationS: AD_END_CARD_SECONDS,
    });
    const noIcon = buildAdOverlay({ brief: brief(), clips: clips6, templates: TEMPLATES });
    expect(noIcon.endCard.iconUrl).toBeUndefined();
    expect(noIcon.musicUrl).toBeUndefined();
  });

  test('music passes through when present', () => {
    const o = buildAdOverlay({
      brief: brief(),
      clips: clips6,
      templates: TEMPLATES,
      musicUrl: 'https://cdn/x/music.mp3',
    });
    expect(o.musicUrl).toBe('https://cdn/x/music.mp3');
  });

  test('trims shrink the clip windows', () => {
    const trimmed = clips6.map((c, i) =>
      i === 0 ? { ...c, trimStartFrame: 30, trimEndFrame: 150 } : c,
    );
    const o = buildAdOverlay({ brief: brief(), clips: trimmed, templates: TEMPLATES });
    expect(o.subtitles[0]).toMatchObject({ from: 0, to: 4 });
    expect(o.subtitles[1]).toMatchObject({ from: 4, to: 10 });
  });
});

describe('loadAdOverlayForProject null-duration fail-fast', () => {
  // Minimal fake db: one brief whose beats use NO ui templates, so the loader
  // never issues a second select (ui_templates) — select() is only hit once.
  const BRIEF_ROW = {
    balanceCents: 4200,
    lengthSeconds: 59,
    endCardSlogan: 'Play. Win. Cash out.',
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    beats: [
      {
        idx: 1,
        timeFrom: 0,
        timeTo: 7,
        voLine: 'Line one.',
        avatarAction: 'talks',
        uiTemplate: 'none',
      },
    ],
    endCardIconRef: null,
    musicRef: null,
  };
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([BRIEF_ROW]),
        }),
      }),
    }),
  };

  test('null provider duration and no trim → AdOverlayError (409), actionable message', async () => {
    // rejectionOf, not expect().rejects (bun:test .rejects event-loop hazard).
    const err = await rejectionOf(
      loadAdOverlayForProject(fakeDb, {
        briefId: 'brief-1',
        clips: [
          {
            id: 'clip-ok',
            script: 'Line one.',
            durationSeconds: 6,
            trimStartFrame: null,
            trimEndFrame: null,
          },
          {
            id: 'clip-nodur',
            script: 'Line two.',
            durationSeconds: null,
            trimStartFrame: null,
            trimEndFrame: null,
          },
        ],
        sign: (key) => key,
      }),
    );
    expect(err).toBeInstanceOf(AdOverlayError);
    expect((err as AdOverlayError).status).toBe(409);
    expect((err as Error).message).toContain('clip-nodur');
    expect((err as Error).message).toContain('no duration from the provider');
  });

  test('a trim (persisted or requested) covers the missing duration → no throw', async () => {
    const persisted = await loadAdOverlayForProject(fakeDb, {
      briefId: 'brief-1',
      clips: [
        {
          id: 'clip-trimmed',
          script: 'Line one.',
          durationSeconds: null,
          trimStartFrame: 30,
          trimEndFrame: 150,
        },
      ],
      sign: (key) => key,
    });
    expect(persisted!.overlay!.subtitles[0]).toMatchObject({ from: 0, to: 4 });

    const requested = await loadAdOverlayForProject(fakeDb, {
      briefId: 'brief-1',
      clips: [
        {
          id: 'clip-trimmed',
          script: 'Line one.',
          durationSeconds: null,
          trimStartFrame: null,
          trimEndFrame: null,
        },
      ],
      requestTrims: [{ startFrom: 30, endAt: 150 }],
      sign: (key) => key,
    });
    expect(requested!.overlay!.subtitles[0]).toMatchObject({ from: 0, to: 4 });
  });
});
