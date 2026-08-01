# GCO Ad-Mode — План 1: Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Backend GCO ad-режима: библиотека аватаров, adBriefs с compliance-линтом, старт V1/V2 (2 проекта × N клипов из VO-таблицы), проводка resolution/aspectRatio в animation-submit.

**Architecture:** Ad-режим поверх существующего Project (спека: `docs/superpowers/specs/2026-08-01-gco-ad-mode-design.md`). Новый модуль `apps/api/src/modules/ads/` (schema/service/repository/production/routes по конвенции модулей), чистый детерминированный линт в `packages/shared/src/compliance/`, проекты V1/V2 создаются сразу в статусе `composing` и анимируются существующим `enqueueAnimation`. FSM, `applyJobResult`, job runner, кредиты не меняются.

**Tech Stack:** Bun, Elysia (+TypeBox), Drizzle + PostgreSQL, `@coji/shared`, bun:test, biome.

**Декомпозиция спеки:** это план 1 из 3. План 2 (render-оверлеи: субтитры/тикер/музыка/end card/UI-шаблоны + тех. QC + превью в редакторе) и план 3 (web UI: форма брифа, библиотека аватаров) — отдельные документы, пишутся после завершения предыдущего.

## Global Constraints

- Тесты: **bun:test** (НЕ vitest). DB-тесты — `*.db.test.ts` с `describe.skipIf(!hasTestDb())`, хелперы из `apps/api/src/db/testing.ts`.
- **Ноль платных вызовов в CI**: только Noop-провайдеры / in-memory фейки.
- **Eden type spine**: literal `.use()` chain в `apps/api/src/app.ts` не сворачивать; `export type App = typeof app` не трогать.
- TypeBox-схема — single source для routes; литеральные union-списки явно (не `.map()`) + `satisfies` + runtime drift-guard (паттерн `apps/api/src/modules/projects/schema.ts`).
- Доменные ошибки — классы с `readonly status: number`; routes мапят через `.onError` по `.status` (паттерн `projects/routes.ts`).
- Каждый route: `requireAuth` + ownership (`assertOwner`; чужой ресурс → 404, не 403).
- Деньги — integer **центы** (`balanceCents`).
- Все provider-job-driven изменения состояния — только через `applyJobResult` (этот план его не касается).
- Cap битов: **20** (= `MAX_CLIPS_PER_PROJECT` из `apps/api/src/modules/projects/schema.ts`).
- Commit-сообщения plain, без AI-атрибуции. Коммитим ТОЛЬКО файлы задачи.

## File Structure

**Create:**
- `packages/shared/src/compliance/index.ts` — константы (AD_PLATFORMS, AVATAR_STATUSES, AD_BRIEF_STATUSES, UI_TEMPLATE_KINDS), типы (AdBeat, LintViolation, AdBriefLintInput, LintConfig), `lintAdBrief`, `hasLintErrors`, `DEFAULT_LINT_CONFIG`.
- `packages/shared/src/compliance/index.test.ts` — unit-тесты линта.
- `apps/api/src/modules/ads/schema.ts` — TypeBox контракты + drift-guards.
- `apps/api/src/modules/ads/schema.test.ts` — drift-guard тест.
- `apps/api/src/modules/ads/service.ts` — `createAdsService` (брифы + линт, аватары, start-валидация), порты `AdsRepository` / `AdProductionPort` / `PhotoStore`, доменные ошибки.
- `apps/api/src/modules/ads/service.test.ts` — unit-тесты сервиса (in-memory repo + fake production).
- `apps/api/src/modules/ads/repository.ts` — Drizzle repo + in-memory fake.
- `apps/api/src/modules/ads/ads-repository.db.test.ts` — gated round-trip.
- `apps/api/src/modules/ads/production.ts` — `createDbAdProduction.startVersions` (создание V1/V2 проектов + enqueueAnimation).
- `apps/api/src/modules/ads/production.db.test.ts` — gated end-to-end старт (Noop providers).
- `apps/api/src/modules/ads/photo-store.ts` — `createStoragePhotoStore` (StorageProvider.put).
- `apps/api/src/modules/ads/routes.ts` — `adsRoutes` (prefix `/ads`).
- `apps/api/src/modules/ads/ads-routes.test.ts` — HTTP acceptance (zero DB).
- `apps/api/src/modules/jobs/runner-animation-submit.test.ts` — unit-тест проводки resolution/aspectRatio.

**Modify:**
- `packages/shared/package.json` — export subpath `./compliance`.
- `apps/api/src/db/tables.ts` — таблицы `avatars`, `ad_briefs`; projects += `adBriefId`/`versionLabel`/`avatarId`; inferred types.
- `apps/api/src/db/testing.ts` — `truncateAll` += новые таблицы.
- `apps/api/drizzle/0010_*.sql` (+meta) — сгенерированная миграция.
- `apps/api/src/app.ts` — wiring adsService + `.use(adsRoutes(...))` + openapi tag.
- `apps/api/src/modules/projects/animation-stage.ts` — payload += resolution/aspectRatio (3 места).
- `apps/api/src/modules/jobs/runner.ts` — submit() получает resolution/aspectRatio из payload.

---

### Task 1: Shared compliance lint (`@coji/shared/compliance`)

**Files:**
- Create: `packages/shared/src/compliance/index.ts`
- Test: `packages/shared/src/compliance/index.test.ts`
- Modify: `packages/shared/package.json` (exports)

**Interfaces:**
- Consumes: ничего (чистый модуль, ноль зависимостей).
- Produces (на это rely later tasks):
  - `AD_PLATFORMS`, `AVATAR_STATUSES`, `AD_BRIEF_STATUSES`, `UI_TEMPLATE_KINDS` (`as const` lists)
  - `AdPlatform`, `AvatarStatus`, `AdBriefStatus`, `UiTemplateKind`, `AdBeat`, `LintViolation`, `AdBriefLintInput`, `LintConfig`
  - `DEFAULT_LINT_CONFIG: LintConfig`
  - `lintAdBrief(input: AdBriefLintInput, config?: LintConfig): LintViolation[]`
  - `hasLintErrors(violations: LintViolation[]): boolean`

- [ ] **Step 1: Write the failing test**

`packages/shared/src/compliance/index.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_LINT_CONFIG,
  type AdBeat,
  type AdBriefLintInput,
  hasLintErrors,
  lintAdBrief,
} from './index.ts';

/** 9 clean beats (~116 words → ~46s estimated VO, fits 55s available). */
function cleanBeats(): AdBeat[] {
  return [
    { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Okay, I have to show you guys something real quick before my laundry is done.', avatarAction: 'talks to camera', uiTemplate: 'none' },
    { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'I finally downloaded this app called Game Cashouts and it actually works.', avatarAction: 'holds phone', uiTemplate: 'none' },
    { idx: 3, timeFrom: 14, timeTo: 21, voLine: 'You just play simple little games while you wait, and it adds up over time.', avatarAction: 'plays on phone', uiTemplate: 'none' },
    { idx: 4, timeFrom: 21, timeTo: 28, voLine: 'Last week I cashed out for the first time and it felt unreal honestly.', avatarAction: 'smiles', uiTemplate: 'none' },
    { idx: 5, timeFrom: 28, timeTo: 35, voLine: 'Let me show you the balance on my screen right here, see that?', avatarAction: 'shows phone', uiTemplate: 'balance' },
    { idx: 6, timeFrom: 35, timeTo: 42, voLine: 'The cashout took like a day to hit my account, super smooth process.', avatarAction: 'talks', uiTemplate: 'none' },
    { idx: 7, timeFrom: 42, timeTo: 49, voLine: 'And here is the PayPal notification, it literally just came through.', avatarAction: 'shows phone', uiTemplate: 'paypal' },
    { idx: 8, timeFrom: 49, timeTo: 55, voLine: 'If you want to try it, the download is free and takes ten seconds.', avatarAction: 'points down', uiTemplate: 'none' },
    { idx: 9, timeFrom: 55, timeTo: 59, voLine: 'Seriously, just check it out and thank me later, okay?', avatarAction: 'waves', uiTemplate: 'none' },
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
    expect(v.some((x) => x.rule === 'banned_phrase' && x.severity === 'error' && x.beatIdx === 2)).toBe(true);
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
    expect(lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 299 })).some((x) => x.rule === 'balance_limit')).toBe(true);
    expect(lintAdBrief(cleanBrief({ platform: 'google', balanceCents: 1001 })).some((x) => x.rule === 'balance_limit')).toBe(true);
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
      platformUiTemplates: { ...DEFAULT_LINT_CONFIG.platformUiTemplates, google: ['none', 'paypal'] as const },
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
      { idx: 1, timeFrom: 0, timeTo: 30, voLine: 'Hi there friends.', avatarAction: 'x', uiTemplate: 'none' },
      { idx: 2, timeFrom: 30, timeTo: 59, voLine: 'Download it now.', avatarAction: 'x', uiTemplate: 'none' },
    ];
    const v = lintAdBrief(cleanBrief({ beats }));
    expect(v.some((x) => x.rule === 'vo_length' && x.severity === 'warning')).toBe(true);
    expect(hasLintErrors(v)).toBe(false);
  });

  test('missing music → warning only', () => {
    const v = lintAdBrief(cleanBrief({ musicRef: null }));
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ rule: 'music_missing', severity: 'warning' });
    expect(hasLintErrors(v)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/shared/src/compliance/index.test.ts`
Expected: FAIL — `Cannot find module "./index.ts"` (file does not exist yet).

- [ ] **Step 3: Write minimal implementation**

`packages/shared/src/compliance/index.ts`:

```ts
/**
 * GCO ad-brief compliance lint (deterministic, zero external calls — NOT a
 * provider seam). Rules come from the GCO factbase (platform ad policies):
 * banned/misleading phrases, per-platform balance limits, the "no money in the
 * first 3 seconds" rule, whitelisted UI templates per platform, and a VO-length
 * sanity estimate. Everything is config-driven so the ruleset can be tuned
 * without touching the checks. Errors block production (brief → lint_failed);
 * warnings are informational.
 */

export const AD_PLATFORMS = ['applovin', 'google'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const UI_TEMPLATE_KINDS = ['none', 'balance', 'paypal'] as const;
export type UiTemplateKind = (typeof UI_TEMPLATE_KINDS)[number];

export const AVATAR_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type AvatarStatus = (typeof AVATAR_STATUSES)[number];

export const AD_BRIEF_STATUSES = [
  'draft',
  'lint_failed',
  'ready',
  'in_production',
  'done',
] as const;
export type AdBriefStatus = (typeof AD_BRIEF_STATUSES)[number];

/** One VO-table row from the brief (the narrated beat + its overlay choice). */
export interface AdBeat {
  idx: number;
  timeFrom: number;
  timeTo: number;
  voLine: string;
  avatarAction: string;
  uiTemplate: UiTemplateKind;
}

/** The brief fields the lint needs (storage-agnostic). */
export interface AdBriefLintInput {
  platform: AdPlatform;
  balanceCents: number;
  lengthSeconds: number;
  musicRef?: string | null;
  beats: AdBeat[];
}

export interface LintViolation {
  rule: string;
  severity: 'error' | 'warning';
  beatIdx?: number;
  message: string;
}

export interface LintConfig {
  bannedPhrases: readonly string[];
  balanceLimits: Record<AdPlatform, { minCents: number; maxCents: number }>;
  firstSecondsNoMoney: number;
  moneyPattern: RegExp;
  platformUiTemplates: Record<AdPlatform, readonly UiTemplateKind[]>;
  wordsPerSecond: number;
  endCardSeconds: number;
  minVoFillRatio: number;
}

export const DEFAULT_LINT_CONFIG: LintConfig = {
  // Factbase §5: misleading/gambling/shaming vocabulary. 'addict' is a
  // substring root (catches addicting/addiction/addictive).
  bannedPhrases: [
    'easy money',
    'get rich',
    'real cash',
    "i'm broke",
    'im broke',
    'addict',
    'need extra cash',
    "can't afford",
    'cant afford',
    'guaranteed',
  ],
  // Factbase §5: Applovin up to $50; Google UAC strictly $3–$10.
  balanceLimits: {
    applovin: { minCents: 0, maxCents: 5000 },
    google: { minCents: 300, maxCents: 1000 },
  },
  firstSecondsNoMoney: 3,
  moneyPattern: /(\$|€|£|\bcash\b|\bmoney\b|\bbalance\b|\bpaid\b|\bpaypal\b)/i,
  // Both platforms currently allow the same whitelisted kinds (balance + PayPal
  // UI); kept per-platform so a future kind can be restricted without code changes.
  platformUiTemplates: {
    applovin: UI_TEMPLATE_KINDS,
    google: ['none', 'balance', 'paypal'],
  },
  wordsPerSecond: 2.5,
  endCardSeconds: 4,
  minVoFillRatio: 0.5,
};

/** "I'll make $40 in 20 minutes" — amount bound to a time promise (misleading). */
const AMOUNT_TIME_PATTERNS = [
  /\$\s?\d[\d.,]*[^.!?\n]*\b(?:in|within|after)\s+\d+\s*(?:minutes?|hours?|days?|weeks?)\b/i,
  /\b(?:in|within|after)\s+\d+\s*(?:minutes?|hours?|days?|weeks?)\b[^.!?\n]*\$\s?\d/i,
];

/** "$24 yesterday, $18 the day before" — comparing amounts (overpromising). */
const AMOUNT_PATTERN = /\$\s?\d+(?:[.,]\d+)?/g;

export function lintAdBrief(
  input: AdBriefLintInput,
  config: LintConfig = DEFAULT_LINT_CONFIG,
): LintViolation[] {
  const violations: LintViolation[] = [];
  const { platform, balanceCents, lengthSeconds, musicRef, beats } = input;

  const limits = config.balanceLimits[platform];
  if (balanceCents < limits.minCents || balanceCents > limits.maxCents) {
    violations.push({
      rule: 'balance_limit',
      severity: 'error',
      message: `Balance $${(balanceCents / 100).toFixed(2)} is outside the ${platform} limit ($${(limits.minCents / 100).toFixed(2)}–$${(limits.maxCents / 100).toFixed(2)})`,
    });
  }

  let totalWords = 0;
  for (const beat of beats) {
    const line = beat.voLine;
    const lower = line.toLowerCase();
    totalWords += line.trim().split(/\s+/).filter(Boolean).length;

    if (beat.timeFrom >= beat.timeTo) {
      violations.push({
        rule: 'beat_timing',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: timeFrom (${beat.timeFrom}) must be < timeTo (${beat.timeTo})`,
      });
    }

    for (const phrase of config.bannedPhrases) {
      if (lower.includes(phrase)) {
        violations.push({
          rule: 'banned_phrase',
          severity: 'error',
          beatIdx: beat.idx,
          message: `Beat ${beat.idx}: banned phrase "${phrase}"`,
        });
      }
    }

    for (const re of AMOUNT_TIME_PATTERNS) {
      if (re.test(line)) {
        violations.push({
          rule: 'overpromise_amount_time',
          severity: 'error',
          beatIdx: beat.idx,
          message: `Beat ${beat.idx}: an earning amount tied to a time promise (misleading)`,
        });
        break;
      }
    }

    const amounts = line.match(AMOUNT_PATTERN);
    if (amounts && amounts.length >= 2) {
      violations.push({
        rule: 'amount_comparison',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: compares ${amounts.length} amounts (overpromising)`,
      });
    }

    if (beat.timeFrom < config.firstSecondsNoMoney && config.moneyPattern.test(line)) {
      violations.push({
        rule: 'first_seconds_money',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: no money/balance mentions in the first ${config.firstSecondsNoMoney}s`,
      });
    }

    if (!config.platformUiTemplates[platform].includes(beat.uiTemplate)) {
      violations.push({
        rule: 'ui_template_platform',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: uiTemplate '${beat.uiTemplate}' is not allowed on ${platform}`,
      });
    }
  }

  const available = lengthSeconds - config.endCardSeconds;
  const estimated = totalWords / config.wordsPerSecond;
  if (estimated > available) {
    violations.push({
      rule: 'vo_length',
      severity: 'error',
      message: `VO is ~${estimated.toFixed(0)}s but only ~${available}s is available (${lengthSeconds}s minus the ${config.endCardSeconds}s end card)`,
    });
  } else if (estimated < available * config.minVoFillRatio) {
    violations.push({
      rule: 'vo_length',
      severity: 'warning',
      message: `VO is ~${estimated.toFixed(0)}s of ~${available}s available — the video will feel empty`,
    });
  }

  if (!musicRef) {
    violations.push({
      rule: 'music_missing',
      severity: 'warning',
      message: 'No background music track set',
    });
  }

  return violations;
}

/** True when at least one violation is blocking (severity 'error'). */
export function hasLintErrors(violations: LintViolation[]): boolean {
  return violations.some((v) => v.severity === 'error');
}
```

- [ ] **Step 4: Add the export subpath**

`packages/shared/package.json` — в блок `exports` добавить строку (после `"./style"`):

```json
    "./style": "./src/style/presets.ts",
    "./compliance": "./src/compliance/index.ts"
```

- [ ] **Step 5: Run tests + typecheck**

Run: `bun test packages/shared/src/compliance/index.test.ts`
Expected: PASS (13 tests).
Run: `bun run --filter '@coji/shared' typecheck`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/compliance/ packages/shared/package.json
git commit -m "feat(shared): GCO ad-brief compliance lint"
```

---

### Task 2: DB tables `avatars` / `ad_briefs` + projects columns + migration

**Files:**
- Modify: `apps/api/src/db/tables.ts`
- Modify: `apps/api/src/db/testing.ts` (truncateAll)
- Create: `apps/api/drizzle/0010_*.sql` + `apps/api/drizzle/meta/*` (generated)

**Interfaces:**
- Consumes: Task 1 constants/types (`AD_PLATFORMS`, `AVATAR_STATUSES`, `AD_BRIEF_STATUSES`, `AdBeat`, `LintViolation`).
- Produces: drizzle tables `avatars`, `adBriefs`; `projects.adBriefId / versionLabel / avatarId`; types `Avatar`, `NewAvatar`, `AdBrief`, `NewAdBrief`.

- [ ] **Step 1: Extend tables.ts**

В `apps/api/src/db/tables.ts`:

1) Импорт в начале (рядом с существующим `@coji/shared` импортом):

```ts
import {
  AD_BRIEF_STATUSES,
  AD_PLATFORMS,
  AVATAR_STATUSES,
  type AdBeat,
  type LintViolation,
} from '@coji/shared/compliance';
```

2) Enums (после `ledgerKindEnum`):

```ts
/** GCO ad platform (factbase: Applovin | Google UAC). */
export const adPlatformEnum = pgEnum('ad_platform', AD_PLATFORMS);

/** Avatar library lifecycle — only `approved` avatars can enter a brief. */
export const avatarStatusEnum = pgEnum('avatar_status', AVATAR_STATUSES);

/** Ad-brief lifecycle (lint gates production). */
export const adBriefStatusEnum = pgEnum('ad_brief_status', AD_BRIEF_STATUSES);
```

3) Таблицы (после `creditLedger`, перед Relations):

```ts
/**
 * Avatar library (GCO ad-mode): an approved persona = reference photo + a
 * LOCKED voiceId (fixes the "accent switches between clips" defect class).
 * `pending` → human approves/rejects (this is where celebrity lookalikes are
 * caught); `rejected` cannot be picked into a new brief.
 */
export const avatars = pgTable(
  'avatars',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    /** Reference photo — the object-storage KEY (becomes the project's single frame). */
    imageRef: text('image_ref').notNull(),
    voiceId: text('voice_id').notNull(),
    locale: text('locale').default('en-US').notNull(),
    gender: text('gender').default('female').notNull(),
    status: avatarStatusEnum('status').default('pending').notNull(),
    ...timestamps,
  },
  (table) => [index('avatars_user_id_idx').on(table.userId)],
);

/**
 * A GCO ad task (the brief). `beats` is the VO table (N rows, factbase: 9);
 * `timeFrom`/`timeTo` are TARGETS for lint + UI — the real timeline is built
 * from provider clip durations. One brief fans out to two projects (V1/V2).
 */
export const adBriefs = pgTable(
  'ad_briefs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    platform: adPlatformEnum('platform').notNull(),
    balanceCents: integer('balance_cents').notNull(),
    lengthSeconds: integer('length_seconds').default(59).notNull(),
    endCardSlogan: text('end_card_slogan').notNull(),
    endCardIconRef: text('end_card_icon_ref'),
    musicRef: text('music_ref'),
    disclaimerText: text('disclaimer_text')
      .default('Earnings are not guaranteed. Results may vary.')
      .notNull(),
    beats: jsonb('beats').$type<AdBeat[]>().notNull(),
    lintViolations: jsonb('lint_violations').$type<LintViolation[]>(),
    status: adBriefStatusEnum('status').default('draft').notNull(),
    avatarV1Id: uuid('avatar_v1_id').references(() => avatars.id, { onDelete: 'set null' }),
    avatarV2Id: uuid('avatar_v2_id').references(() => avatars.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (table) => [index('ad_briefs_user_id_idx').on(table.userId)],
);
```

4) В таблице `projects` — новые колонки (после `autoTrimmed`, перед `...timestamps`):

```ts
    // GCO ad-mode (all NULL for regular UGC projects — behaviour unchanged).
    adBriefId: uuid('ad_brief_id').references(() => adBriefs.id, { onDelete: 'set null' }),
    versionLabel: text('version_label'),
    avatarId: uuid('avatar_id').references(() => avatars.id, { onDelete: 'set null' }),
```

и в callback индексов `projects` добавить:

```ts
    index('projects_ad_brief_id_idx').on(table.adBriefId),
```

5) Inferred types (в конце, рядом с остальными):

```ts
export type Avatar = typeof avatars.$inferSelect;
export type NewAvatar = typeof avatars.$inferInsert;
export type AdBrief = typeof adBriefs.$inferSelect;
export type NewAdBrief = typeof adBriefs.$inferInsert;
```

- [ ] **Step 2: truncateAll**

`apps/api/src/db/testing.ts` — заменить строку TRUNCATE:

```ts
  await client`TRUNCATE TABLE credit_ledger, provider_jobs, renders, clips, frames, stage_prices, projects, ad_briefs, avatars RESTART IDENTITY CASCADE`;
```

- [ ] **Step 3: Generate the migration + typecheck**

Run: `cd apps/api && bun run db:generate`
Expected: создан `apps/api/drizzle/0010_<random_name>.sql` (+ meta snapshot) с `CREATE TABLE avatars`, `CREATE TABLE ad_briefs`, `ALTER TABLE projects ADD COLUMN …`.
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/db/tables.ts apps/api/src/db/testing.ts apps/api/drizzle/
git commit -m "feat(api): avatars + ad_briefs tables, ad-mode project columns"
```

---

### Task 3: Ads module TypeBox schema + drift guards

**Files:**
- Create: `apps/api/src/modules/ads/schema.ts`
- Test: `apps/api/src/modules/ads/schema.test.ts`

**Interfaces:**
- Consumes: Task 1 constants.
- Produces (для tasks 5–7): `AdBeatSchema`, `LintViolationSchema`, `AdPlatformSchema`, `AdBriefStatusSchema`, `AvatarStatusSchema`, `UiTemplateKindSchema`, `CreateAdBriefBodySchema`, `UpdateAdBriefBodySchema`, `AdBriefSchema`, `AdBriefListSchema`, `CreateAvatarBodySchema`, `AvatarSchema`, `AvatarListSchema`, `AvatarPhotoResponseSchema`, `StartVersionsBodySchema`, `StartVersionsResponseSchema`, `MAX_AD_BEATS` + DTO-типы (`AdBriefDto`, `AvatarDto`, …).

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/schema.test.ts`:

```ts
/**
 * Drift-guard: the explicit literal lists in ./schema.ts must stay identical to
 * the @coji/shared/compliance sources of truth (module import itself throws on
 * drift — these assertions make the intent explicit).
 */
import { describe, expect, test } from 'bun:test';
import {
  AD_BRIEF_STATUSES,
  AD_PLATFORMS,
  AVATAR_STATUSES,
  UI_TEMPLATE_KINDS,
} from '@coji/shared/compliance';
import { Value } from '@sinclair/typebox/value';
import {
  AdBriefSchema,
  CreateAdBriefBodySchema,
  CreateAvatarBodySchema,
  MAX_AD_BEATS,
  StartVersionsBodySchema,
} from './schema.ts';

describe('ads schema drift guards', () => {
  test('shared constant lists are the expected sizes', () => {
    expect(AD_PLATFORMS).toEqual(['applovin', 'google']);
    expect(AVATAR_STATUSES).toEqual(['pending', 'approved', 'rejected']);
    expect(AD_BRIEF_STATUSES).toEqual(['draft', 'lint_failed', 'ready', 'in_production', 'done']);
    expect(UI_TEMPLATE_KINDS).toEqual(['none', 'balance', 'paypal']);
  });

  test('MAX_AD_BEATS matches the composer clip cap (20)', () => {
    expect(MAX_AD_BEATS).toBe(20);
  });
});

describe('ads schema validation', () => {
  const beat = {
    idx: 1,
    timeFrom: 0,
    timeTo: 7,
    voLine: 'Okay, listen up.',
    avatarAction: 'talks',
    uiTemplate: 'none',
  };

  test('CreateAdBriefBodySchema accepts a valid brief', () => {
    const body = {
      title: 'GCO Delivery 1 - Big Secret',
      platform: 'google',
      balanceCents: 840,
      endCardSlogan: 'Play. Win. Cash out.',
      beats: [beat],
    };
    expect(Value.Check(CreateAdBriefBodySchema, body)).toBe(true);
  });

  test('CreateAdBriefBodySchema rejects empty beats / bad platform / bad template', () => {
    const base = { title: 't', platform: 'google', balanceCents: 500, endCardSlogan: 's' };
    expect(Value.Check(CreateAdBriefBodySchema, { ...base, beats: [] })).toBe(false);
    expect(Value.Check(CreateAdBriefBodySchema, { ...base, platform: 'tiktok', beats: [beat] })).toBe(false);
    expect(
      Value.Check(CreateAdBriefBodySchema, {
        ...base,
        beats: [{ ...beat, uiTemplate: 'coins' }],
      }),
    ).toBe(false);
  });

  test('StartVersionsBodySchema requires two uuids', () => {
    expect(
      Value.Check(StartVersionsBodySchema, {
        avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      }),
    ).toBe(true);
    expect(Value.Check(StartVersionsBodySchema, { avatarV1Id: 'x', avatarV2Id: 'y' })).toBe(false);
  });

  test('CreateAvatarBodySchema requires name/imageRef/voiceId', () => {
    expect(
      Value.Check(CreateAvatarBodySchema, { name: 'Nassir', imageRef: 'avatars/1', voiceId: 'v1' }),
    ).toBe(true);
    expect(Value.Check(CreateAvatarBodySchema, { name: 'Nassir' })).toBe(false);
  });

  test('AdBriefSchema accepts the DTO shape the service returns', () => {
    const dto = {
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      userId: 'u1',
      title: 't',
      platform: 'applovin',
      balanceCents: 4200,
      lengthSeconds: 59,
      endCardSlogan: 's',
      endCardIconRef: null,
      musicRef: null,
      disclaimerText: 'Earnings are not guaranteed. Results may vary.',
      beats: [beat],
      lintViolations: null,
      status: 'draft',
      avatarV1Id: null,
      avatarV2Id: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    expect(Value.Check(AdBriefSchema, dto)).toBe(true);
  });
});
```

(`@sinclair/typebox` — прямая зависимость `@coji/api`; паттерн `Value.Check` уже используется в `modules/projects/schema.test.ts`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/schema.test.ts`
Expected: FAIL — `Cannot find module "./schema.ts"`.

- [ ] **Step 3: Write the implementation**

`apps/api/src/modules/ads/schema.ts`:

```ts
/**
 * TypeBox schemas for the GCO ads module (ad-mode).
 *
 * Single source of truth for route validation + OpenAPI. Literal unions are
 * spelled out explicitly (Elysia loses literals through .map()) and locked to
 * the @coji/shared/compliance value lists via `satisfies` + a runtime drift
 * guard — same pattern as modules/projects/schema.ts.
 */
import {
  AD_BRIEF_STATUSES,
  AD_PLATFORMS,
  AVATAR_STATUSES,
  UI_TEMPLATE_KINDS,
} from '@coji/shared/compliance';
import { type Static, t } from 'elysia';

const AD_PLATFORM_LITERALS = [
  'applovin',
  'google',
] as const satisfies readonly (typeof AD_PLATFORMS)[number][];

const AVATAR_STATUS_LITERALS = [
  'pending',
  'approved',
  'rejected',
] as const satisfies readonly (typeof AVATAR_STATUSES)[number][];

const AD_BRIEF_STATUS_LITERALS = [
  'draft',
  'lint_failed',
  'ready',
  'in_production',
  'done',
] as const satisfies readonly (typeof AD_BRIEF_STATUSES)[number][];

const UI_TEMPLATE_LITERALS = [
  'none',
  'balance',
  'paypal',
] as const satisfies readonly (typeof UI_TEMPLATE_KINDS)[number][];

for (const [name, literals, source] of [
  ['AdPlatform', AD_PLATFORM_LITERALS, AD_PLATFORMS],
  ['AvatarStatus', AVATAR_STATUS_LITERALS, AVATAR_STATUSES],
  ['AdBriefStatus', AD_BRIEF_STATUS_LITERALS, AD_BRIEF_STATUSES],
  ['UiTemplateKind', UI_TEMPLATE_LITERALS, UI_TEMPLATE_KINDS],
] as const) {
  if (literals.length !== source.length || !literals.every((v, i) => v === source[i])) {
    throw new Error(`${name} literals drifted from @coji/shared/compliance`);
  }
}

export const AdPlatformSchema = t.Union([t.Literal('applovin'), t.Literal('google')]);
export const AvatarStatusSchema = t.Union([
  t.Literal('pending'),
  t.Literal('approved'),
  t.Literal('rejected'),
]);
export const AdBriefStatusSchema = t.Union([
  t.Literal('draft'),
  t.Literal('lint_failed'),
  t.Literal('ready'),
  t.Literal('in_production'),
  t.Literal('done'),
]);
export const UiTemplateKindSchema = t.Union([
  t.Literal('none'),
  t.Literal('balance'),
  t.Literal('paypal'),
]);

/** Beats cap — mirrors MAX_CLIPS_PER_PROJECT (a brief becomes the clip list). */
export const MAX_AD_BEATS = 20;

export const AdBeatSchema = t.Object({
  idx: t.Integer({ minimum: 1 }),
  timeFrom: t.Number({ minimum: 0 }),
  timeTo: t.Number({ minimum: 0 }),
  voLine: t.String({ minLength: 1 }),
  avatarAction: t.String(),
  uiTemplate: UiTemplateKindSchema,
});
export type AdBeatDto = Static<typeof AdBeatSchema>;

export const LintViolationSchema = t.Object({
  rule: t.String(),
  severity: t.Union([t.Literal('error'), t.Literal('warning')]),
  beatIdx: t.Optional(t.Integer()),
  message: t.String(),
});
export type LintViolationDto = Static<typeof LintViolationSchema>;

// --- Briefs ----------------------------------------------------------------

export const CreateAdBriefBodySchema = t.Object({
  title: t.String({ minLength: 1 }),
  platform: AdPlatformSchema,
  balanceCents: t.Integer({ minimum: 0 }),
  lengthSeconds: t.Optional(t.Integer({ minimum: 10, maximum: 120 })),
  endCardSlogan: t.String({ minLength: 1 }),
  endCardIconRef: t.Optional(t.Union([t.String(), t.Null()])),
  musicRef: t.Optional(t.Union([t.String(), t.Null()])),
  disclaimerText: t.Optional(t.String({ minLength: 1 })),
  beats: t.Array(AdBeatSchema, { minItems: 1, maxItems: MAX_AD_BEATS }),
});
export type CreateAdBriefBodyDto = Static<typeof CreateAdBriefBodySchema>;

export const UpdateAdBriefBodySchema = t.Partial(CreateAdBriefBodySchema);
export type UpdateAdBriefBodyDto = Static<typeof UpdateAdBriefBodySchema>;

export const AdBriefSchema = t.Object({
  id: t.String({ format: 'uuid' }),
  userId: t.String(),
  title: t.String(),
  platform: AdPlatformSchema,
  balanceCents: t.Integer(),
  lengthSeconds: t.Integer(),
  endCardSlogan: t.String(),
  endCardIconRef: t.Union([t.String(), t.Null()]),
  musicRef: t.Union([t.String(), t.Null()]),
  disclaimerText: t.String(),
  beats: t.Array(AdBeatSchema),
  lintViolations: t.Union([t.Array(LintViolationSchema), t.Null()]),
  status: AdBriefStatusSchema,
  avatarV1Id: t.Union([t.String({ format: 'uuid' }), t.Null()]),
  avatarV2Id: t.Union([t.String({ format: 'uuid' }), t.Null()]),
  createdAt: t.String({ format: 'date-time' }),
  updatedAt: t.String({ format: 'date-time' }),
});
export type AdBriefDto = Static<typeof AdBriefSchema>;

export const AdBriefListSchema = t.Array(AdBriefSchema);

export const StartVersionsBodySchema = t.Object({
  avatarV1Id: t.String({ format: 'uuid' }),
  avatarV2Id: t.String({ format: 'uuid' }),
});
export type StartVersionsBodyDto = Static<typeof StartVersionsBodySchema>;

export const StartVersionsResponseSchema = t.Object({
  briefId: t.String({ format: 'uuid' }),
  status: AdBriefStatusSchema,
  projectV1Id: t.String({ format: 'uuid' }),
  projectV2Id: t.String({ format: 'uuid' }),
});
export type StartVersionsResponseDto = Static<typeof StartVersionsResponseSchema>;

// --- Avatars ---------------------------------------------------------------

export const CreateAvatarBodySchema = t.Object({
  name: t.String({ minLength: 1 }),
  imageRef: t.String({ minLength: 1 }),
  voiceId: t.String({ minLength: 1 }),
  locale: t.Optional(t.String({ minLength: 1 })),
  gender: t.Optional(t.Union([t.Literal('female'), t.Literal('male')])),
});
export type CreateAvatarBodyDto = Static<typeof CreateAvatarBodySchema>;

export const AvatarSchema = t.Object({
  id: t.String({ format: 'uuid' }),
  userId: t.String(),
  name: t.String(),
  imageRef: t.String(),
  voiceId: t.String(),
  locale: t.String(),
  gender: t.String(),
  status: AvatarStatusSchema,
  createdAt: t.String({ format: 'date-time' }),
  updatedAt: t.String({ format: 'date-time' }),
});
export type AvatarDto = Static<typeof AvatarSchema>;

export const AvatarListSchema = t.Array(AvatarSchema);

export const AvatarPhotoResponseSchema = t.Object({ imageRef: t.String() });
export type AvatarPhotoResponseDto = Static<typeof AvatarPhotoResponseSchema>;
```

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/ads/schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/ads/schema.ts apps/api/src/modules/ads/schema.test.ts
git commit -m "feat(api): ads module TypeBox contracts"
```

---

### Task 4: Ads repository (Drizzle + in-memory fake)

**Files:**
- Create: `apps/api/src/modules/ads/repository.ts`
- Test: `apps/api/src/modules/ads/ads-repository.db.test.ts` (gated)

**Interfaces:**
- Consumes: Task 2 tables; `AdsRepository`, `AdBriefRecord`, `AvatarRecord`, `CreateBriefInput`, `UpdateBriefPatch`, `CreateAvatarInput` — определены в Task 5 `service.ts` (repository.ts импортирует их из `./service.ts`; реализовывать task 4 и 5 можно в любом порядке, компилируются вместе).
- Produces: `createDbAdsRepository(db?)`, `createInMemoryAdsRepository()`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/ads-repository.db.test.ts`:

```ts
/**
 * DB-backed round-trip for the ads repository (GCO ad-mode).
 * GATED on TEST_DATABASE_URL / DATABASE_URL; skipped without a Postgres.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { type TestDb, applyMigrations, hasTestDb, openTestDb, truncateAll } from '../../db/testing.ts';
import { createDbAdsRepository } from './repository.ts';

const RUN = hasTestDb();

const BEATS: AdBeat[] = [
  { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Line one.', avatarAction: 'talks', uiTemplate: 'none' },
  { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'Line two.', avatarAction: 'shows phone', uiTemplate: 'balance' },
];

describe.skipIf(!RUN)('ads repository (DB-backed)', () => {
  let db: TestDb;
  let client: ReturnType<typeof openTestDb>['client'];

  beforeAll(async () => {
    ({ db, client } = openTestDb());
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await truncateAll(client);
  });

  function repo() {
    return createDbAdsRepository(db);
  }

  test('brief create → findById round-trip preserves beats + lint fields', async () => {
    const created = await repo().createBrief({
      userId: 'u1',
      title: 'Big Secret',
      platform: 'google',
      balanceCents: 840,
      lengthSeconds: 59,
      endCardSlogan: 'Play. Win. Cash out.',
      endCardIconRef: null,
      musicRef: 'music/t.mp3',
      disclaimerText: 'Earnings are not guaranteed. Results may vary.',
      beats: BEATS,
      status: 'ready',
      lintViolations: [{ rule: 'music_missing', severity: 'warning', message: 'x' }],
    });
    const found = await repo().findBriefById(created.id);
    expect(found).not.toBeNull();
    expect(found!.platform).toBe('google');
    expect(found!.balanceCents).toBe(840);
    expect(found!.beats).toEqual(BEATS);
    expect(found!.status).toBe('ready');
    expect(found!.lintViolations).toHaveLength(1);
    expect(found!.avatarV1Id).toBeNull();
  });

  test('listBriefsOwned returns only the caller’s briefs, newest first', async () => {
    const base = {
      title: 't',
      platform: 'applovin' as const,
      balanceCents: 100,
      endCardSlogan: 's',
      beats: BEATS,
      status: 'ready' as const,
      lintViolations: [],
    };
    await repo().createBrief({ ...base, userId: 'u1', title: 'first' });
    await repo().createBrief({ ...base, userId: 'u1', title: 'second' });
    await repo().createBrief({ ...base, userId: 'u2', title: 'other' });
    const mine = await repo().listBriefsOwned('u1');
    expect(mine.map((b) => b.title)).toEqual(['second', 'first']);
    expect(await repo().listBriefsOwned('nobody')).toEqual([]);
  });

  test('updateBrief patches fields, clears nullable ones, bumps status', async () => {
    const created = await repo().createBrief({
      userId: 'u1',
      title: 't',
      platform: 'applovin',
      balanceCents: 100,
      endCardSlogan: 's',
      musicRef: 'music/t.mp3',
      beats: BEATS,
      status: 'ready',
      lintViolations: [],
    });
    const updated = await repo().updateBrief(created.id, {
      title: 't2',
      musicRef: null, // explicit clear
      status: 'lint_failed',
      lintViolations: [{ rule: 'banned_phrase', severity: 'error', beatIdx: 1, message: 'bad' }],
      avatarV1Id: null,
    });
    expect(updated!.title).toBe('t2');
    expect(updated!.musicRef).toBeNull();
    expect(updated!.status).toBe('lint_failed');
    expect(await repo().updateBrief('00000000-0000-0000-0000-000000000099', { title: 'x' })).toBeNull();
  });

  test('avatar create → setAvatarStatus; listAvatarsOwned filters by owner', async () => {
    const a = await repo().createAvatar({
      userId: 'u1',
      name: 'Nassir',
      imageRef: 'avatars/1.png',
      voiceId: 'voice_1',
    });
    expect(a.status).toBe('pending');
    expect(a.locale).toBe('en-US');
    const approved = await repo().setAvatarStatus(a.id, 'approved');
    expect(approved!.status).toBe('approved');
    await repo().createAvatar({ userId: 'u2', name: 'Other', imageRef: 'avatars/2.png', voiceId: 'v2' });
    const mine = await repo().listAvatarsOwned('u1');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.name).toBe('Nassir');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/ads-repository.db.test.ts`
Expected: suite SKIPPED without DB, либо FAIL `Cannot find module "./repository.ts"` (оба исхода подтверждают, что реализации нет). При наличии локального Postgres (`TEST_DATABASE_URL`) — FAIL на импорте.

- [ ] **Step 3: Write the implementation**

`apps/api/src/modules/ads/repository.ts`:

```ts
/**
 * AdsRepository implementations (GCO ad-mode).
 *
 * - `createDbAdsRepository`: Drizzle-backed (production).
 * - `createInMemoryAdsRepository`: deterministic fake for `app.handle`
 *   acceptance tests (CI-green with zero DB).
 */
import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { AdBriefStatus, AvatarStatus } from '@coji/shared/compliance';
import { db as defaultDb } from '../../db/index.ts';
import { adBriefs, avatars } from '../../db/tables.ts';
import type {
  AdBriefRecord,
  AdsRepository,
  AvatarRecord,
  CreateAvatarInput,
  CreateBriefInput,
  UpdateBriefPatch,
} from './service.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

/** Drop `undefined` keys (explicit `null` is kept — it CLEARS a nullable column). */
function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function rowToBriefRecord(row: typeof adBriefs.$inferSelect): AdBriefRecord {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    platform: row.platform,
    balanceCents: row.balanceCents,
    lengthSeconds: row.lengthSeconds,
    endCardSlogan: row.endCardSlogan,
    endCardIconRef: row.endCardIconRef,
    musicRef: row.musicRef,
    disclaimerText: row.disclaimerText,
    beats: row.beats,
    lintViolations: row.lintViolations ?? null,
    status: row.status,
    avatarV1Id: row.avatarV1Id,
    avatarV2Id: row.avatarV2Id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowToAvatarRecord(row: typeof avatars.$inferSelect): AvatarRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    imageRef: row.imageRef,
    voiceId: row.voiceId,
    locale: row.locale,
    gender: row.gender,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createDbAdsRepository(db: AnyDb = defaultDb): AdsRepository {
  return {
    async createBrief(input) {
      const [row] = await db
        .insert(adBriefs)
        .values({
          userId: input.userId,
          title: input.title,
          platform: input.platform,
          balanceCents: input.balanceCents,
          lengthSeconds: input.lengthSeconds ?? 59,
          endCardSlogan: input.endCardSlogan,
          endCardIconRef: input.endCardIconRef ?? null,
          musicRef: input.musicRef ?? null,
          disclaimerText:
            input.disclaimerText ?? 'Earnings are not guaranteed. Results may vary.',
          beats: input.beats,
          lintViolations: input.lintViolations,
          status: input.status,
        })
        .returning();
      return rowToBriefRecord(row);
    },

    async updateBrief(id, patch) {
      const rows = await db
        .update(adBriefs)
        .set({ ...definedOnly(patch), updatedAt: new Date() })
        .where(eq(adBriefs.id, id))
        .returning();
      return rows[0] ? rowToBriefRecord(rows[0]) : null;
    },

    async findBriefById(id) {
      const rows = await db.select().from(adBriefs).where(eq(adBriefs.id, id)).limit(1);
      return rows[0] ? rowToBriefRecord(rows[0]) : null;
    },

    async listBriefsOwned(userId) {
      const rows = await db
        .select()
        .from(adBriefs)
        .where(eq(adBriefs.userId, userId))
        .orderBy(desc(adBriefs.createdAt));
      return rows.map(rowToBriefRecord);
    },

    async createAvatar(input) {
      const [row] = await db
        .insert(avatars)
        .values({
          userId: input.userId,
          name: input.name,
          imageRef: input.imageRef,
          voiceId: input.voiceId,
          locale: input.locale ?? 'en-US',
          gender: input.gender ?? 'female',
        })
        .returning();
      return rowToAvatarRecord(row);
    },

    async findAvatarById(id) {
      const rows = await db.select().from(avatars).where(eq(avatars.id, id)).limit(1);
      return rows[0] ? rowToAvatarRecord(rows[0]) : null;
    },

    async listAvatarsOwned(userId) {
      const rows = await db
        .select()
        .from(avatars)
        .where(eq(avatars.userId, userId))
        .orderBy(desc(avatars.createdAt));
      return rows.map(rowToAvatarRecord);
    },

    async setAvatarStatus(id, status: AvatarStatus) {
      const rows = await db
        .update(avatars)
        .set({ status, updatedAt: new Date() })
        .where(eq(avatars.id, id))
        .returning();
      return rows[0] ? rowToAvatarRecord(rows[0]) : null;
    },
  };
}

/** In-memory fake — same contract, no DB. Used by the HTTP acceptance tests. */
export function createInMemoryAdsRepository(): AdsRepository {
  const briefs = new Map<string, AdBriefRecord>();
  const avatarStore = new Map<string, AvatarRecord>();

  return {
    async createBrief(input) {
      const now = new Date();
      const record: AdBriefRecord = {
        id: randomUUID(),
        userId: input.userId,
        title: input.title,
        platform: input.platform,
        balanceCents: input.balanceCents,
        lengthSeconds: input.lengthSeconds ?? 59,
        endCardSlogan: input.endCardSlogan,
        endCardIconRef: input.endCardIconRef ?? null,
        musicRef: input.musicRef ?? null,
        disclaimerText:
          input.disclaimerText ?? 'Earnings are not guaranteed. Results may vary.',
        beats: input.beats,
        lintViolations: input.lintViolations,
        status: input.status,
        avatarV1Id: null,
        avatarV2Id: null,
        createdAt: now,
        updatedAt: now,
      };
      briefs.set(record.id, record);
      return record;
    },

    async updateBrief(id, patch) {
      const current = briefs.get(id);
      if (!current) return null;
      const next = { ...current, ...definedOnly(patch), updatedAt: new Date() };
      briefs.set(id, next);
      return next;
    },

    async findBriefById(id) {
      return briefs.get(id) ?? null;
    },

    async listBriefsOwned(userId) {
      return [...briefs.values()]
        .filter((b) => b.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async createAvatar(input) {
      const now = new Date();
      const record: AvatarRecord = {
        id: randomUUID(),
        userId: input.userId,
        name: input.name,
        imageRef: input.imageRef,
        voiceId: input.voiceId,
        locale: input.locale ?? 'en-US',
        gender: input.gender ?? 'female',
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      avatarStore.set(record.id, record);
      return record;
    },

    async findAvatarById(id) {
      return avatarStore.get(id) ?? null;
    },

    async listAvatarsOwned(userId) {
      return [...avatarStore.values()]
        .filter((a) => a.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async setAvatarStatus(id, status: AvatarStatus) {
      const current = avatarStore.get(id);
      if (!current) return null;
      const next = { ...current, status, updatedAt: new Date() };
      avatarStore.set(id, next);
      return next;
    },
  };
}
```

(Если TS ругается на `input.status`/`input.lintViolations` в `createBrief` — значит в Task 5 `CreateBriefInput`/`AdsRepository.createBrief` объявлены без них; они ДОЛЖНЫ быть там — см. сигнатуру в Task 5: `createBrief(input: CreateBriefInput & { userId: string; status: AdBriefStatus; lintViolations: LintViolation[] })`.)

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/ads/`
Expected: schema tests PASS; db test SKIP (без Postgres) или PASS (с Postgres). Пока FAIL на typecheck сервиса — нормально, если service.ts ещё не написан (Task 5); тогда прогонять после Task 5.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/ads/repository.ts apps/api/src/modules/ads/ads-repository.db.test.ts
git commit -m "feat(api): ads repository (Drizzle + in-memory fake)"
```

---

### Task 5: Ads service (briefs + lint, avatars, start validation)

**Files:**
- Create: `apps/api/src/modules/ads/service.ts`
- Test: `apps/api/src/modules/ads/service.test.ts`

**Interfaces:**
- Consumes: Task 1 (lint), Task 3 (DTO-типы), `requireAuth`/`assertOwner` из `modules/auth/context.ts`.
- Produces:
  - `AdBriefRecord`, `AvatarRecord`, `CreateBriefInput`, `UpdateBriefPatch`, `CreateAvatarInput`
  - `AdsRepository` (port), `AdProductionPort` (port), `PhotoStore` (port)
  - `createAdsService(repo, production?)` → `AdsService` (методы: `createBrief`, `listBriefs`, `getBrief`, `updateBrief`, `start`, `createAvatar`, `listAvatars`, `setAvatarStatus`)
  - Ошибки: `AdBriefNotFoundError` (404), `AvatarNotFoundError` (404), `BriefNotReadyError` (409), `BriefLockedError` (409), `AvatarNotApprovedError` (422), `SameAvatarError` (422), `ProductionNotConfiguredError` (501)

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/service.test.ts`:

```ts
/**
 * Unit tests for the ads service — in-memory repository + fake production port.
 * Zero DB, zero paid calls.
 */
import { describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { OwnershipError } from '../auth/context.ts';
import { createInMemoryAdsRepository } from './repository.ts';
import {
  AdBriefNotFoundError,
  AvatarNotApprovedError,
  AvatarNotFoundError,
  BriefLockedError,
  BriefNotReadyError,
  SameAvatarError,
  type AdProductionPort,
  createAdsService,
} from './service.ts';

const caller = { userId: 'owner' };

function cleanBeats(): AdBeat[] {
  return [
    { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Okay, I have to show you guys something real quick before my laundry is done.', avatarAction: 'talks to camera', uiTemplate: 'none' },
    { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'I finally downloaded this app called Game Cashouts and it actually works.', avatarAction: 'holds phone', uiTemplate: 'none' },
    { idx: 3, timeFrom: 14, timeTo: 21, voLine: 'You just play simple little games while you wait, and it adds up over time.', avatarAction: 'plays on phone', uiTemplate: 'none' },
    { idx: 4, timeFrom: 21, timeTo: 28, voLine: 'Last week I cashed out for the first time and it felt unreal honestly.', avatarAction: 'smiles', uiTemplate: 'none' },
    { idx: 5, timeFrom: 28, timeTo: 35, voLine: 'Let me show you the balance on my screen right here, see that?', avatarAction: 'shows phone', uiTemplate: 'balance' },
    { idx: 6, timeFrom: 35, timeTo: 42, voLine: 'The cashout took like a day to hit my account, super smooth process.', avatarAction: 'talks', uiTemplate: 'none' },
    { idx: 7, timeFrom: 42, timeTo: 49, voLine: 'And here is the PayPal notification, it literally just came through.', avatarAction: 'shows phone', uiTemplate: 'paypal' },
    { idx: 8, timeFrom: 49, timeTo: 55, voLine: 'If you want to try it, the download is free and takes ten seconds.', avatarAction: 'points down', uiTemplate: 'none' },
    { idx: 9, timeFrom: 55, timeTo: 59, voLine: 'Seriously, just check it out and thank me later, okay?', avatarAction: 'waves', uiTemplate: 'none' },
  ];
}

function cleanBriefInput() {
  return {
    title: 'Big Secret',
    platform: 'applovin' as const,
    balanceCents: 4200,
    endCardSlogan: 'Play. Win. Cash out.',
    musicRef: 'music/t.mp3',
    beats: cleanBeats(),
  };
}

function makeProduction(): AdProductionPort & { calls: { briefId: string }[] } {
  const calls: { briefId: string }[] = [];
  return {
    calls,
    async startVersions({ brief }) {
      calls.push({ briefId: brief.id });
      return {
        projectV1Id: 'aaaaaaaa-0000-0000-0000-0000000000v1'.replace('v1', '01'),
        projectV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      };
    },
  };
}

function build() {
  const repo = createInMemoryAdsRepository();
  const production = makeProduction();
  const service = createAdsService(repo, production);
  return { repo, production, service };
}

describe('briefs + lint', () => {
  test('clean brief → ready with zero violations', async () => {
    const { service } = build();
    const dto = await service.createBrief(caller, cleanBriefInput());
    expect(dto.status).toBe('ready');
    expect(dto.lintViolations).toEqual([]);
    expect(dto.lengthSeconds).toBe(59);
    expect(dto.disclaimerText).toBe('Earnings are not guaranteed. Results may vary.');
  });

  test('banned phrase → lint_failed with the violation stored', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const dto = await service.createBrief(caller, input);
    expect(dto.status).toBe('lint_failed');
    expect(dto.lintViolations!.some((v) => v.rule === 'banned_phrase')).toBe(true);
  });

  test('updateBrief re-lints (fixing the phrase flips back to ready)', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const created = await service.createBrief(caller, input);
    expect(created.status).toBe('lint_failed');
    const updated = await service.updateBrief(caller, created.id, { beats: cleanBeats() });
    expect(updated.status).toBe('ready');
    expect(updated.lintViolations).toEqual([]);
  });

  test('getBrief: unknown → 404; cross-user → OwnershipError (404)', async () => {
    const { service } = build();
    const created = await service.createBrief(caller, cleanBriefInput());
    await expect(service.getBrief(caller, '00000000-0000-0000-0000-000000000099')).rejects.toBeInstanceOf(AdBriefNotFoundError);
    await expect(service.getBrief({ userId: 'attacker' }, created.id)).rejects.toBeInstanceOf(OwnershipError);
  });
});

describe('start production', () => {
  async function readyBriefWithAvatars() {
    const ctx = build();
    const brief = await ctx.service.createBrief(caller, cleanBriefInput());
    const v1 = await ctx.service.createAvatar(caller, { name: 'A1', imageRef: 'avatars/1.png', voiceId: 'v1' });
    const v2 = await ctx.service.createAvatar(caller, { name: 'A2', imageRef: 'avatars/2.png', voiceId: 'v2' });
    await ctx.service.setAvatarStatus(caller, v1.id, 'approved');
    await ctx.service.setAvatarStatus(caller, v2.id, 'approved');
    return { ...ctx, brief, v1, v2 };
  }

  test('lint_failed brief → BriefNotReadyError (409)', async () => {
    const { service } = build();
    const input = cleanBriefInput();
    input.beats[1]!.voLine = 'easy money, seriously.';
    const brief = await service.createBrief(caller, input);
    await expect(
      service.start(caller, brief.id, {
        avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      }),
    ).rejects.toBeInstanceOf(BriefNotReadyError);
  });

  test('same avatar for V1 and V2 → SameAvatarError (422)', async () => {
    const { service, brief, v1 } = await readyBriefWithAvatars();
    await expect(
      service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v1.id }),
    ).rejects.toBeInstanceOf(SameAvatarError);
  });

  test('pending avatar → AvatarNotApprovedError (422); unknown → AvatarNotFoundError', async () => {
    const { service, brief, v1, v2 } = await readyBriefWithAvatars();
    const pending = await service.createAvatar(caller, { name: 'P', imageRef: 'avatars/p.png', voiceId: 'vp' });
    await expect(
      service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: pending.id }),
    ).rejects.toBeInstanceOf(AvatarNotApprovedError);
    await expect(
      service.start(caller, brief.id, {
        avatarV1Id: v1.id,
        avatarV2Id: '00000000-0000-0000-0000-000000000099',
      }),
    ).rejects.toBeInstanceOf(AvatarNotFoundError);
    const avatarsAfter = await service.listAvatars(caller);
    expect(avatarsAfter.find((a) => a.id === v2.id)?.status).toBe('approved');
  });

  test('success → production port called, brief in_production with avatars persisted', async () => {
    const { service, production, brief, v1, v2 } = await readyBriefWithAvatars();
    const res = await service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v2.id });
    expect(res.status).toBe('in_production');
    expect(res.projectV1Id).toBeTruthy();
    expect(production.calls).toEqual([{ briefId: brief.id }]);
    const after = await service.getBrief(caller, brief.id);
    expect(after.status).toBe('in_production');
    expect(after.avatarV1Id).toBe(v1.id);
    expect(after.avatarV2Id).toBe(v2.id);
  });

  test('in_production brief is locked for edits → BriefLockedError (409)', async () => {
    const { service, brief, v1, v2 } = await readyBriefWithAvatars();
    await service.start(caller, brief.id, { avatarV1Id: v1.id, avatarV2Id: v2.id });
    await expect(service.updateBrief(caller, brief.id, { title: 'new' })).rejects.toBeInstanceOf(BriefLockedError);
  });
});

describe('avatars', () => {
  test('create → pending; approve/reject flip the status', async () => {
    const { service } = build();
    const a = await service.createAvatar(caller, { name: 'Nassir', imageRef: 'avatars/1.png', voiceId: 'v1' });
    expect(a.status).toBe('pending');
    expect((await service.setAvatarStatus(caller, a.id, 'approved')).status).toBe('approved');
    expect((await service.setAvatarStatus(caller, a.id, 'rejected')).status).toBe('rejected');
  });

  test('cross-user approve → OwnershipError; listAvatars is owner-scoped', async () => {
    const { service } = build();
    const a = await service.createAvatar(caller, { name: 'N', imageRef: 'avatars/1.png', voiceId: 'v1' });
    await expect(service.setAvatarStatus({ userId: 'attacker' }, a.id, 'approved')).rejects.toBeInstanceOf(OwnershipError);
    expect(await service.listAvatars({ userId: 'attacker' })).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/service.test.ts`
Expected: FAIL — `Cannot find module "./service.ts"`.

- [ ] **Step 3: Write the implementation**

`apps/api/src/modules/ads/service.ts`:

```ts
/**
 * Ads service (GCO ad-mode).
 *
 * Business logic for the avatar library and ad briefs, behind small ports
 * (AdsRepository / AdProductionPort) so the acceptance suite runs against
 * in-memory fakes with zero DB (same pattern as modules/projects/service.ts).
 * The compliance lint (@coji/shared/compliance) runs on EVERY brief save —
 * before any paid work: a brief with blocking violations is stored as
 * `lint_failed` and cannot start production. Warnings don't block.
 */
import {
  type AdBeat,
  type AdBriefStatus,
  type AdPlatform,
  type AvatarStatus,
  type LintViolation,
  hasLintErrors,
  lintAdBrief,
} from '@coji/shared/compliance';
import { type AuthContext, assertOwner } from '../auth/context.ts';
import type {
  AdBriefDto,
  AvatarDto,
  CreateAdBriefBodyDto,
  CreateAvatarBodyDto,
  StartVersionsBodyDto,
  StartVersionsResponseDto,
  UpdateAdBriefBodyDto,
} from './schema.ts';

// --- Records + inputs (storage-agnostic) ------------------------------------

export interface AdBriefRecord {
  id: string;
  userId: string;
  title: string;
  platform: AdPlatform;
  balanceCents: number;
  lengthSeconds: number;
  endCardSlogan: string;
  endCardIconRef: string | null;
  musicRef: string | null;
  disclaimerText: string;
  beats: AdBeat[];
  lintViolations: LintViolation[] | null;
  status: AdBriefStatus;
  avatarV1Id: string | null;
  avatarV2Id: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AvatarRecord {
  id: string;
  userId: string;
  name: string;
  imageRef: string;
  voiceId: string;
  locale: string;
  gender: string;
  status: AvatarStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type CreateBriefInput = CreateAdBriefBodyDto;
export type CreateAvatarInput = CreateAvatarBodyDto;

export interface UpdateBriefPatch extends UpdateAdBriefBodyDto {
  status?: AdBriefStatus;
  lintViolations?: LintViolation[];
  avatarV1Id?: string | null;
  avatarV2Id?: string | null;
}

// --- Ports ------------------------------------------------------------------

export interface AdsRepository {
  createBrief(
    input: CreateBriefInput & {
      userId: string;
      status: AdBriefStatus;
      lintViolations: LintViolation[];
    },
  ): Promise<AdBriefRecord>;
  updateBrief(id: string, patch: UpdateBriefPatch): Promise<AdBriefRecord | null>;
  findBriefById(id: string): Promise<AdBriefRecord | null>;
  listBriefsOwned(userId: string): Promise<AdBriefRecord[]>;
  createAvatar(input: CreateAvatarInput & { userId: string }): Promise<AvatarRecord>;
  findAvatarById(id: string): Promise<AvatarRecord | null>;
  listAvatarsOwned(userId: string): Promise<AvatarRecord[]>;
  setAvatarStatus(id: string, status: AvatarStatus): Promise<AvatarRecord | null>;
}

/**
 * Ad production port — the DB-bound V1/V2 fan-out (projects + frame + clips +
 * enqueueAnimation). Behind a port so acceptance tests inject a fake;
 * production wires the Drizzle impl (./production.ts).
 */
export interface AdProductionPort {
  startVersions(args: {
    caller: AuthContext;
    brief: AdBriefRecord;
    avatars: { v1: AvatarRecord; v2: AvatarRecord };
  }): Promise<{ projectV1Id: string; projectV2Id: string }>;
}

/** Avatar reference-photo store (object storage in prod, fake in tests). */
export interface PhotoStore {
  put(bytes: Uint8Array, contentType: string): Promise<{ imageRef: string }>;
}

// --- Errors -----------------------------------------------------------------

export class AdBriefNotFoundError extends Error {
  readonly status = 404;
  constructor() {
    super('Not found');
    this.name = 'AdBriefNotFoundError';
  }
}

export class AvatarNotFoundError extends Error {
  readonly status = 404;
  constructor() {
    super('Not found');
    this.name = 'AvatarNotFoundError';
  }
}

export class BriefNotReadyError extends Error {
  readonly status = 409;
  constructor(status: string) {
    super(`brief must be 'ready' to start production, but is '${status}'`);
    this.name = 'BriefNotReadyError';
  }
}

export class BriefLockedError extends Error {
  readonly status = 409;
  constructor(status: string) {
    super(`brief in '${status}' can no longer be edited`);
    this.name = 'BriefLockedError';
  }
}

export class AvatarNotApprovedError extends Error {
  readonly status = 422;
  constructor(id: string, status: string) {
    super(`avatar ${id} must be 'approved', but is '${status}'`);
    this.name = 'AvatarNotApprovedError';
  }
}

export class SameAvatarError extends Error {
  readonly status = 422;
  constructor() {
    super('V1 and V2 must use two different avatars');
    this.name = 'SameAvatarError';
  }
}

export class ProductionNotConfiguredError extends Error {
  readonly status = 501;
  constructor() {
    super('Ad production stage is not configured on this service');
    this.name = 'ProductionNotConfiguredError';
  }
}

// --- DTO mapping ------------------------------------------------------------

export function toBriefDto(r: AdBriefRecord): AdBriefDto {
  return {
    id: r.id,
    userId: r.userId,
    title: r.title,
    platform: r.platform,
    balanceCents: r.balanceCents,
    lengthSeconds: r.lengthSeconds,
    endCardSlogan: r.endCardSlogan,
    endCardIconRef: r.endCardIconRef,
    musicRef: r.musicRef,
    disclaimerText: r.disclaimerText,
    beats: r.beats,
    lintViolations: r.lintViolations,
    status: r.status,
    avatarV1Id: r.avatarV1Id,
    avatarV2Id: r.avatarV2Id,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toAvatarDto(r: AvatarRecord): AvatarDto {
  return {
    id: r.id,
    userId: r.userId,
    name: r.name,
    imageRef: r.imageRef,
    voiceId: r.voiceId,
    locale: r.locale,
    gender: r.gender,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Drop `undefined` keys (explicit `null` is kept — it CLEARS a nullable field). */
function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function createAdsService(repo: AdsRepository, production?: AdProductionPort) {
  function requireProduction(): AdProductionPort {
    if (!production) throw new ProductionNotConfiguredError();
    return production;
  }

  async function ownedBriefOrThrow(caller: AuthContext, id: string): Promise<AdBriefRecord> {
    const record = await repo.findBriefById(id);
    if (!record) throw new AdBriefNotFoundError();
    assertOwner(record.userId, caller);
    return record;
  }

  async function ownedAvatarOrThrow(caller: AuthContext, id: string): Promise<AvatarRecord> {
    const record = await repo.findAvatarById(id);
    if (!record) throw new AvatarNotFoundError();
    assertOwner(record.userId, caller);
    return record;
  }

  return {
    // --- Briefs ---
    async createBrief(caller: AuthContext, input: CreateBriefInput): Promise<AdBriefDto> {
      const violations = lintAdBrief({
        platform: input.platform,
        balanceCents: input.balanceCents,
        lengthSeconds: input.lengthSeconds ?? 59,
        musicRef: input.musicRef ?? null,
        beats: input.beats,
      });
      const status: AdBriefStatus = hasLintErrors(violations) ? 'lint_failed' : 'ready';
      const record = await repo.createBrief({
        ...input,
        userId: caller.userId,
        status,
        lintViolations: violations,
      });
      return toBriefDto(record);
    },

    async listBriefs(caller: AuthContext): Promise<AdBriefDto[]> {
      const rows = await repo.listBriefsOwned(caller.userId);
      return rows.map(toBriefDto);
    },

    async getBrief(caller: AuthContext, id: string): Promise<AdBriefDto> {
      return toBriefDto(await ownedBriefOrThrow(caller, id));
    },

    async updateBrief(
      caller: AuthContext,
      id: string,
      patch: UpdateAdBriefBodyDto,
    ): Promise<AdBriefDto> {
      const current = await ownedBriefOrThrow(caller, id);
      if (current.status === 'in_production' || current.status === 'done') {
        throw new BriefLockedError(current.status);
      }
      const merged = { ...current, ...definedOnly(patch) };
      const violations = lintAdBrief({
        platform: merged.platform,
        balanceCents: merged.balanceCents,
        lengthSeconds: merged.lengthSeconds,
        musicRef: merged.musicRef,
        beats: merged.beats,
      });
      const status: AdBriefStatus = hasLintErrors(violations) ? 'lint_failed' : 'ready';
      const updated = await repo.updateBrief(id, {
        ...definedOnly(patch),
        status,
        lintViolations: violations,
      });
      return toBriefDto(updated as AdBriefRecord);
    },

    /**
     * Start V1/V2 production. Guards: brief is owned + `ready`; two DIFFERENT
     * owned + `approved` avatars. The fan-out itself lives behind the
     * AdProductionPort (DB-bound); on success the brief is `in_production`
     * with the chosen avatars persisted.
     */
    async start(
      caller: AuthContext,
      briefId: string,
      body: StartVersionsBodyDto,
    ): Promise<StartVersionsResponseDto> {
      const brief = await ownedBriefOrThrow(caller, briefId);
      if (brief.status !== 'ready') throw new BriefNotReadyError(brief.status);
      if (body.avatarV1Id === body.avatarV2Id) throw new SameAvatarError();

      const v1 = await ownedAvatarOrThrow(caller, body.avatarV1Id);
      if (v1.status !== 'approved') throw new AvatarNotApprovedError(v1.id, v1.status);
      const v2 = await ownedAvatarOrThrow(caller, body.avatarV2Id);
      if (v2.status !== 'approved') throw new AvatarNotApprovedError(v2.id, v2.status);

      const { projectV1Id, projectV2Id } = await requireProduction().startVersions({
        caller,
        brief,
        avatars: { v1, v2 },
      });
      await repo.updateBrief(briefId, {
        status: 'in_production',
        avatarV1Id: v1.id,
        avatarV2Id: v2.id,
      });
      return { briefId, status: 'in_production', projectV1Id, projectV2Id };
    },

    // --- Avatars ---
    async createAvatar(caller: AuthContext, input: CreateAvatarInput): Promise<AvatarDto> {
      const record = await repo.createAvatar({ ...input, userId: caller.userId });
      return toAvatarDto(record);
    },

    async listAvatars(caller: AuthContext): Promise<AvatarDto[]> {
      const rows = await repo.listAvatarsOwned(caller.userId);
      return rows.map(toAvatarDto);
    },

    async setAvatarStatus(
      caller: AuthContext,
      id: string,
      status: 'approved' | 'rejected',
    ): Promise<AvatarDto> {
      await ownedAvatarOrThrow(caller, id);
      const updated = await repo.setAvatarStatus(id, status);
      return toAvatarDto(updated as AvatarRecord);
    },
  };
}

export type AdsService = ReturnType<typeof createAdsService>;
```

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/ads/`
Expected: PASS (service + schema; db test SKIP без Postgres).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/ads/service.ts apps/api/src/modules/ads/service.test.ts
git commit -m "feat(api): ads service — briefs with compliance lint, avatar library, start validation"
```

---

### Task 6: Ad production — V1/V2 fan-out (`createDbAdProduction`)

**Files:**
- Create: `apps/api/src/modules/ads/production.ts`
- Test: `apps/api/src/modules/ads/production.db.test.ts` (gated)

**Interfaces:**
- Consumes: Task 2 tables; Task 5 `AdProductionPort`, `AdBriefRecord`, `AvatarRecord`; `enqueueAnimation` из `modules/projects/animation-stage.ts`; `balance` из `modules/credits/ledger.ts`; `unitPrice` из `modules/credits/stage-prices.ts`; `InsufficientCreditsError` из `modules/projects/image-stage.ts`.
- Produces: `createDbAdProduction(db?): AdProductionPort`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/production.db.test.ts`:

```ts
/**
 * DB-backed test for the ad-production fan-out (GCO ad-mode).
 * GATED on TEST_DATABASE_URL / DATABASE_URL. Uses Noop providers + local-fs
 * storage — zero paid calls. Covers:
 *   - start → 2 projects in `composing` (voice locked from the avatar), 1 frame
 *     each (avatar photo), 9 clips each in beat order, 18 animation jobs + holds;
 *   - job payloads carry resolution/aspectRatio (Task 8 wiring);
 *   - drain + reconcile → both projects reach clips_ready;
 *   - idempotent re-start (same project ids, no extra jobs/holds);
 *   - insufficient balance → InsufficientCreditsError, zero projects created.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  LocalFilesystemStorageProvider,
  NoopAnimationProvider,
  NoopImageProvider,
  NoopRenderProvider,
} from '@coji/shared/providers';
import type { AdBeat } from '@coji/shared/compliance';
import type { Providers } from '@coji/shared/providers';
import { and, eq } from 'drizzle-orm';
import {
  adBriefs,
  avatars,
  clips,
  creditLedger,
  frames,
  projects,
  providerJobs,
  stagePrices,
} from '../../db/tables.ts';
import {
  type TestDb,
  applyMigrations,
  hasTestDb,
  openTestDb,
  truncateAll,
} from '../../db/testing.ts';
import { balance } from '../credits/ledger.ts';
import { reconcileOnce } from '../jobs/reconciler.ts';
import { type RunnerDb, runOnce } from '../jobs/runner.ts';
import { InsufficientCreditsError } from '../projects/image-stage.ts';
import { createDbAdProduction } from './production.ts';
import type { AdBriefRecord, AvatarRecord } from './service.ts';

const RUN = hasTestDb();
const PER_CLIP = 5;
const caller = { userId: 'user_ads' };

/** Drain all claimable jobs (submit pass) then reconcile (resolve pass), N times. */
async function drainAndReconcile(db: RunnerDb, providers: Providers, rounds = 3) {
  for (let r = 0; r < rounds; r++) {
    while ((await runOnce(db, { instanceId: 'inst', leaseTtlMs: 60_000, providers })) !== null) {
      /* drain submits */
    }
    await reconcileOnce(db, { providers, staleMs: 0, maxAgeMs: 60 * 60_000 });
  }
}

function makeBeats(): AdBeat[] {
  // Deliberately SHUFFLED — clips must come out in idx order.
  const lines = [
    'Okay, I have to show you guys something real quick.',
    'I finally downloaded this app called Game Cashouts.',
    'You just play simple little games while you wait.',
    'Last week I cashed out for the first time ever.',
    'Let me show you the balance on my screen right here.',
    'The cashout took like a day to hit my account.',
    'And here is the PayPal notification, just came through.',
    'If you want to try it, the download is totally free.',
    'Seriously, just check it out and thank me later.',
  ];
  const beats = lines.map((voLine, i) => ({
    idx: i + 1,
    timeFrom: i * 6.5,
    timeTo: (i + 1) * 6.5,
    voLine,
    avatarAction: 'talks',
    uiTemplate: (i === 4 ? 'balance' : i === 6 ? 'paypal' : 'none') as AdBeat['uiTemplate'],
  }));
  return beats.reverse();
}

describe.skipIf(!RUN)('ad production (DB-backed)', () => {
  let db: TestDb;
  let client: ReturnType<typeof openTestDb>['client'];

  const providers: Providers = {
    image: new NoopImageProvider(),
    animation: new NoopAnimationProvider(),
    render: new NoopRenderProvider(),
    storage: new LocalFilesystemStorageProvider({ baseDir: '.omc/tmp/storage-test-ads' }),
  };

  beforeAll(async () => {
    ({ db, client } = openTestDb());
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await truncateAll(client);
    await db
      .insert(stagePrices)
      .values([{ stage: 'animation', unit: 'per_clip', credits: PER_CLIP }]);
  });

  async function seedBriefWithAvatars(topup = 1000) {
    const [v1] = await db
      .insert(avatars)
      .values({ userId: caller.userId, name: 'A1', imageRef: 'avatars/1.png', voiceId: 'voice_1', status: 'approved' })
      .returning();
    const [v2] = await db
      .insert(avatars)
      .values({ userId: caller.userId, name: 'A2', imageRef: 'avatars/2.png', voiceId: 'voice_2', status: 'approved' })
      .returning();
    const [brief] = await db
      .insert(adBriefs)
      .values({
        userId: caller.userId,
        title: 'Big Secret',
        platform: 'applovin',
        balanceCents: 4200,
        endCardSlogan: 'Play. Win. Cash out.',
        beats: makeBeats(),
        status: 'ready',
      })
      .returning();
    if (topup > 0) {
      await db
        .insert(creditLedger)
        .values({ userId: caller.userId, kind: 'topup', credits: topup, balanceAfter: topup });
    }
    return { brief: brief as AdBriefRecord, v1: v1 as AvatarRecord, v2: v2 as AvatarRecord };
  }

  test('start → V1/V2 projects with locked voice, 1 frame, 9 ordered clips, jobs + holds; drain → clips_ready', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars();
    const production = createDbAdProduction(db);
    const { projectV1Id, projectV2Id } = await production.startVersions({
      caller,
      brief,
      avatars: { v1, v2 },
    });
    expect(projectV1Id).not.toBe(projectV2Id);

    // Projects: animating (start enqueued the jobs), voice locked, ad fields set.
    const rows = await db.select().from(projects).where(eq(projects.adBriefId, brief.id));
    expect(rows).toHaveLength(2);
    const p1 = rows.find((p) => p.versionLabel === 'V1')!;
    const p2 = rows.find((p) => p.versionLabel === 'V2')!;
    expect(p1.status).toBe('animating'); // enqueueAnimation moved it past composing
    expect(p1.voiceId).toBe('voice_1');
    expect(p1.avatarId).toBe(v1.id);
    expect(p2.voiceId).toBe('voice_2');

    // One frame per project (the avatar photo), 9 clips in idx order.
    for (const [project, voicelessAvatar] of [
      [p1, v1],
      [p2, v2],
    ] as const) {
      const frameRows = await db.select().from(frames).where(eq(frames.projectId, project.id));
      expect(frameRows).toHaveLength(1);
      expect(frameRows[0]!.imageRef).toBe(voicelessAvatar.imageRef);
      expect(frameRows[0]!.status).toBe('completed');

      const clipRows = await db
        .select()
        .from(clips)
        .where(eq(clips.frameId, frameRows[0]!.id))
        .orderBy(clips.orderIdx);
      expect(clipRows).toHaveLength(9);
      expect(clipRows.map((c) => c.orderIdx)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(clipRows[0]!.script).toBe('Okay, I have to show you guys something real quick.');
      expect(clipRows[4]!.script).toContain('balance on my screen');
      expect(clipRows.every((c) => c.frameId === frameRows[0]!.id)).toBe(true);
    }

    // 18 animation jobs, payload carries resolution/aspectRatio (Task 8).
    const jobs = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'animation'));
    expect(jobs).toHaveLength(18);
    expect(jobs[0]!.payload.resolution).toBe('1080p');
    expect(jobs[0]!.payload.aspectRatio).toBe('9:16');

    // Holds: 2 × 9 × per_clip.
    expect(await db.transaction((tx) => balance(tx, caller.userId))).toBe(1000 - 18 * PER_CLIP);

    // Both projects settle to clips_ready on Noop providers.
    await drainAndReconcile(db as unknown as RunnerDb, providers);
    for (const id of [p1.id, p2.id]) {
      const [p] = await db.select().from(projects).where(eq(projects.id, id));
      expect(p!.status).toBe('clips_ready');
      expect(p!.creditsSpent).toBe(9 * PER_CLIP);
    }
  });

  test('idempotent re-start → same project ids, no extra jobs or holds', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars();
    const production = createDbAdProduction(db);
    const first = await production.startVersions({ caller, brief, avatars: { v1, v2 } });
    const second = await production.startVersions({ caller, brief, avatars: { v1, v2 } });
    expect(second).toEqual(first);
    expect(await db.select().from(projects).where(eq(projects.adBriefId, brief.id))).toHaveLength(2);
    expect(
      await db.select().from(providerJobs).where(and(eq(providerJobs.kind, 'animation'))),
    ).toHaveLength(18);
    expect(await db.transaction((tx) => balance(tx, caller.userId))).toBe(1000 - 18 * PER_CLIP);
  });

  test('insufficient balance → InsufficientCreditsError, zero projects created', async () => {
    const { brief, v1, v2 } = await seedBriefWithAvatars(10); // 10 < 18 × 5
    const production = createDbAdProduction(db);
    await expect(production.startVersions({ caller, brief, avatars: { v1, v2 } })).rejects.toBeInstanceOf(
      InsufficientCreditsError,
    );
    expect(await db.select().from(projects).where(eq(projects.adBriefId, brief.id))).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/production.db.test.ts`
Expected: SKIP без Postgres; с Postgres — FAIL `Cannot find module "./production.ts"`.

- [ ] **Step 3: Write the implementation**

`apps/api/src/modules/ads/production.ts`:

```ts
/**
 * Ad production (GCO ad-mode): fan out a `ready` brief into the two version
 * projects (V1/V2 — same VO, different avatars).
 *
 * Per version, in ONE transaction: a project created DIRECTLY in `composing`
 * (image stage + preview gate don't apply — the avatar is already approved;
 * the FSM is untouched: initial status is set at insert, no transition), one
 * `completed` frame (the avatar's reference photo — ALL clips animate it, so
 * face/eyes/background are consistent by construction), and N clips from the
 * beats (script = voLine, order_idx = sorted position). Then the EXISTING
 * `enqueueAnimation` places the per-clip holds + jobs (idempotent on the job
 * set, so a re-start after a top-up is safe and never double-charges).
 *
 * projects.voice_id = avatar.voice_id — the voice is LOCKED for every clip of
 * every version (fixes the "accent switches mid-video" defect class).
 */
import { and, eq } from 'drizzle-orm';
import { db as defaultDb } from '../../db/index.ts';
import { clips, frames, projects } from '../../db/tables.ts';
import { balance } from '../credits/ledger.ts';
import { unitPrice } from '../credits/stage-prices.ts';
import { enqueueAnimation } from '../projects/animation-stage.ts';
import { InsufficientCreditsError } from '../projects/image-stage.ts';
import type { AdProductionPort } from './service.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

export function createDbAdProduction(db: AnyDb = defaultDb): AdProductionPort {
  return {
    async startVersions({ caller, brief, avatars }) {
      const sortedBeats = [...brief.beats].sort((a, b) => a.idx - b.idx);

      // Pre-flight the WHOLE cost (2 versions × N beats × per_clip) before any
      // row is created, so an insufficient balance creates nothing.
      const perClip = await unitPrice(db, 'animation');
      const total = perClip * sortedBeats.length * 2;
      const available = await db.transaction((tx: AnyDb) => balance(tx, caller.userId));
      if (available < total) throw new InsufficientCreditsError(total, available);

      const out: Partial<Record<'projectV1Id' | 'projectV2Id', string>> = {};
      for (const [versionLabel, avatar] of [
        ['V1', avatars.v1],
        ['V2', avatars.v2],
      ] as const) {
        // Idempotent: reuse an already-created project for (brief, version).
        const existing = await db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.adBriefId, brief.id), eq(projects.versionLabel, versionLabel)))
          .limit(1);

        let projectId = existing[0]?.id as string | undefined;
        if (!projectId) {
          projectId = await db.transaction(async (tx: AnyDb) => {
            const [project] = await tx
              .insert(projects)
              .values({
                userId: caller.userId,
                prompt: brief.title,
                status: 'composing',
                audioMode: 'tts',
                script: sortedBeats.map((b) => b.voLine).join('\n'),
                voiceId: avatar.voiceId,
                locale: avatar.locale,
                gender: avatar.gender,
                adBriefId: brief.id,
                versionLabel,
                avatarId: avatar.id,
              })
              .returning();
            const [frame] = await tx
              .insert(frames)
              .values({
                projectId: project.id,
                idx: 0,
                imageRef: avatar.imageRef,
                caption: avatar.name,
                status: 'completed',
              })
              .returning();
            await tx.insert(clips).values(
              sortedBeats.map((beat, orderIdx) => ({
                frameId: frame.id,
                script: beat.voLine,
                orderIdx,
                status: 'pending' as const,
                attempt: 0,
              })),
            );
            return project.id as string;
          });
        }

        // Places the per-clip holds + jobs; idempotent (already_enqueued) when
        // jobs exist, so re-start after a top-up is safe.
        await enqueueAnimation(db, { caller, projectId });

        if (versionLabel === 'V1') out.projectV1Id = projectId;
        else out.projectV2Id = projectId;
      }

      return {
        projectV1Id: out.projectV1Id as string,
        projectV2Id: out.projectV2Id as string,
      };
    },
  };
}
```

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/ads/`
Expected: unit-тесты PASS; db test SKIP без Postgres / PASS с Postgres (после Task 8 — payload assertions пройдут; до Task 8 два assertion про resolution/aspectRatio упадут — это ожидаемо, Task 8 их зелёнит; можно выполнять Task 6 и 8 в любом порядке).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/ads/production.ts apps/api/src/modules/ads/production.db.test.ts
git commit -m "feat(api): ad production V1/V2 fan-out"
```

---

### Task 7: Ads routes + photo store + app wiring

**Files:**
- Create: `apps/api/src/modules/ads/photo-store.ts`
- Create: `apps/api/src/modules/ads/routes.ts`
- Test: `apps/api/src/modules/ads/ads-routes.test.ts`
- Modify: `apps/api/src/app.ts`

**Interfaces:**
- Consumes: Task 5 (`createAdsService`, `AdsService`, `PhotoStore`), Task 3 (схемы), `requireAuth` из auth, `getProviders` из `config/providers.ts`.
- Produces: HTTP API `/ads/*` (для плана 3 web UI): `POST /ads/avatars/photo`, `POST /ads/avatars`, `GET /ads/avatars`, `POST /ads/avatars/:id/approve|reject`, `POST /ads/briefs`, `GET /ads/briefs`, `GET /ads/briefs/:id`, `PUT /ads/briefs/:id`, `POST /ads/briefs/:id/start`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/ads-routes.test.ts`:

```ts
/**
 * HTTP acceptance tests for the ads routes (GCO ad-mode).
 * Real Elysia routes via app.handle against the in-memory repo + fake
 * production + fake photo store. Zero DB, zero paid API.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import type { AdBeat } from '@coji/shared/compliance';
import { createInMemoryAdsRepository } from './repository.ts';
import { adsRoutes } from './routes.ts';
import type { AdBriefDto, AvatarDto } from './schema.ts';
import { type AdProductionPort, createAdsService } from './service.ts';

function cleanBeats(): AdBeat[] {
  return [
    { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Okay, I have to show you guys something real quick before my laundry is done.', avatarAction: 'talks to camera', uiTemplate: 'none' },
    { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'I finally downloaded this app called Game Cashouts and it actually works.', avatarAction: 'holds phone', uiTemplate: 'none' },
    { idx: 3, timeFrom: 14, timeTo: 21, voLine: 'You just play simple little games while you wait, and it adds up over time.', avatarAction: 'plays on phone', uiTemplate: 'none' },
    { idx: 4, timeFrom: 21, timeTo: 28, voLine: 'Last week I cashed out for the first time and it felt unreal honestly.', avatarAction: 'smiles', uiTemplate: 'none' },
    { idx: 5, timeFrom: 28, timeTo: 35, voLine: 'Let me show you the balance on my screen right here, see that?', avatarAction: 'shows phone', uiTemplate: 'balance' },
    { idx: 6, timeFrom: 35, timeTo: 42, voLine: 'The cashout took like a day to hit my account, super smooth process.', avatarAction: 'talks', uiTemplate: 'none' },
    { idx: 7, timeFrom: 42, timeTo: 49, voLine: 'And here is the PayPal notification, it literally just came through.', avatarAction: 'shows phone', uiTemplate: 'paypal' },
    { idx: 8, timeFrom: 49, timeTo: 55, voLine: 'If you want to try it, the download is free and takes ten seconds.', avatarAction: 'points down', uiTemplate: 'none' },
    { idx: 9, timeFrom: 55, timeTo: 59, voLine: 'Seriously, just check it out and thank me later, okay?', avatarAction: 'waves', uiTemplate: 'none' },
  ];
}

function cleanBriefBody() {
  return {
    title: 'Big Secret',
    platform: 'applovin',
    balanceCents: 4200,
    endCardSlogan: 'Play. Win. Cash out.',
    musicRef: 'music/t.mp3',
    beats: cleanBeats(),
  };
}

function buildApp() {
  const productionCalls: { briefId: string }[] = [];
  const production: AdProductionPort = {
    async startVersions({ brief }) {
      productionCalls.push({ briefId: brief.id });
      return {
        projectV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
        projectV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
      };
    },
  };
  const service = createAdsService(createInMemoryAdsRepository(), production);
  const app = new Elysia().use(
    adsRoutes(service, { async put: () => ({ imageRef: 'avatars/fake.png' }) }),
  );
  return { app, productionCalls };
}

function authHeaders(userId?: string): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (userId) h['x-user-id'] = userId;
  return h;
}

let ctx: ReturnType<typeof buildApp>;

beforeEach(() => {
  ctx = buildApp();
});

async function newBrief(userId = 'owner', body: Record<string, unknown> = cleanBriefBody()) {
  const res = await ctx.app.handle(
    new Request('http://localhost/ads/briefs', {
      method: 'POST',
      headers: authHeaders(userId),
      body: JSON.stringify(body),
    }),
  );
  return { res, brief: (await res.json()) as AdBriefDto };
}

async function newApprovedAvatar(userId = 'owner', name = 'A'): Promise<AvatarDto> {
  const created = await ctx.app.handle(
    new Request('http://localhost/ads/avatars', {
      method: 'POST',
      headers: authHeaders(userId),
      body: JSON.stringify({ name, imageRef: `avatars/${name}.png`, voiceId: `voice_${name}` }),
    }),
  );
  const avatar = (await created.json()) as AvatarDto;
  const approved = await ctx.app.handle(
    new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
      method: 'POST',
      headers: authHeaders(userId),
    }),
  );
  return (await approved.json()) as AvatarDto;
}

describe('POST /ads/briefs', () => {
  test('clean brief → 200 + ready', async () => {
    const { res, brief } = await newBrief();
    expect(res.status).toBe(200);
    expect(brief.status).toBe('ready');
    expect(brief.lintViolations).toEqual([]);
  });

  test('banned phrase → 200 + lint_failed with violations', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'It is basically easy money while you wait.';
    const { res, brief } = await newBrief('owner', body);
    expect(res.status).toBe(200);
    expect(brief.status).toBe('lint_failed');
    expect(brief.lintViolations!.some((v) => v.rule === 'banned_phrase')).toBe(true);
  });

  test('invalid body → 422; unauthenticated → 401', async () => {
    const bad = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ title: 'x' }),
      }),
    );
    expect(bad.status).toBe(422);
    const anon = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cleanBriefBody()),
      }),
    );
    expect(anon.status).toBe(401);
  });
});

describe('GET /ads/briefs + /:id', () => {
  test('list is owner-scoped; cross-user get → 404; unknown → 404', async () => {
    const { brief } = await newBrief('owner');
    const list = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', { headers: authHeaders('owner') }),
    );
    expect(((await list.json()) as AdBriefDto[]).length).toBe(1);
    const foreign = await ctx.app.handle(
      new Request('http://localhost/ads/briefs', { headers: authHeaders('attacker') }),
    );
    expect(((await foreign.json()) as AdBriefDto[]).length).toBe(0);
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}`, { headers: authHeaders('attacker') }),
    );
    expect(cross.status).toBe(404);
    const unknown = await ctx.app.handle(
      new Request('http://localhost/ads/briefs/00000000-0000-0000-0000-000000000099', {
        headers: authHeaders('owner'),
      }),
    );
    expect(unknown.status).toBe(404);
  });
});

describe('PUT /ads/briefs/:id', () => {
  test('update re-lints (fix → ready)', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'easy money, seriously.';
    const { brief } = await newBrief('owner', body);
    expect(brief.status).toBe('lint_failed');
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}`, {
        method: 'PUT',
        headers: authHeaders('owner'),
        body: JSON.stringify({ beats: cleanBeats() }),
      }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as AdBriefDto).status).toBe('ready');
  });
});

describe('POST /ads/briefs/:id/start', () => {
  test('lint_failed brief → 409', async () => {
    const body = cleanBriefBody();
    body.beats[1]!.voLine = 'easy money, seriously.';
    const { brief } = await newBrief('owner', body);
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({
          avatarV1Id: 'aaaaaaaa-0000-0000-0000-000000000001',
          avatarV2Id: 'aaaaaaaa-0000-0000-0000-000000000002',
        }),
      }),
    );
    expect(res.status).toBe(409);
  });

  test('same avatar twice → 422; pending avatar → 422', async () => {
    const { brief } = await newBrief();
    const a = await newApprovedAvatar('owner', 'A1');
    const same = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a.id, avatarV2Id: a.id }),
      }),
    );
    expect(same.status).toBe(422);

    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'P', imageRef: 'avatars/p.png', voiceId: 'vp' }),
      }),
    );
    const pending = (await created.json()) as AvatarDto;
    const pendRes = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a.id, avatarV2Id: pending.id }),
      }),
    );
    expect(pendRes.status).toBe(422);
  });

  test('success → 200 + project ids; production port called; brief in_production', async () => {
    const { brief } = await newBrief();
    const a1 = await newApprovedAvatar('owner', 'A1');
    const a2 = await newApprovedAvatar('owner', 'A2');
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/start`, {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ avatarV1Id: a1.id, avatarV2Id: a2.id }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { projectV1Id: string; projectV2Id: string; status: string };
    expect(body.status).toBe('in_production');
    expect(body.projectV1Id).toBe('aaaaaaaa-0000-0000-0000-000000000001');
    expect(ctx.productionCalls).toEqual([{ briefId: brief.id }]);
  });
});

describe('avatars routes', () => {
  test('create → pending; approve → approved; photo upload → imageRef; bad type → 415', async () => {
    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'Nassir', imageRef: 'avatars/1.png', voiceId: 'v1' }),
      }),
    );
    expect(created.status).toBe(200);
    const avatar = (await created.json()) as AvatarDto;
    expect(avatar.status).toBe('pending');

    const approved = await ctx.app.handle(
      new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
        method: 'POST',
        headers: authHeaders('owner'),
      }),
    );
    expect(((await approved.json()) as AvatarDto).status).toBe('approved');

    const photo = await ctx.app.handle(
      new Request('http://localhost/ads/avatars/photo', {
        method: 'POST',
        headers: { 'content-type': 'image/png', 'x-user-id': 'owner' },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }),
    );
    expect(photo.status).toBe(200);
    expect(((await photo.json()) as { imageRef: string }).imageRef).toBe('avatars/fake.png');

    const badType = await ctx.app.handle(
      new Request('http://localhost/ads/avatars/photo', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-user-id': 'owner' },
        body: 'hello',
      }),
    );
    expect(badType.status).toBe(415);
  });

  test('cross-user approve → 404; unauthenticated list → 401', async () => {
    const created = await ctx.app.handle(
      new Request('http://localhost/ads/avatars', {
        method: 'POST',
        headers: authHeaders('owner'),
        body: JSON.stringify({ name: 'N', imageRef: 'avatars/1.png', voiceId: 'v1' }),
      }),
    );
    const avatar = (await created.json()) as AvatarDto;
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/avatars/${avatar.id}/approve`, {
        method: 'POST',
        headers: authHeaders('attacker'),
      }),
    );
    expect(cross.status).toBe(404);
    const anon = await ctx.app.handle(new Request('http://localhost/ads/avatars'));
    expect(anon.status).toBe(401);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/ads-routes.test.ts`
Expected: FAIL — `Cannot find module "./routes.ts"`.

- [ ] **Step 3: Write the implementation**

`apps/api/src/modules/ads/photo-store.ts`:

```ts
/**
 * Avatar photo store (GCO ad-mode) — persists an uploaded reference photo to
 * object storage and returns its key (avatars.image_ref). The PhotoStore port
 * lives in ./service.ts; acceptance tests inject a fake (zero disk in CI).
 */
import { randomUUID } from 'node:crypto';
import { getProviders } from '../../config/providers.ts';
import type { PhotoStore } from './service.ts';

export function createStoragePhotoStore(): PhotoStore {
  return {
    async put(bytes, contentType) {
      const ext =
        contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
      const key = `avatars/${randomUUID()}.${ext}`;
      await getProviders().storage.put(key, bytes, contentType);
      return { imageRef: key };
    },
  };
}
```

`apps/api/src/modules/ads/routes.ts`:

```ts
/**
 * Ads routes (GCO ad-mode) — mounted on the literal Eden .use() chain.
 * Prefix /ads: avatar library (photo upload + CRUD + approve/reject) and ad
 * briefs (CRUD with the compliance lint on every save + start V1/V2).
 * TypeBox schemas (./schema.ts) drive validation + OpenAPI; every route
 * resolves the caller via requireAuth and reads through the service, which
 * enforces the ownership guard.
 */
import { Elysia, t } from 'elysia';
import { OwnershipError, UnauthenticatedError, requireAuth } from '../auth/context.ts';
import { createStoragePhotoStore } from './photo-store.ts';
import {
  AdBriefListSchema,
  AdBriefSchema,
  AvatarListSchema,
  AvatarPhotoResponseSchema,
  AvatarSchema,
  CreateAdBriefBodySchema,
  CreateAvatarBodySchema,
  StartVersionsBodySchema,
  StartVersionsResponseSchema,
  UpdateAdBriefBodySchema,
} from './schema.ts';
import type { AdsService, PhotoStore } from './service.ts';

const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export function adsRoutes(service: AdsService, photoStore: PhotoStore = createStoragePhotoStore()) {
  return (
    new Elysia({ name: 'ads', prefix: '/ads' })
      .onError(({ error, set }) => {
        // Map domain errors to HTTP status codes (same pattern as projects).
        const status = (error as { status?: number }).status;
        if (
          error instanceof UnauthenticatedError ||
          error instanceof OwnershipError ||
          typeof status === 'number'
        ) {
          set.status = status ?? 500;
          return { error: (error as Error).message };
        }
        return undefined;
      })
      // --- Avatar library ---
      .post(
        '/avatars/photo',
        async ({ request, set }) => {
          await requireAuth(request.headers);
          const contentType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim();
          if (!ALLOWED_PHOTO_TYPES.includes(contentType)) {
            set.status = 415;
            return { error: `unsupported content-type '${contentType}' (jpeg/png/webp only)` };
          }
          const bytes = new Uint8Array(await request.arrayBuffer());
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) {
            set.status = 413;
            return { error: 'photo must be between 1 byte and 10 MB' };
          }
          return photoStore.put(bytes, contentType);
        },
        {
          response: { 200: AvatarPhotoResponseSchema },
          detail: { summary: 'Upload an avatar reference photo', tags: ['ads'] },
        },
      )
      .post(
        '/avatars',
        async ({ body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.createAvatar(caller, body);
        },
        {
          body: CreateAvatarBodySchema,
          response: AvatarSchema,
          detail: { summary: 'Create an avatar (pending approval)', tags: ['ads'] },
        },
      )
      .get(
        '/avatars',
        async ({ request }) => {
          const caller = await requireAuth(request.headers);
          return service.listAvatars(caller);
        },
        {
          response: AvatarListSchema,
          detail: { summary: 'List the caller’s avatars', tags: ['ads'], mcp: true },
        },
      )
      .post(
        '/avatars/:id/approve',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.setAvatarStatus(caller, params.id, 'approved');
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AvatarSchema,
          detail: { summary: 'Approve an avatar (usable in briefs)', tags: ['ads'] },
        },
      )
      .post(
        '/avatars/:id/reject',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.setAvatarStatus(caller, params.id, 'rejected');
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AvatarSchema,
          detail: { summary: 'Reject an avatar (blocked from briefs)', tags: ['ads'] },
        },
      )
      // --- Ad briefs ---
      .post(
        '/briefs',
        async ({ body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.createBrief(caller, body);
        },
        {
          body: CreateAdBriefBodySchema,
          response: AdBriefSchema,
          detail: { summary: 'Create an ad brief (compliance lint runs on save)', tags: ['ads'] },
        },
      )
      .get(
        '/briefs',
        async ({ request }) => {
          const caller = await requireAuth(request.headers);
          return service.listBriefs(caller);
        },
        {
          response: AdBriefListSchema,
          detail: { summary: 'List the caller’s ad briefs', tags: ['ads'], mcp: true },
        },
      )
      .get(
        '/briefs/:id',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.getBrief(caller, params.id);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AdBriefSchema,
          detail: { summary: 'Get an ad brief (owner only)', tags: ['ads'], mcp: true },
        },
      )
      .put(
        '/briefs/:id',
        async ({ params, body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.updateBrief(caller, params.id, body);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          body: UpdateAdBriefBodySchema,
          response: AdBriefSchema,
          detail: { summary: 'Update an ad brief (re-runs the lint)', tags: ['ads'] },
        },
      )
      .post(
        '/briefs/:id/start',
        async ({ params, body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.start(caller, params.id, body);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          body: StartVersionsBodySchema,
          response: StartVersionsResponseSchema,
          detail: {
            summary: 'Start V1/V2 production (2 projects + animation jobs)',
            tags: ['ads'],
          },
        },
      )
  );
}
```

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/ads/`
Expected: PASS (acceptance + service + schema).

- [ ] **Step 5: Wire into app.ts**

В `apps/api/src/app.ts`:

1) Импорты (рядом с остальными module-импортами):

```ts
import { createDbAdProduction } from './modules/ads/production.ts';
import { createDbAdsRepository } from './modules/ads/repository.ts';
import { adsRoutes } from './modules/ads/routes.ts';
import { createAdsService } from './modules/ads/service.ts';
```

2) Wiring (после `const billingService = …`):

```ts
// GCO ad-mode: avatar library + briefs with compliance lint + V1/V2 production.
const adsService = createAdsService(createDbAdsRepository(), createDbAdProduction());
```

3) В literal `.use()` chain — после `.use(voicesRoutes())` добавить:

```ts
  .use(adsRoutes(adsService))
```

4) OpenAPI tags (в `documentation.tags` после тега `projects`):

```ts
          { name: 'ads', description: 'GCO ad production (avatars + briefs)' },
```

Run: `bun run --filter '@coji/api' typecheck`
Expected: clean (в т.ч. Eden-типы; web typecheck прогоняется в Task 9).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/ads/photo-store.ts apps/api/src/modules/ads/routes.ts apps/api/src/modules/ads/ads-routes.test.ts apps/api/src/app.ts
git commit -m "feat(api): /ads routes — avatar library + briefs + start V1/V2"
```

---

### Task 8: resolution/aspectRatio через animation payload → runner submit

**Files:**
- Modify: `apps/api/src/modules/projects/animation-stage.ts` (3 места payload + helper)
- Modify: `apps/api/src/modules/jobs/runner.ts` (animation submit)
- Test: `apps/api/src/modules/jobs/runner-animation-submit.test.ts`

**Interfaces:**
- Consumes: `AnimationSubmitInput.resolution/aspectRatio` (уже есть в seam, `packages/shared/src/providers/types.ts`).
- Produces: `animationVideoExtras(project: { quality: string }): { resolution: string; aspectRatio: string }` (export из animation-stage.ts); payload animation-джоб += `resolution`, `aspectRatio`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/jobs/runner-animation-submit.test.ts`:

```ts
/**
 * The runner passes resolution/aspectRatio from the animation job payload
 * through to the provider submit (GCO ad-mode needs 1080×1920 clips; the seam
 * already supports both, they just weren't wired). Legacy payloads without
 * the extras submit with undefined → provider defaults apply.
 */
import { describe, expect, test } from 'bun:test';
import type { AnimationSubmitInput, Providers } from '@coji/shared/providers';
import { animationVideoExtras } from '../projects/animation-stage.ts';
import { executeJob } from './runner.ts';

type JobArg = Parameters<typeof executeJob>[0];

function makeProviders(captured: { input?: AnimationSubmitInput }): Providers {
  return {
    image: {
      async generate() {
        return [];
      },
    },
    animation: {
      async submit(input: AnimationSubmitInput) {
        captured.input = input;
        return { externalId: 'ext_1' };
      },
      async fetchResult() {
        throw new Error('not used');
      },
    },
    render: {
      async render() {
        throw new Error('not used');
      },
    },
    storage: {
      async put() {
        throw new Error('not used');
      },
      async getSignedUrl() {
        throw new Error('not used');
      },
      async getBytes() {
        throw new Error('not used');
      },
      async getRange() {
        throw new Error('not used');
      },
      async exists() {
        throw new Error('not used');
      },
    },
  } as unknown as Providers;
}

const baseJob = {
  id: '00000000-0000-0000-0000-0000000000j1'.replace('j1', '01'),
  kind: 'animation',
  externalId: null,
  attempts: 0,
  payload: {
    clipId: 'c1',
    frameRef: 'frames/0.png',
    audio: { mode: 'tts', script: 'hi', voiceId: 'v1' },
  },
} as unknown as JobArg;

describe('runner animation submit video params', () => {
  test('passes resolution/aspectRatio from the payload through to the provider', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    const job = {
      ...baseJob,
      payload: { ...baseJob.payload, resolution: '1080p', aspectRatio: '9:16' },
    } as unknown as JobArg;
    const outcome = await executeJob(job, makeProviders(captured));
    expect(outcome).toEqual({ kind: 'deferred', externalId: 'ext_1' });
    expect(captured.input?.resolution).toBe('1080p');
    expect(captured.input?.aspectRatio).toBe('9:16');
  });

  test('legacy payload without extras → undefined (provider defaults apply)', async () => {
    const captured: { input?: AnimationSubmitInput } = {};
    await executeJob(baseJob, makeProviders(captured));
    expect(captured.input?.resolution).toBeUndefined();
    expect(captured.input?.aspectRatio).toBeUndefined();
  });
});

describe('animationVideoExtras', () => {
  test('max → 1080p, draft → 720p, always 9:16', () => {
    expect(animationVideoExtras({ quality: 'max' })).toEqual({
      resolution: '1080p',
      aspectRatio: '9:16',
    });
    expect(animationVideoExtras({ quality: 'draft' })).toEqual({
      resolution: '720p',
      aspectRatio: '9:16',
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/jobs/runner-animation-submit.test.ts`
Expected: FAIL — `animationVideoExtras` не экспортирован из animation-stage.ts; submit-тесты падают (resolution undefined).

- [ ] **Step 3: Write the implementation**

В `apps/api/src/modules/projects/animation-stage.ts`:

1) После функции `animationIdempotencyKey` добавить:

```ts
/**
 * Video params embedded in every animation job payload (the product's output
 * is vertical 1080×1920; GCO ad-mode requires it explicitly). The runner
 * passes them through to the provider submit; providers that don't support
 * them ignore them (both fields are optional on the seam).
 */
export function animationVideoExtras(project: { quality: string }): {
  resolution: string;
  aspectRatio: string;
} {
  return { resolution: project.quality === 'draft' ? '720p' : '1080p', aspectRatio: '9:16' };
}
```

2) `enqueueAnimation` — в `payload:` джобы (после `audio,`) добавить:

```ts
            audio,
            ...animationVideoExtras(project),
```

3) `retryAnimationClip` — то же добавить в его `payload: { clipId, frameId, frameRef, audio }` →

```ts
        payload: { clipId, frameId, frameRef, audio, ...animationVideoExtras(project) },
```

4) `reanimateClip` — аналогично:

```ts
        payload: { clipId, frameId, frameRef, audio, ...animationVideoExtras(project) },
```

В `apps/api/src/modules/jobs/runner.ts` — в `case 'animation'` перед `providers.animation.submit({…})`:

```ts
        const resolution =
          typeof job.payload.resolution === 'string' ? job.payload.resolution : undefined;
        const aspectRatio =
          typeof job.payload.aspectRatio === 'string' ? job.payload.aspectRatio : undefined;
```

и в сам вызов submit добавить поля после `callbackId`:

```ts
          const { externalId } = await providers.animation.submit({
            frameRef,
            audio,
            callbackId: job.id, // encodes provider_jobs.id for the webhook
            resolution,
            aspectRatio,
          });
```

- [ ] **Step 4: Verify providers tolerate the optional fields**

Прогнать существующие provider-тесты (они мокают fetch и проверяют тела запросов):

Run: `bun test apps/api/src/providers/`
Expected: PASS без изменений. Если `heygen.ts`/`kling.ts` уже мапят `input.resolution` — отлично; если игнорируют — тоже допустимо на этом этапе (поля optional на seam). Менять провайдеров НЕ нужно, пока тесты зелёные.

- [ ] **Step 5: Run tests**

Run: `bun test apps/api/src/modules/jobs/ apps/api/src/modules/projects/`
Expected: PASS (включая новый runner-animation-submit.test.ts и существующие animation-stage тесты).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/projects/animation-stage.ts apps/api/src/modules/jobs/runner.ts apps/api/src/modules/jobs/runner-animation-submit.test.ts
git commit -m "feat(api): wire resolution/aspectRatio through animation jobs to provider submit"
```

---

### Task 9: Full verification

**Files:** — (только прогон; коммит, если появились stray-изменения)

- [ ] **Step 1: Typecheck (all workspaces)**

Run: `bun run typecheck`
Expected: clean (web typecheck идёт с `NODE_OPTIONS=--max-old-space-size=4096` — уже в script).

- [ ] **Step 2: Lint**

Run: `bun run lint`
Expected: clean (biome). Замечания — исправить точечно, без реформата чужих файлов.

- [ ] **Step 3: Full test suite**

Run: `bun run test`
Expected: PASS, ноль FAIL. DB-gated сьюты SKIP без Postgres — это норма; если у вас поднят локальный Postgres (`TEST_DATABASE_URL`) — все `*.db.test.ts` тоже PASS.

- [ ] **Step 4: Final commit (если есть незакоммиченное)**

```bash
git status --short
# только если есть изменения из шагов 1–3:
git add -A
git commit -m "chore: ad-mode plan-1 verification fixes"
```

---

## Что дальше (не входит в этот план)

- **План 2 — render-оверлеи:** `adOverlay` в `RenderComposition`, ASS-субтитры, бегущая строка дисклеймера, музыка (amix), end card, UI-шаблоны (`uiTemplates` таблица + автоподстановка суммы), тех. QC (ffprobe → `failed_qc`), превью оверлеев в Remotion Player редактора.
- **План 3 — web UI:** форма брифа (VO-таблица), библиотека аватаров (upload + approve), статусы/нарушения линта, кнопка Start V1/V2, отображение QC-отчёта.
