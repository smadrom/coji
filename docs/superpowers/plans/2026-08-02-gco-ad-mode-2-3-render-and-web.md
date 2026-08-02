# GCO Ad-Mode — План 2+3: Render-оверлеи, тех. QC и Web UI

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Довести GCO ad-режим до готового compliant-видео и управления из веба: (A) рендер-оверлеи (ASS-субтитры, бегущая строка, музыка, end card, UI-шаблоны с автоподстановкой суммы) + детерминированный тех. QC готового mp4; (B) web UI: библиотека аватаров, список/редактор брифов с VO-таблицей и инлайн-нарушениями, старт V1/V2, отображение QC-фейла на done-экране; (C) полная верификация.

**Architecture:** Поверх плана 1 (`apps/api/src/modules/ads/`). `RenderComposition` получает опциональное `adOverlay`; `render-stage.buildComposition` строит его из брифа + реальных длительностей клипов для проектов с `projects.adBriefId != null`. `FfmpegRenderProvider` при наличии `adOverlay` расширяет filtergraph (без него — БАЙТ-В-БАЙТ старый путь). Тех. QC — в render-ветке runner'а после успешного провайдера; провал → `failed` + JSON `[{rule, expected, actual}]` в `failureMessage` (hold рефандится существующим путём). ffmpeg/ffprobe — через env-леверы → PATH → project-local бинари `ffmpeg-static`/`ffprobe-static`. Превью оверлеев — в Remotion Player редактора (данные через `GET /projects/:id/ad-overlay`).

**Tech Stack:** Bun, Elysia (+TypeBox), Drizzle + PostgreSQL, `@coji/shared`, React + Vite + Remotion Player, ffmpeg/ffprobe, bun:test, biome.

**Декомпозиция спеки:** объединённый план 2+3 (пользователь явно запросил один документ). Спека: `docs/superpowers/specs/2026-08-01-gco-ad-mode-design.md` (секции «Рендер: оверлеи», «Тех. QC», «Вне скоупа»). План 1 (backend: аватары, брифы, линт, старт) уже выполнен — этот план опирается на его API и код.

## Global Constraints

- Тесты: **bun:test** (НЕ vitest). DB-тесты — `*.db.test.ts` с `describe.skipIf(!hasTestDb())`, хелперы из `apps/api/src/db/testing.ts`. HTTP acceptance — `app.handle` с in-memory фейками (zero DB).
- **Ноль платных вызовов в CI**: только Noop-провайдеры / in-memory фейки. Тесты с реальным ffmpeg/ffprobe — СТРОГО gated на наличие бинаря (`describe.skipIf`).
- **UGC-путь рендера неизменен**: без `adOverlay` filtergraph/argv побайтово как сейчас; существующий `apps/api/src/providers/ffmpeg-render.test.ts` НЕ редактируется и должен остаться зелёным — это регрессионный страж.
- **`renderStatusEnum` не меняется**: QC-провал = `renders.status='failed'` + `failureMessage` = JSON-массив `[{rule, expected, actual}]` (спекино «failed_qc» свёрнуто в `failed` по решению пользователя).
- **Бинари ffmpeg/ffprobe**: порядок разрешения `FFMPEG_PATH`/`FFPROBE_PATH` env → PATH (`Bun.which`; Docker-образ ставит ffmpeg через apk — путь продолжает работать) → project-local `ffmpeg-static`/`ffprobe-static` → голое имя (ошибка spawn всплывёт как обычно).
- **Eden type spine**: literal `.use()` chain в `apps/api/src/app.ts` не сворачивать; новые роуты добавлять ТОЛЬКО внутрь существующих literal-цепочек (`projectsRoutes`, `adsRoutes`).
- TypeBox-схема — single source для routes; доменные ошибки — классы с `readonly status`; каждый route: `requireAuth` + ownership (`assertOwner`; чужой ресурс → 404).
- Деньги — integer **центы** (`balanceCents`); формат суммы для UI-вставок — `"$42.00"`.
- Все provider-job-driven изменения состояния — только через `applyJobResult` (QC-фейл идёт через него как обычный `failed`).
- Word-level таймингов нет: субтитры внутри клипа — чанки по 3–4 слова, тайминг пропорционален числу слов (допущение «равномерная речь», задокументировано в коде и спеке).
- Ad-оверлей строится только при экспорте в дефолтном порядке (без явной E1 clip-selection) — beats↔clips маппятся позиционно; с selection оверлей опускается (документировано).
- Web: чистые функции в `apps/web/src/lib/` + colocated `bun:test` (паттерн `autoTrim.test.ts`); компонентных тестов нет; `data-testid` на новых элементах.
- Commit-сообщения plain, без AI-атрибуции. Коммитим ТОЛЬКО файлы задачи.

## File Structure

**Create:**
- `apps/api/src/scripts/seed-ui-templates.ts` — идемпотентный сид ui_templates (+ placeholder PNG через jimp).
- `apps/api/src/modules/ads/ui-templates.db.test.ts` — gated round-trip таблицы.
- `packages/shared/src/subtitles/index.ts` — чанкинг субтитров, `subtitleAtSeconds`, генератор ASS.
- `packages/shared/src/subtitles/index.test.ts`
- `apps/api/src/modules/ads/ad-overlay.ts` — чистый `buildAdOverlay` + DB-loader `loadAdOverlayForProject`.
- `apps/api/src/modules/ads/ad-overlay.test.ts`
- `apps/api/src/providers/ffmpeg-render-ad.test.ts` — argv/filter-тесты ad-графа (fake ffmpeg).
- `apps/api/src/providers/ffmpeg-render.smoke.test.ts` — real-ffmpeg smoke (gated).
- `apps/api/src/modules/jobs/render-qc.ts` — тех. QC (ffprobe + volumedetect + чистый `evaluateQc`).
- `apps/api/src/modules/jobs/render-qc.test.ts`
- `apps/api/src/modules/jobs/runner-render-qc.test.ts` — unit интеграции QC в render-ветку runner'а.
- `apps/api/src/modules/projects/render-stage-ad.db.test.ts` — gated: adOverlay в payload + failureMessage в read-модели.
- `apps/api/src/providers/ffmpeg-bin.ts` — разрешение бинарей (env → PATH → packaged).
- `apps/api/src/providers/ffmpeg-bin.test.ts`
- `apps/api/src/modules/projects/ad-overlay-route.test.ts` — acceptance `GET /projects/:id/ad-overlay`.
- `apps/web/src/AvatarsScreen.tsx`, `apps/web/src/BriefsScreen.tsx`, `apps/web/src/BriefEditorScreen.tsx`
- `apps/web/src/lib/briefBeats.ts` + `apps/web/src/lib/briefBeats.test.ts`
- `apps/web/src/lib/parseQcReport.ts` + `apps/web/src/lib/parseQcReport.test.ts`

**Modify:**
- `apps/api/src/db/tables.ts` — `uiTemplateKindEnum`, `uiTemplates`, типы.
- `apps/api/src/db/testing.ts` — truncateAll += ui_templates.
- `apps/api/drizzle/0012_*.sql` (+meta) — сгенерированная миграция.
- `apps/api/package.json` — скрипт `db:seed:ui-templates`; deps `ffmpeg-static`, `ffprobe-static` (Task 7).
- `packages/shared/src/providers/types.ts` — `RenderAdOverlay` и ко; `RenderComposition.adOverlay`.
- `packages/shared/src/providers/index.ts` — barrel += новые типы.
- `packages/shared/package.json` — export subpath `./subtitles`.
- `apps/api/src/providers/ffmpeg-render.ts` — ad-граф; UGC-ветка сохранена.
- `apps/api/src/modules/projects/render-stage.ts` — adOverlay в composition; failureMessage в `getProjectRender`; стабильный порядок клипов.
- `apps/api/src/modules/projects/schema.ts` — `RenderStatusSchema.failureMessage`; `ProjectViewSchema` += `adBriefId`/`versionLabel` + failureMessage в render-объекте.
- `apps/api/src/modules/jobs/runner.ts` — QC в render-ветке + `deps.runQc`.
- `apps/api/src/config/providers.ts` — ffmpegPath через `resolveFfmpegPath()`.
- `apps/api/Dockerfile` — += `ttf-freefont`.
- `.env.example` — закомментированные `FFMPEG_PATH`/`FFPROBE_PATH`.
- `apps/api/src/modules/projects/service.ts` — `ProjectRecord` += adBriefId/versionLabel; `RenderStagePort.adOverlay?`; метод `adOverlay`.
- `apps/api/src/modules/projects/repository.ts` — маппинг adBriefId/versionLabel.
- `apps/api/src/modules/projects/routes.ts` — `GET /:id/ad-overlay`.
- `apps/api/src/modules/ads/schema.ts` — `AdOverlaySchema`; `AvatarSchema.imageUrl`; `AdVersionProjectSchema`.
- `apps/api/src/modules/ads/service.ts` — `signPhoto` опция; `AdProductionPort.versionProjects`; метод `versionProjects`.
- `apps/api/src/modules/ads/service.test.ts`, `ads-routes.test.ts`, `production.db.test.ts` — под новый метод порта + imageUrl.
- `apps/api/src/modules/ads/production.ts` — `versionProjects`.
- `apps/api/src/modules/ads/routes.ts` — `GET /ads/briefs/:id/projects`.
- `apps/web/src/api.ts` — обёртки ads + `getAdOverlay`; `RenderStatus.failureMessage`; `ProjectDetailWithFrames` += adBriefId.
- `apps/web/src/editor-composition.tsx` — оверлеи в превью.
- `apps/web/src/EditorScreen.tsx` — загрузка overlay, inputProps, длительность с end card.
- `apps/web/src/App.tsx`, `apps/web/src/AppHeader.tsx` — роуты + навигация.
- `apps/web/src/ProjectScreen.tsx` — QC-отчёт на done-экране.

---

### Task 1: Таблица `ui_templates` + миграция + сид

**Files:**
- Modify: `apps/api/src/db/tables.ts`
- Modify: `apps/api/src/db/testing.ts`
- Create: `apps/api/drizzle/0012_*.sql` + meta (generated)
- Create: `apps/api/src/scripts/seed-ui-templates.ts`
- Modify: `apps/api/package.json` (script)
- Test: `apps/api/src/modules/ads/ui-templates.db.test.ts` (gated)

**Interfaces:**
- Consumes: существующие конвенции tables.ts / seed-dev.ts; jimp (уже dep `@coji/api`).
- Produces: таблица `ui_templates` (`id`, `kind 'balance'|'paypal'` UNIQUE, `image_ref`, `text_region` jsonb `{x,y,fontSize}`, `created_at`); тип `UiTemplate`; скрипт `bun run db:seed:ui-templates`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/ads/ui-templates.db.test.ts`:

```ts
/**
 * DB round-trip for ui_templates (GCO ad-mode UI inserts).
 * GATED on TEST_DATABASE_URL / DATABASE_URL; skipped without a Postgres.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { uiTemplates } from '../../db/tables.ts';
import { type TestDb, applyMigrations, hasTestDb, openTestDb, truncateAll } from '../../db/testing.ts';

const RUN = hasTestDb();

describe.skipIf(!RUN)('ui_templates table (DB-backed)', () => {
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

  test('insert → select round-trip preserves kind + jsonb textRegion', async () => {
    const region = { x: 120, y: 1430, fontSize: 84 };
    const [row] = await db
      .insert(uiTemplates)
      .values({ kind: 'balance', imageRef: 'ui-templates/balance.png', textRegion: region })
      .returning();
    expect(row!.kind).toBe('balance');
    expect(row!.textRegion).toEqual(region);
    expect(row!.createdAt).toBeInstanceOf(Date);
    const found = await db.select().from(uiTemplates).where(eq(uiTemplates.kind, 'balance'));
    expect(found).toHaveLength(1);
  });

  test('kind is unique (one template per kind)', async () => {
    const base = { kind: 'paypal' as const, imageRef: 'ui-templates/paypal.png', textRegion: { x: 1, y: 2, fontSize: 3 } };
    await db.insert(uiTemplates).values(base);
    await expect(db.insert(uiTemplates).values(base)).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/ui-templates.db.test.ts`
Expected: FAIL — `uiTemplates` не экспортирован из tables.ts (или `relation "ui_templates" does not exist` при локальном Postgres).

- [ ] **Step 3: Extend tables.ts + truncateAll**

В `apps/api/src/db/tables.ts`:

1) Enums (после `adBriefStatusEnum`):

```ts
/** UI-insert template kind (fullscreen PNG + auto-filled amount region). */
export const uiTemplateKindEnum = pgEnum('ui_template_kind', ['balance', 'paypal']);
```

2) Таблица (после `adBriefs`):

```ts
/**
 * UI-insert templates (GCO ad-mode): a fullscreen PNG backdrop per kind plus
 * the region where the render burns the amount text (auto-filled from
 * ad_briefs.balance_cents). One row per kind (UNIQUE), seeded by
 * src/scripts/seed-ui-templates.ts.
 */
export const uiTemplates = pgTable('ui_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  kind: uiTemplateKindEnum('kind').notNull().unique(),
  /** Fullscreen template PNG — the object-storage KEY. */
  imageRef: text('image_ref').notNull(),
  /** Where the amount text is drawn: absolute px on the 1080×1920 canvas. */
  textRegion: jsonb('text_region').$type<{ x: number; y: number; fontSize: number }>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
```

3) Inferred types (рядом с `Avatar`/`AdBrief`):

```ts
export type UiTemplate = typeof uiTemplates.$inferSelect;
export type NewUiTemplate = typeof uiTemplates.$inferInsert;
```

В `apps/api/src/db/testing.ts` — заменить строку TRUNCATE:

```ts
  await client`TRUNCATE TABLE credit_ledger, provider_jobs, renders, clips, frames, stage_prices, projects, ad_briefs, avatars, ui_templates RESTART IDENTITY CASCADE`;
```

- [ ] **Step 4: Generate the migration + run the test**

Run: `cd apps/api && bun run db:generate`
Expected: создан `apps/api/drizzle/0012_<random_name>.sql` (+ meta snapshot) с `CREATE TABLE ui_templates`, enum `ui_template_kind`, UNIQUE на `kind`.
Run: `bun test apps/api/src/modules/ads/ui-templates.db.test.ts`
Expected: SKIP без Postgres; PASS с `TEST_DATABASE_URL`.
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean.

- [ ] **Step 5: Seed script**

`apps/api/src/scripts/seed-ui-templates.ts`:

```ts
/**
 * Idempotent seed for the GCO ui_templates (balance / paypal overlay PNGs).
 * Mirrors seed-dev.ts: DATABASE_URL required, production + non-localhost
 * guards, raw postgres-js, ON CONFLICT upsert.
 *
 * Placeholder PNGs (1080×1920 transparent canvas with a filled card rect —
 * real artwork can replace them later without a code change) are generated
 * with jimp and written into the LOCAL storage dir so `image_ref` resolves
 * under STORAGE_PROVIDER=local-fs. For S3-backed dev envs, upload the PNGs
 * manually (the script still upserts the rows and prints the expected keys).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Jimp } from 'jimp';
import postgres from 'postgres';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('db:seed:ui-templates is disabled when NODE_ENV=production');
}

const hostname = new URL(databaseUrl).hostname;
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(hostname) && process.env.ALLOW_DEV_SEED !== 'true') {
  throw new Error(
    `Refusing to seed non-local database host '${hostname}'. Set ALLOW_DEV_SEED=true only if this is intentional.`,
  );
}

const storageProvider = process.env.STORAGE_PROVIDER || 'local-fs';
const storageDir = process.env.STORAGE_LOCAL_DIR || '.storage';

const TEMPLATES = [
  {
    kind: 'balance',
    imageRef: 'ui-templates/balance.png',
    // Card in the lower third; the amount is drawn large inside it.
    textRegion: { x: 140, y: 1420, fontSize: 84 },
    card: { x: 90, y: 1320, w: 900, h: 300 },
    color: 0x14213dff,
  },
  {
    kind: 'paypal',
    imageRef: 'ui-templates/paypal.png',
    textRegion: { x: 140, y: 1420, fontSize: 84 },
    card: { x: 90, y: 1320, w: 900, h: 300 },
    color: 0x003087ff,
  },
] as const;

async function writePlaceholderPng(t: (typeof TEMPLATES)[number]): Promise<void> {
  const img = new Jimp({ width: 1080, height: 1920, color: 0x00000000 });
  const card = new Jimp({ width: t.card.w, height: t.card.h, color: t.color });
  img.composite(card, t.card.x, t.card.y);
  const buf = await img.getBuffer('image/png');
  await mkdir(join(storageDir, 'ui-templates'), { recursive: true });
  await writeFile(join(storageDir, t.imageRef), buf);
}

const sql = postgres(databaseUrl, { prepare: false, max: 1 });

try {
  for (const t of TEMPLATES) {
    if (storageProvider === 'local-fs') {
      await writePlaceholderPng(t);
    } else {
      console.log(`STORAGE_PROVIDER=${storageProvider}: upload '${t.imageRef}' manually.`);
    }
    await sql.unsafe(
      `INSERT INTO ui_templates (kind, image_ref, text_region)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (kind) DO UPDATE
         SET image_ref = EXCLUDED.image_ref,
             text_region = EXCLUDED.text_region`,
      [t.kind, t.imageRef, JSON.stringify(t.textRegion)],
    );
  }
  console.log('Seeded ui_templates (balance, paypal).');
} finally {
  await sql.end();
}
```

`apps/api/package.json` — в `scripts` после `db:seed:dev`:

```json
    "db:seed:dev": "bun run src/scripts/seed-dev.ts",
    "db:seed:ui-templates": "bun run src/scripts/seed-ui-templates.ts"
```

Run: `cd apps/api && bun run db:seed:ui-templates` (с локальным Postgres)
Expected: `Seeded ui_templates (balance, paypal).`; файлы `.storage/ui-templates/*.png` созданы. Без Postgres — ошибка подключения (скрипт не тестируется в CI; gated db-тест выше покрывает таблицу).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/db/tables.ts apps/api/src/db/testing.ts apps/api/drizzle/ apps/api/src/scripts/seed-ui-templates.ts apps/api/package.json apps/api/src/modules/ads/ui-templates.db.test.ts
git commit -m "feat(api): ui_templates table + seed script (GCO ad UI inserts)"
```

---

### Task 2: `adOverlay` типы + чанкинг субтитров/ASS (shared) + построитель оверлея

**Files:**
- Modify: `packages/shared/src/providers/types.ts`, `packages/shared/src/providers/index.ts`, `packages/shared/package.json`
- Create: `packages/shared/src/subtitles/index.ts`
- Test: `packages/shared/src/subtitles/index.test.ts`
- Create: `apps/api/src/modules/ads/ad-overlay.ts`
- Test: `apps/api/src/modules/ads/ad-overlay.test.ts`

**Interfaces:**
- Consumes: Task 1 (`uiTemplates`); `AdBeat` из `@coji/shared/compliance`; `clipBrowserUrl` (Task 5 передаст как `sign`).
- Produces (на это rely later tasks):
  - `RenderSubtitle`, `RenderEndCard`, `RenderUiOverlay`, `RenderAdOverlay`; `RenderComposition.adOverlay?` (`@coji/shared/providers`)
  - `chunkSubtitleText`, `chunkSubtitles`, `subtitleAtSeconds`, `assTimestamp`, `buildAssDocument`, `SUBTITLE_CHUNK_MAX_WORDS` (`@coji/shared/subtitles`)
  - `buildAdOverlay`, `loadAdOverlayForProject`, `effectiveClipSeconds`, `formatAmountCents`, `AD_END_CARD_SECONDS` (`modules/ads/ad-overlay.ts`)

- [ ] **Step 1: Write the failing test (subtitles)**

`packages/shared/src/subtitles/index.test.ts`:

```ts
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
    for (const c of subs) expect(c.from < 4 && c.to <= 4 || c.from >= 4).toBe(true);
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/shared/src/subtitles/index.test.ts`
Expected: FAIL — `Cannot find module "./index.ts"`.

- [ ] **Step 3: Shared subtitles + adOverlay типы**

`packages/shared/src/subtitles/index.ts`:

```ts
/**
 * Subtitle utilities for the GCO ad-mode — shared by the ffmpeg export AND
 * the editor preview so both chunk and time identically.
 *
 * No word-level timestamps exist (HeyGen/Kling return only the clip
 * duration), so a clip's VO line is split into ~3–4-word chunks whose timing
 * is PROPORTIONAL to word count (the documented "even speech" assumption).
 *
 * LEAF module: zero Node-only imports — the web bundle imports this directly
 * (same discipline as ../video.ts).
 */

export interface SubtitleSegment {
  /** Window start, seconds (composition timeline). */
  from: number;
  /** Window end, seconds. */
  to: number;
  text: string;
}

export const SUBTITLE_CHUNK_MAX_WORDS = 4;

/**
 * Split one segment's text into ≤maxWords chunks, timed proportionally to each
 * chunk's word count. Chunks cover [from, to] exactly (no gaps, no overlap);
 * the word remainder is distributed from the front (10 words → 4/3/3).
 */
export function chunkSubtitleText(
  text: string,
  from: number,
  to: number,
  maxWords: number = SUBTITLE_CHUNK_MAX_WORDS,
): SubtitleSegment[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || to <= from) return [];
  const chunkCount = Math.ceil(words.length / maxWords);
  const base = Math.floor(words.length / chunkCount);
  const extra = words.length % chunkCount;
  const chunks: string[][] = [];
  let i = 0;
  for (let c = 0; c < chunkCount; c++) {
    const size = base + (c < extra ? 1 : 0);
    chunks.push(words.slice(i, i + size));
    i += size;
  }
  const span = to - from;
  let cursor = from;
  return chunks.map((chunk) => {
    const dur = (span * chunk.length) / words.length;
    const seg = { from: cursor, to: cursor + dur, text: chunk.join(' ') };
    cursor += dur;
    return seg;
  });
}

/** Chunk every segment (per-clip VO lines → display-sized subtitle cues). */
export function chunkSubtitles(
  segments: SubtitleSegment[],
  maxWords: number = SUBTITLE_CHUNK_MAX_WORDS,
): SubtitleSegment[] {
  return segments.flatMap((s) => chunkSubtitleText(s.text, s.from, s.to, maxWords));
}

/** The cue active at `seconds` (from ≤ t < to; the last cue includes its end). */
export function subtitleAtSeconds(
  segments: SubtitleSegment[],
  seconds: number,
): SubtitleSegment | null {
  for (const s of segments) {
    if (seconds >= s.from && seconds < s.to) return s;
  }
  const last = segments[segments.length - 1];
  return last && seconds === last.to ? last : null;
}

// --- ASS (Advanced SubStation Alpha) generation -----------------------------

/** ASS event timestamp: H:MM:SS.cc (centiseconds). */
export function assTimestamp(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

/** Escape ASS override-block chars + newlines in cue text. */
function assEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

export interface AssOptions {
  playResX?: number;
  playResY?: number;
  fontName?: string;
  fontSize?: number;
  /** Bottom margin (px) — keeps cues above the scrolling disclaimer ticker. */
  marginV?: number;
}

/**
 * A complete .ass document for the given cues: bottom-centred (Alignment=2),
 * bold Roboto with a 3px outline. Burnt via ffmpeg's `subtitles` filter
 * (libass resolves the font through fontconfig, substituting a system sans
 * when Roboto is not installed).
 */
export function buildAssDocument(segments: SubtitleSegment[], opts: AssOptions = {}): string {
  const x = opts.playResX ?? 1080;
  const y = opts.playResY ?? 1920;
  const font = opts.fontName ?? 'Roboto';
  const size = opts.fontSize ?? 64;
  const marginV = opts.marginV ?? 240;
  const events = segments
    .map(
      (s) =>
        `Dialogue: 0,${assTimestamp(s.from)},${assTimestamp(s.to)},Default,,0,0,0,,${assEscape(s.text)}`,
    )
    .join('\n');
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${x}`,
    `PlayResY: ${y}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${font},${size},&H00FFFFFF,&H000019FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,60,60,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    events,
    '',
  ].join('\n');
}
```

`packages/shared/package.json` — в `exports` после `"./compliance"`:

```json
    "./compliance": "./src/compliance/index.ts",
    "./subtitles": "./src/subtitles/index.ts"
```

`packages/shared/src/providers/types.ts` — перед `export interface RenderComposition` вставить:

```ts
// --------------------------------------------------------------------------
// Ad overlays (GCO ad-mode) — OPTIONAL on RenderComposition. When absent the
// render is the plain UGC trim+concat (the pre-ad-mode behaviour, unchanged).
// All asset URLs are absolute http(s) — the provider fetches them server-side
// (ADR-5). Seconds are on the stitched composition timeline.
// --------------------------------------------------------------------------

/** One subtitle cue (a clip's VO line; chunking is a render-side concern). */
export interface RenderSubtitle {
  from: number;
  to: number;
  text: string;
}

/** Final end card: flat background + optional icon + slogan. No CTA button. */
export interface RenderEndCard {
  /** Absolute http(s) URL of the icon image; absent → text-only card. */
  iconUrl?: string;
  slogan: string;
  durationS: number;
}

/** A UI-template insert (balance / PayPal) with the amount auto-filled. */
export interface RenderUiOverlay {
  from: number;
  to: number;
  /** Absolute http(s) URL of the fullscreen template PNG. */
  templateUrl: string;
  /** Pre-formatted amount (e.g. "$42.00") drawn at `region`. */
  amountText: string;
  region: { x: number; y: number; fontSize: number };
}

/** Everything the ad export burns on top of the stitched clips. */
export interface RenderAdOverlay {
  subtitles: RenderSubtitle[];
  /** Scrolling ticker shown for the whole video. */
  disclaimerText: string;
  /** Background music (low volume, faded out before the end card). */
  musicUrl?: string;
  endCard: RenderEndCard;
  uiOverlays: RenderUiOverlay[];
  /** Tech-QC duration target (brief.lengthSeconds). */
  expectedDurationSeconds: number;
}
```

и в `RenderComposition` после `height?: number;` добавить:

```ts
  /** GCO ad-mode overlays. Absent → the UGC render path (unchanged). */
  adOverlay?: RenderAdOverlay;
```

`packages/shared/src/providers/index.ts` — в type-export из `./types.ts` добавить `RenderAdOverlay, RenderEndCard, RenderSubtitle, RenderUiOverlay` (алфавитно внутрь существующего блока).

- [ ] **Step 4: Run subtitles tests + typecheck**

Run: `bun test packages/shared/src/subtitles/index.test.ts`
Expected: PASS.
Run: `bun run --filter '@coji/shared' typecheck`
Expected: clean.

- [ ] **Step 5: Write the failing test (ad-overlay builder)**

`apps/api/src/modules/ads/ad-overlay.test.ts`:

```ts
/**
 * Unit tests for the pure ad-overlay builder. Zero DB, zero paid calls.
 */
import { describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import {
  AD_END_CARD_SECONDS,
  type AdOverlayTemplateInput,
  buildAdOverlay,
  effectiveClipSeconds,
  formatAmountCents,
} from './ad-overlay.ts';

const TEMPLATES: AdOverlayTemplateInput[] = [
  { kind: 'balance', imageUrl: 'https://cdn/x/balance.png', textRegion: { x: 140, y: 1420, fontSize: 84 } },
  { kind: 'paypal', imageUrl: 'https://cdn/x/paypal.png', textRegion: { x: 140, y: 1420, fontSize: 84 } },
];

function beats(): AdBeat[] {
  return [
    { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Line one.', avatarAction: 'talks', uiTemplate: 'none' },
    { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'Line two.', avatarAction: 'shows phone', uiTemplate: 'balance' },
    { idx: 3, timeFrom: 14, timeTo: 21, voLine: 'Line three.', avatarAction: 'shows phone', uiTemplate: 'paypal' },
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
    expect(effectiveClipSeconds({ durationSeconds: 6, trimStartFrame: 30, trimEndFrame: 120 })).toBe(3);
    expect(effectiveClipSeconds({ durationSeconds: 6, trimStartFrame: null, trimEndFrame: null })).toBe(6);
    expect(effectiveClipSeconds({ durationSeconds: null, trimStartFrame: null, trimEndFrame: null })).toBe(6.5);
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
    expect(o.uiOverlays[1]).toMatchObject({ from: 12, to: 18, templateUrl: 'https://cdn/x/paypal.png' });
  });

  test('beats are sorted by idx before the positional clip mapping', () => {
    const shuffled = [...beats()].reverse();
    const o = buildAdOverlay({ brief: brief({ beats: shuffled }), clips: clips6, templates: TEMPLATES });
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
```

- [ ] **Step 6: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/ad-overlay.test.ts`
Expected: FAIL — `Cannot find module "./ad-overlay.ts"`.

- [ ] **Step 7: Implement the builder + DB loader**

`apps/api/src/modules/ads/ad-overlay.ts`:

```ts
/**
 * Builds the RenderAdOverlay for an ad project (projects.ad_brief_id set).
 *
 * The REAL timeline is derived from provider clip durations + trims — the
 * beats' timeFrom/timeTo are lint/UI targets only (word-level timestamps do
 * not exist, see the design spec). Beats map to clips POSITIONALLY: the i-th
 * beat (sorted by idx) narrates the i-th clip in export order, guaranteed by
 * the production fan-out (clips are created in beat-idx order).
 *
 * buildAdOverlay is pure (unit-tested); loadAdOverlayForProject is the
 * DB-bound loader used by the render stage (server-side signed URLs) and the
 * editor-preview route (browser URLs) — both pass their signer via `sign`.
 */
import { eq, inArray } from 'drizzle-orm';
import type { AdBeat } from '@coji/shared/compliance';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { adBriefs, uiTemplates } from '../../db/tables.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

/** End card length (design spec: ~4s, no CTA button). */
export const AD_END_CARD_SECONDS = 4;

/**
 * Timeline fallback for a clip whose duration the provider never returned.
 * The factbase's typical beat length; tech QC verifies the real output
 * duration, so an off estimate here is caught, not shipped silently.
 */
export const AD_FALLBACK_CLIP_SECONDS = 6.5;

export interface AdOverlayClipInput {
  script: string;
  durationSeconds: number | null;
  /** Editor trims, frames @30fps (null until trimmed). */
  trimStartFrame: number | null;
  trimEndFrame: number | null;
}

/** Effective clip length: the applied trim wins, then the real duration, then the fallback. */
export function effectiveClipSeconds(
  clip: Pick<AdOverlayClipInput, 'durationSeconds' | 'trimStartFrame' | 'trimEndFrame'>,
): number {
  if (
    clip.trimStartFrame != null &&
    clip.trimEndFrame != null &&
    clip.trimEndFrame > clip.trimStartFrame
  ) {
    return (clip.trimEndFrame - clip.trimStartFrame) / 30;
  }
  return clip.durationSeconds ?? AD_FALLBACK_CLIP_SECONDS;
}

/** "$42.00" from 4200. */
export function formatAmountCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export interface AdOverlayBriefInput {
  balanceCents: number;
  lengthSeconds: number;
  endCardSlogan: string;
  disclaimerText: string;
  beats: AdBeat[];
}

export interface AdOverlayTemplateInput {
  kind: 'balance' | 'paypal';
  imageUrl: string;
  textRegion: { x: number; y: number; fontSize: number };
}

/**
 * Pure builder (no DB, no signing — asset URLs arrive ready). `clips` must be
 * in EXPORT order (order_idx); `templates` should cover every uiTemplate kind
 * the beats reference (a missing kind silently drops that overlay — the seed
 * provides both kinds).
 */
export function buildAdOverlay(args: {
  brief: AdOverlayBriefInput;
  clips: AdOverlayClipInput[];
  templates: AdOverlayTemplateInput[];
  endCardIconUrl?: string;
  musicUrl?: string;
}): RenderAdOverlay {
  const { brief, clips, templates, endCardIconUrl, musicUrl } = args;
  const sortedBeats = [...brief.beats].sort((a, b) => a.idx - b.idx);

  // Real timeline: cumulative effective clip lengths.
  const windows: { from: number; to: number }[] = [];
  let cursor = 0;
  for (const clip of clips) {
    const dur = effectiveClipSeconds(clip);
    windows.push({ from: cursor, to: cursor + dur });
    cursor += dur;
  }

  const subtitles = clips.map((clip, i) => ({
    from: windows[i]!.from,
    to: windows[i]!.to,
    text: clip.script,
  }));

  const uiOverlays: RenderAdOverlay['uiOverlays'] = [];
  for (let i = 0; i < sortedBeats.length && i < windows.length; i++) {
    const beat = sortedBeats[i]!;
    if (beat.uiTemplate === 'none') continue;
    const template = templates.find((t) => t.kind === beat.uiTemplate);
    if (!template) continue;
    uiOverlays.push({
      from: windows[i]!.from,
      to: windows[i]!.to,
      templateUrl: template.imageUrl,
      amountText: formatAmountCents(brief.balanceCents),
      region: template.textRegion,
    });
  }

  return {
    subtitles,
    disclaimerText: brief.disclaimerText,
    ...(musicUrl ? { musicUrl } : {}),
    endCard: {
      ...(endCardIconUrl ? { iconUrl: endCardIconUrl } : {}),
      slogan: brief.endCardSlogan,
      durationS: AD_END_CARD_SECONDS,
    },
    uiOverlays,
    expectedDurationSeconds: brief.lengthSeconds,
  };
}

/**
 * DB loader: brief + ui_templates + per-clip timeline inputs → overlay with
 * every asset key resolved through `sign`. `requestTrims` (the editor's
 * unsaved positional trims) override persisted trims, mirroring
 * buildComposition's resolveTrim. Returns null when the brief is gone
 * (projects.ad_brief_id is ON DELETE SET NULL).
 */
export async function loadAdOverlayForProject(
  db: AnyDb,
  args: {
    briefId: string;
    clips: AdOverlayClipInput[];
    requestTrims?: ({ startFrom: number; endAt: number } | undefined)[];
    sign: (key: string) => string | Promise<string>;
  },
): Promise<RenderAdOverlay | null> {
  const briefRows = await db.select().from(adBriefs).where(eq(adBriefs.id, args.briefId)).limit(1);
  const brief = briefRows[0] as typeof adBriefs.$inferSelect | undefined;
  if (!brief) return null;

  const usedKinds = [
    ...new Set(brief.beats.map((b) => b.uiTemplate).filter((k) => k !== 'none')),
  ] as ('balance' | 'paypal')[];
  const templateRows = usedKinds.length
    ? await db.select().from(uiTemplates).where(inArray(uiTemplates.kind, usedKinds))
    : [];

  const signOptional = async (key: string | null): Promise<string | undefined> =>
    key ? args.sign(key) : undefined;

  const clips: AdOverlayClipInput[] = args.clips.map((c, i) => {
    const req = args.requestTrims?.[i];
    const override =
      req && req.endAt > req.startFrom
        ? { trimStartFrame: req.startFrom, trimEndFrame: req.endAt }
        : {};
    return { ...c, ...override };
  });

  return buildAdOverlay({
    brief: {
      balanceCents: brief.balanceCents,
      lengthSeconds: brief.lengthSeconds,
      endCardSlogan: brief.endCardSlogan,
      disclaimerText: brief.disclaimerText,
      beats: brief.beats,
    },
    clips,
    templates: await Promise.all(
      templateRows.map(async (t: typeof uiTemplates.$inferSelect) => ({
        kind: t.kind,
        imageUrl: await args.sign(t.imageRef),
        textRegion: t.textRegion,
      })),
    ),
    endCardIconUrl: await signOptional(brief.endCardIconRef),
    musicUrl: await signOptional(brief.musicRef),
  });
}
```

- [ ] **Step 8: Run tests + typecheck**

Run: `bun test apps/api/src/modules/ads/ad-overlay.test.ts packages/shared/src/subtitles/`
Expected: PASS.
Run: `bun run --filter '@coji/api' typecheck && bun run --filter '@coji/shared' typecheck`
Expected: clean.

- [ ] **Step 9: Commit**

```bash
git add packages/shared/src/providers/types.ts packages/shared/src/providers/index.ts packages/shared/package.json packages/shared/src/subtitles/ apps/api/src/modules/ads/ad-overlay.ts apps/api/src/modules/ads/ad-overlay.test.ts
git commit -m "feat(shared,api): adOverlay types + subtitle chunking/ASS + ad-overlay builder"
```

---

### Task 3: FfmpegRenderProvider — ad-оверлеи (субтитры/тикер/музыка/end card/UI-вставки)

**Files:**
- Modify: `apps/api/src/providers/ffmpeg-render.ts`
- Test: `apps/api/src/providers/ffmpeg-render-ad.test.ts` (fake ffmpeg, argv assertions)
- Test: `apps/api/src/providers/ffmpeg-render.smoke.test.ts` (real ffmpeg, GATED)

**Interfaces:**
- Consumes: Task 2 (`RenderAdOverlay`, `buildAssDocument`, `chunkSubtitles`).
- Produces: `buildAdFilterGraph(args): string`, `quotedFilterPath(p): string`, `FfmpegRenderProviderOptions.fontName?`; ad-рендер через тот же `render()`.

- [ ] **Step 1: Write the failing tests**

`apps/api/src/providers/ffmpeg-render-ad.test.ts`:

```ts
/**
 * Ad-overlay render path — argv/filtergraph assertions with a fake ffmpeg
 * (same harness as ffmpeg-render.test.ts: a Bun script recording its argv).
 * Pure: no real ffmpeg, no DB, no network. Also guards the UGC regression:
 * a composition WITHOUT adOverlay must not gain any overlay filters.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { FfmpegRenderProvider, buildAdFilterGraph, quotedFilterPath } from './ffmpeg-render.ts';

let tmpDir: string;
let fakeFfmpegPath: string;
let argvFile: string;
let wrapperPath: string;
let server: ReturnType<typeof Bun.serve>;
let base: string;

const DUMMY_BYTES = new Uint8Array([0, 1, 2, 3, 4]);

function overlay(overrides: Partial<RenderAdOverlay> = {}): RenderAdOverlay {
  return {
    subtitles: [
      { from: 0, to: 2, text: 'Hello there my friend' },
      { from: 2, to: 4, text: 'Download this app now' },
    ],
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    musicUrl: `${base}/music.mp3`,
    endCard: { iconUrl: `${base}/icon.png`, slogan: 'Play. Win. Cash out.', durationS: 4 },
    uiOverlays: [
      {
        from: 0,
        to: 2,
        templateUrl: `${base}/tpl.png`,
        amountText: '$42.00',
        region: { x: 140, y: 1420, fontSize: 84 },
      },
    ],
    expectedDurationSeconds: 8,
    ...overrides,
  };
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'coji-ffmpeg-ad-test-'));
  argvFile = join(tmpDir, 'argv.json');
  fakeFfmpegPath = join(tmpDir, 'fake-ffmpeg.ts');
  await writeFile(
    fakeFfmpegPath,
    `#!/usr/bin/env bun
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args));
const yIdx = args.lastIndexOf('-y');
const out = yIdx !== -1 ? args[yIdx + 1] : null;
if (out) writeFileSync(out, '');
process.exit(0);
`,
  );
  if (process.platform !== 'win32') await chmod(fakeFfmpegPath, 0o755);
  wrapperPath =
    process.platform === 'win32'
      ? join(tmpDir, 'ffmpeg-fake.cmd')
      : fakeFfmpegPath;
  if (process.platform === 'win32') {
    await writeFile(wrapperPath, `@echo off\nbun "${fakeFfmpegPath}" %*\n`);
  }
  server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(DUMMY_BYTES, { headers: { 'content-type': 'application/octet-stream' } });
    },
  });
  base = `http://localhost:${server.port}`;
});

afterAll(async () => {
  server.stop();
  await rm(tmpDir, { recursive: true, force: true });
});

async function readArgv(): Promise<string[]> {
  return JSON.parse(await Bun.file(argvFile).text()) as string[];
}

function makeProvider() {
  return new FfmpegRenderProvider({ ffmpegPath: wrapperPath, fps: 30, width: 640, height: 360 });
}

describe('quotedFilterPath', () => {
  test('windows drive + backslashes are escaped for the filtergraph', () => {
    expect(quotedFilterPath('C:\\tmp\\a b\\subs.ass')).toBe("'C\\:/tmp/a b/subs.ass'");
    expect(quotedFilterPath('/tmp/subs.ass')).toBe("'/tmp/subs.ass'");
  });
});

describe('buildAdFilterGraph (pure)', () => {
  const assets = {
    assPath: '/tmp/subs.ass',
    disclaimerPath: '/tmp/disc.txt',
    sloganPath: '/tmp/slogan.txt',
    amountPaths: ['/tmp/amount0.txt'],
    musicInputIndex: 2,
    iconInputIndex: 3,
    templateInputIndices: [4],
  };
  const o = overlay({ musicUrl: undefined, endCard: { slogan: 's', durationS: 4 } });

  test('music absent → anull instead of amix', () => {
    const fc = buildAdFilterGraph({
      clipCount: 2,
      trims: [undefined, undefined],
      fps: 30,
      width: 640,
      height: 360,
      overlay: o,
      assets: { ...assets, musicInputIndex: null },
    });
    expect(fc).not.toContain('amix');
    expect(fc).toContain('[an]anull[am]');
  });

  test('icon absent → null source on the end card', () => {
    const fc = buildAdFilterGraph({
      clipCount: 2,
      trims: [undefined, undefined],
      fps: 30,
      width: 640,
      height: 360,
      overlay: o,
      assets: { ...assets, iconInputIndex: null },
    });
    expect(fc).toContain('[ecbg]null[ec1]');
  });
});

describe('FfmpegRenderProvider ad overlays (argv assertions)', () => {
  test('full overlay: extra inputs, subtitles, ticker, amix music, end card, ui overlay', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4` }, { videoUrl: `${base}/b.mp4` }],
      fps: 30,
      width: 640,
      height: 360,
      adOverlay: overlay(),
    });
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';

    // 2 clips + music + icon + 1 template = 5 inputs.
    expect(argv.filter((a) => a === '-i')).toHaveLength(5);
    // Music loops; images loop for the expected total duration.
    expect(argv).toContain('-stream_loop');
    expect(argv).toContain('-loop');

    expect(fc).toContain("subtitles='");
    expect(fc).toContain('drawtext=textfile=');
    expect(fc).toContain('volume=0.15');
    expect(fc).toContain('amix=inputs=2:duration=first');
    expect(fc).toContain('afade=t=out:st=2.000:d=2'); // clipsS=8-4=4 → fade 2..4
    expect(fc).toContain('color=c=0x111111:s=640x360:d=4:r=30');
    expect(fc).toContain('anullsrc=r=48000:cl=stereo:d=4');
    expect(fc).toContain('concat=n=2:v=1:a=1[vcat][a]');
    expect(fc).toContain("overlay=0:0:enable='between(t,0.000,2.000)'");
    expect(fc).toContain('fontsize=84');
    expect(fc).toContain('x=w-mod(t*200\\,w+text_w)');
    // Per-clip trim/scale chains are the UGC ones.
    expect(fc).toContain('[0:v]null,');
    expect(fc).toContain('concat=n=2:v=1:a=1[vbase][abase]');
  });

  test('trims still apply in the ad path (seconds = frames / fps)', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4`, startFrom: 15, endAt: 60 }],
      fps: 30,
      width: 640,
      height: 360,
      adOverlay: overlay({ uiOverlays: [], musicUrl: undefined, endCard: { slogan: 's', durationS: 4 } }),
    });
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';
    expect(fc).toContain('trim=start=0.500:end=2.000');
    expect(fc).toContain('atrim=start=0.500:end=2.000');
  });

  test('UGC regression: no adOverlay → zero overlay filters, 2 inputs', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4` }, { videoUrl: `${base}/b.mp4` }],
      fps: 30,
    });
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';
    expect(argv.filter((a) => a === '-i')).toHaveLength(2);
    expect(fc).not.toContain('subtitles=');
    expect(fc).not.toContain('drawtext');
    expect(fc).not.toContain('amix');
    expect(fc).not.toContain('color=c=');
  });
});
```

`apps/api/src/providers/ffmpeg-render.smoke.test.ts`:

```ts
/**
 * REAL-ffmpeg smoke test for the ad-overlay render path. GATED on an ffmpeg
 * AND ffprobe binary (FFMPEG_PATH/FFPROBE_PATH env → PATH → the packaged
 * ffmpeg-static/ffprobe-static binaries); skipped where none exists (CI
 * without them). Fixtures are generated by ffmpeg itself, then the output is
 * probed for duration/geometry/streams.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FfmpegRenderProvider } from './ffmpeg-render.ts';

const require = createRequire(import.meta.url);

function packaged(bin: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    if (bin === 'ffmpeg') {
      const p = require('ffmpeg-static') as string | null;
      return p && existsSync(p) ? p : null;
    }
    const m = require('ffprobe-static') as { path?: string };
    return m.path && existsSync(m.path) ? m.path : null;
  } catch {
    return null; // package not installed yet (before the wiring task)
  }
}

const FFMPEG = process.env.FFMPEG_PATH || Bun.which('ffmpeg') || packaged('ffmpeg');
const FFPROBE = process.env.FFPROBE_PATH || Bun.which('ffprobe') || packaged('ffprobe');
const RUN = FFMPEG != null && FFPROBE != null;

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-400)}`)),
    );
  });
}

function capture(cmd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      out += String(d);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe.skipIf(!RUN)('FfmpegRenderProvider ad overlays (real ffmpeg smoke)', () => {
  let dir: string;
  let server: ReturnType<typeof Bun.serve>;
  let base: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'coji-ffmpeg-smoke-'));
    const ff = FFMPEG as string;
    const clip = (name: string, freq: number) => [
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x568:rate=30',
      '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', join(dir, name),
    ];
    await run(ff, clip('a.mp4', 440));
    await run(ff, clip('b.mp4', 550));
    await run(ff, ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=8', '-y', join(dir, 'music.mp3')]);
    await run(ff, ['-f', 'lavfi', '-i', 'color=c=red:s=120x120', '-frames:v', '1', '-y', join(dir, 'icon.png')]);
    await run(ff, ['-f', 'lavfi', '-i', 'color=c=0x003087:s=320x568', '-frames:v', '1', '-y', join(dir, 'tpl.png')]);

    server = Bun.serve({
      port: 0,
      fetch(req) {
        const name = new URL(req.url).pathname.slice(1);
        const path = join(dir, name);
        return existsSync(path) ? new Response(Bun.file(path)) : new Response('nf', { status: 404 });
      },
    });
    base = `http://localhost:${server.port}`;
  });

  afterAll(async () => {
    server?.stop();
    await rm(dir, { recursive: true, force: true });
  });

  test(
    'full adOverlay render → probeable mp4 of the expected shape',
    async () => {
      const provider = new FfmpegRenderProvider({
        ffmpegPath: FFMPEG as string,
        width: 320,
        height: 568,
        fps: 30,
      });
      const out = await provider.render({
        clips: [{ videoUrl: `${base}/a.mp4` }, { videoUrl: `${base}/b.mp4` }],
        fps: 30,
        width: 320,
        height: 568,
        adOverlay: {
          subtitles: [
            { from: 0, to: 2, text: 'Hello there my friend' },
            { from: 2, to: 4, text: 'Download this app right now' },
          ],
          disclaimerText: 'Earnings are not guaranteed. Results may vary.',
          musicUrl: `${base}/music.mp3`,
          endCard: { iconUrl: `${base}/icon.png`, slogan: 'Play. Win. Cash out.', durationS: 2 },
          uiOverlays: [
            {
              from: 0,
              to: 2,
              templateUrl: `${base}/tpl.png`,
              amountText: '$42.00',
              region: { x: 20, y: 60, fontSize: 24 },
            },
          ],
          expectedDurationSeconds: 6,
        },
      });
      expect(out.bytes.length).toBeGreaterThan(1000);

      const outPath = join(dir, 'out.mp4');
      await Bun.write(outPath, out.bytes);
      const probe = await capture(FFPROBE as string, [
        '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', outPath,
      ]);
      expect(probe.code).toBe(0);
      const parsed = JSON.parse(probe.out) as {
        format: { duration: string };
        streams: { codec_type: string; width?: number; height?: number }[];
      };
      expect(Math.abs(Number(parsed.format.duration) - 6)).toBeLessThan(0.75);
      const video = parsed.streams.find((s) => s.codec_type === 'video');
      expect(video?.width).toBe(320);
      expect(video?.height).toBe(568);
      expect(parsed.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    },
    120_000,
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/api/src/providers/ffmpeg-render-ad.test.ts apps/api/src/providers/ffmpeg-render.smoke.test.ts`
Expected: ad-test FAIL — `buildAdFilterGraph`/`quotedFilterPath` не экспортированы. Smoke — SKIP (бинарей нет на этой машине до Task 7) либо FAIL, если бинарь есть, но ad-пути нет.

- [ ] **Step 3: Rewrite ffmpeg-render.ts (UGC path byte-identical)**

`apps/api/src/providers/ffmpeg-render.ts` — ПОЛНОЕ новое содержимое:

```ts
/**
 * FfmpegRenderProvider — the real RenderProvider for coji's export.
 *
 * The clips are ALREADY rendered videos (HeyGen talking-head mp4s). So "export"
 * is a trim + concatenate, not a frame-by-frame composite — ffmpeg is the right
 * tool (orders of magnitude lighter/faster than spinning up Remotion+Chromium to
 * re-render existing video).
 *
 * For each clip we:
 *   1. download the bytes (the caller passes signed http(s) URLs, ADR-5),
 *   2. trim to its in/out points (startFrom/endAt, in frames → seconds),
 *   3. normalise to a common size/fps/pixel-format/sample-rate,
 * then concat all clips (video + audio) into one mp4 with `+faststart`.
 *
 * GCO ad-mode: when the composition carries `adOverlay`, the graph additionally
 * burns ASS subtitles (Roboto via fontconfig), a scrolling disclaimer ticker,
 * background music (volume 0.15 + amix + fade-out before the end card), a
 * generated end card (flat bg + icon + slogan), and per-beat UI-template
 * overlays with the auto-filled amount. Dynamic TEXT is passed via textfile=
 * (drawtext's multi-level text escaping is a known footgun); only paths are
 * escaped (quotedFilterPath). A composition WITHOUT adOverlay produces the SAME
 * filtergraph/argv as before — guarded by the unmodified ffmpeg-render.test.ts.
 *
 * ffmpeg is invoked via argv (no shell) so the filtergraph needs no shell
 * escaping.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  RenderAdOverlay,
  RenderComposition,
  RenderProvider,
  RenderResult,
} from '@coji/shared/providers';
import { buildAssDocument, chunkSubtitles } from '@coji/shared/subtitles';

const DEFAULT_FPS = 30;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const DEFAULT_FONT = 'Roboto';
/** Background music under the VO (design spec: volume 0.15). */
const MUSIC_VOLUME = 0.15;
const MUSIC_FADE_OUT_S = 2;
/** Disclaimer ticker: px/second, 140px above the bottom edge. */
const TICKER_SPEED_PX_S = 200;
const TICKER_Y_FROM_BOTTOM = 140;
const END_CARD_BG = '0x111111';

export interface FfmpegRenderProviderOptions {
  /** ffmpeg binary (default: `ffmpeg` on PATH). */
  ffmpegPath?: string;
  fps?: number;
  width?: number;
  height?: number;
  /** Font family for drawtext/ASS (fontconfig-resolved; substitutes when absent). */
  fontName?: string;
}

/** Run a command to completion; reject with stderr tail on a non-zero exit. */
function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (d) => {
      stderr += String(d);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', (err) => reject(new Error(`${cmd} spawn failed: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-1200)}`));
    });
  });
}

/** Build an ffmpeg trim expression (seconds), or null/anull when no trim. */
function trimExpr(kind: 'v' | 'a', start: number | undefined, end: number | undefined): string {
  const fn = kind === 'v' ? 'trim' : 'atrim';
  if (start == null && end == null) return kind === 'v' ? 'null' : 'anull';
  const parts: string[] = [];
  if (start != null) parts.push(`start=${start.toFixed(3)}`);
  if (end != null) parts.push(`end=${end.toFixed(3)}`);
  return `${fn}=${parts.join(':')}`;
}

/**
 * Quote a filesystem path for use inside -filter_complex. argv is passed
 * without a shell, but the filtergraph PARSER still splits on ':' — Windows
 * drive letters must be escaped and the value single-quoted.
 */
export function quotedFilterPath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/:/g, '\\:')}'`;
}

/** Per-clip trim+normalise chains — SHARED by the UGC and ad graphs (identical strings). */
function clipChains(
  i: number,
  trim: { start?: number; end?: number } | undefined,
  fps: number,
  w: number,
  h: number,
): { video: string; audio: string } {
  const start = trim?.start;
  const end = trim?.end;
  return {
    video:
      `[${i}:v]${trimExpr('v', start, end)},setpts=PTS-STARTPTS,` +
      // COVER (fill + center-crop) — not letterbox (no black bars on 9:16).
      `scale=${w}:${h}:force_original_aspect_ratio=increase,` +
      `crop=${w}:${h},fps=${fps},format=yuv420p[v${i}]`,
    audio: `[${i}:a]${trimExpr('a', start, end)},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[a${i}]`,
  };
}

export interface AdGraphAssets {
  /** .ass file path (subtitles filter). */
  assPath: string;
  /** Plain-text files for drawtext (textfile= avoids ALL text escaping). */
  disclaimerPath: string;
  sloganPath: string;
  /** One amount text file per uiOverlay (same order). */
  amountPaths: string[];
  /** ffmpeg input index of the music track; null → no music. */
  musicInputIndex: number | null;
  /** ffmpeg input index of the end-card icon; null → text-only card. */
  iconInputIndex: number | null;
  /** ffmpeg input index per uiOverlay template PNG (same order). */
  templateInputIndices: number[];
}

/**
 * The ad-mode -filter_complex (pure string builder — unit-tested without
 * ffmpeg). Layout:
 *   clips → trim/scale → concat → [UI overlays] → subtitles → [vmain]
 *   end card (color bg + icon + slogan) → [ecv] (+ silent audio)
 *   [vmain][am][ecv][eca] → concat n=2 → ticker over the WHOLE video → [v][a]
 */
export function buildAdFilterGraph(args: {
  clipCount: number;
  trims: ({ start?: number; end?: number } | undefined)[];
  fps: number;
  width: number;
  height: number;
  overlay: RenderAdOverlay;
  assets: AdGraphAssets;
  fontName?: string;
}): string {
  const { clipCount, trims, fps, width: w, height: h, overlay, assets } = args;
  const font = args.fontName ?? DEFAULT_FONT;
  const parts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < clipCount; i++) {
    const c = clipChains(i, trims[i], fps, w, h);
    parts.push(c.video, c.audio);
    concatInputs.push(`[v${i}][a${i}]`);
  }
  parts.push(`${concatInputs.join('')}concat=n=${clipCount}:v=1:a=1[vbase][abase]`);
  parts.push('[abase]aresample=48000,aformat=channel_layouts=stereo[an]');

  // UI-template overlays (fullscreen PNG + the auto-filled amount).
  let cur = 'vbase';
  overlay.uiOverlays.forEach((o, j) => {
    const tIn = assets.templateInputIndices[j];
    const enable = `enable='between(t,${o.from.toFixed(3)},${o.to.toFixed(3)})'`;
    parts.push(`[${cur}][${tIn}:v]overlay=0:0:${enable}[u${j}img]`);
    parts.push(
      `[u${j}img]drawtext=textfile=${quotedFilterPath(assets.amountPaths[j]!)}:` +
        `font='${font}':fontcolor=white:fontsize=${o.region.fontSize}:` +
        `x=${o.region.x}:y=${o.region.y}:borderw=2:bordercolor=black:${enable}[u${j}txt]`,
    );
    cur = `u${j}txt`;
  });

  // Burned ASS subtitles (Roboto via fontconfig; chunked upstream).
  parts.push(`[${cur}]subtitles=${quotedFilterPath(assets.assPath)}[vmain]`);

  // End card: flat bg + centred icon + slogan (no CTA button by design).
  const ec = overlay.endCard.durationS;
  parts.push(`color=c=${END_CARD_BG}:s=${w}x${h}:d=${ec}:r=${fps},format=yuv420p[ecbg]`);
  if (assets.iconInputIndex != null) {
    parts.push(`[ecbg][${assets.iconInputIndex}:v]overlay=(W-w)/2:(H-h)/2-240[ec1]`);
  } else {
    parts.push('[ecbg]null[ec1]');
  }
  parts.push(
    `[ec1]drawtext=textfile=${quotedFilterPath(assets.sloganPath)}:` +
      `font='${font}':fontcolor=white:fontsize=72:borderw=2:bordercolor=black:` +
      'x=(w-text_w)/2:y=h/2+160[ecv]',
  );
  parts.push(`anullsrc=r=48000:cl=stereo:d=${ec}[eca]`);

  // Background music under the CLIPS, faded out before the end card.
  const clipsS = Math.max(0, overlay.expectedDurationSeconds - ec);
  if (assets.musicInputIndex != null) {
    const fadeStart = Math.max(0, clipsS - MUSIC_FADE_OUT_S);
    parts.push(
      `[${assets.musicInputIndex}:a]atrim=0:${clipsS.toFixed(3)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${MUSIC_VOLUME},` +
        `afade=t=out:st=${fadeStart.toFixed(3)}:d=${MUSIC_FADE_OUT_S}[mus]`,
    );
    parts.push('[an][mus]amix=inputs=2:duration=first:dropout_transition=0[am]');
  } else {
    parts.push('[an]anull[am]');
  }

  // Stitch clips + end card, then the disclaimer ticker over the WHOLE video.
  parts.push('[vmain][am][ecv][eca]concat=n=2:v=1:a=1[vcat][a]');
  parts.push(
    `[vcat]drawtext=textfile=${quotedFilterPath(assets.disclaimerPath)}:` +
      `font='${font}':fontcolor=white:fontsize=40:borderw=2:bordercolor=black:` +
      `x=w-mod(t*${TICKER_SPEED_PX_S}\\,w+text_w):y=h-${TICKER_Y_FROM_BOTTOM}[v]`,
  );
  return parts.join(';');
}

/** Download `url` to `path` (server-side; the caller signs absolute URLs, ADR-5). */
async function download(url: string, path: string, what: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`render: ${what} download failed (${res.status})`);
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
}

export class FfmpegRenderProvider implements RenderProvider {
  readonly #ffmpeg: string;
  readonly #fps: number;
  readonly #width: number;
  readonly #height: number;
  readonly #fontName: string;

  constructor(opts: FfmpegRenderProviderOptions = {}) {
    this.#ffmpeg = opts.ffmpegPath ?? 'ffmpeg';
    this.#fps = opts.fps ?? DEFAULT_FPS;
    this.#width = opts.width ?? DEFAULT_WIDTH;
    this.#height = opts.height ?? DEFAULT_HEIGHT;
    this.#fontName = opts.fontName ?? DEFAULT_FONT;
  }

  async render(composition: RenderComposition): Promise<RenderResult> {
    const clips = composition.clips ?? [];
    if (clips.length === 0) throw new Error('render: composition has no clips');

    const fps = composition.fps ?? this.#fps;
    const w = composition.width ?? this.#width;
    const h = composition.height ?? this.#height;
    const overlay = composition.adOverlay;

    const dir = await mkdtemp(join(tmpdir(), 'coji-ffmpeg-'));
    try {
      // 1) Download each clip to a temp file.
      const clipPaths: string[] = [];
      for (let i = 0; i < clips.length; i++) {
        const url = clips[i]?.videoUrl;
        if (!url) throw new Error(`render: clip ${i} has no videoUrl`);
        const p = join(dir, `in${i}.mp4`);
        await download(url, p, `clip ${i}`);
        clipPaths.push(p);
      }

      const trims = clips.map((c) => ({
        start: c.startFrom != null ? c.startFrom / fps : undefined,
        end: c.endAt != null ? c.endAt / fps : undefined,
      }));
      let totalFrames = 0;
      clips.forEach((c) => {
        if (c.startFrom != null && c.endAt != null)
          totalFrames += Math.max(1, c.endAt - c.startFrom);
      });

      const inputArgs: string[] = clipPaths.flatMap((p) => ['-i', p]);
      let filter: string;

      if (!overlay) {
        // 2a) UGC path: UNCHANGED trim+normalise+concat (no overlays).
        const filterParts: string[] = [];
        const concatInputs: string[] = [];
        clips.forEach((_, i) => {
          const c = clipChains(i, trims[i], fps, w, h);
          filterParts.push(c.video, c.audio);
          concatInputs.push(`[v${i}][a${i}]`);
        });
        filter = `${filterParts.join(';')};${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1[v][a]`;
      } else {
        // 2b) Ad path: download + prepare overlay assets, build the ad graph.
        const musicPath = overlay.musicUrl ? join(dir, 'music.mp3') : null;
        if (overlay.musicUrl) await download(overlay.musicUrl, musicPath as string, 'music');
        const iconPath = overlay.endCard.iconUrl ? join(dir, 'icon.png') : null;
        if (overlay.endCard.iconUrl)
          await download(overlay.endCard.iconUrl, iconPath as string, 'end-card icon');
        const templatePaths: string[] = [];
        for (let j = 0; j < overlay.uiOverlays.length; j++) {
          const p = join(dir, `tpl${j}.png`);
          await download(overlay.uiOverlays[j]!.templateUrl, p, `ui template ${j}`);
          templatePaths.push(p);
        }

        // Text assets (textfile= sidesteps drawtext's multi-level escaping).
        const assPath = join(dir, 'subs.ass');
        await writeFile(
          assPath,
          buildAssDocument(chunkSubtitles(overlay.subtitles), {
            playResX: w,
            playResY: h,
            fontName: this.#fontName,
          }),
        );
        const disclaimerPath = join(dir, 'disclaimer.txt');
        await writeFile(disclaimerPath, overlay.disclaimerText);
        const sloganPath = join(dir, 'slogan.txt');
        await writeFile(sloganPath, overlay.endCard.slogan);
        const amountPaths: string[] = [];
        for (let j = 0; j < overlay.uiOverlays.length; j++) {
          const p = join(dir, `amount${j}.txt`);
          await writeFile(p, overlay.uiOverlays[j]!.amountText);
          amountPaths.push(p);
        }

        // Extra inputs AFTER the clips (per-input option flags bind to the
        // next -i): music loops (covers any VO length); images loop for the
        // expected total duration so `enable=between(t,…)` windows work.
        const totalS = overlay.expectedDurationSeconds;
        let nextIndex = clipPaths.length;
        let musicInputIndex: number | null = null;
        if (musicPath) {
          musicInputIndex = nextIndex++;
          inputArgs.push('-stream_loop', '-1', '-i', musicPath);
        }
        let iconInputIndex: number | null = null;
        if (iconPath) {
          iconInputIndex = nextIndex++;
          inputArgs.push('-loop', '1', '-t', String(totalS), '-i', iconPath);
        }
        const templateInputIndices: number[] = [];
        for (const p of templatePaths) {
          templateInputIndices.push(nextIndex++);
          inputArgs.push('-loop', '1', '-t', String(totalS), '-i', p);
        }

        filter = buildAdFilterGraph({
          clipCount: clips.length,
          trims,
          fps,
          width: w,
          height: h,
          overlay,
          assets: {
            assPath,
            disclaimerPath,
            sloganPath,
            amountPaths,
            musicInputIndex,
            iconInputIndex,
            templateInputIndices,
          },
          fontName: this.#fontName,
        });
        totalFrames += Math.round(overlay.endCard.durationS * fps);
      }

      // 3) Render.
      const out = join(dir, 'out.mp4');
      const args = [
        ...inputArgs,
        '-filter_complex',
        filter,
        '-map',
        '[v]',
        '-map',
        '[a]',
        '-r',
        String(fps),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-y',
        out,
      ];
      await run(this.#ffmpeg, args);

      const bytes = await readFile(out);
      return {
        bytes: new Uint8Array(bytes),
        contentType: 'video/mp4',
        durationInFrames:
          totalFrames > 0 ? totalFrames : Math.round((overlay?.expectedDurationSeconds ?? 1) * fps),
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
```

- [ ] **Step 4: Run new + EXISTING provider tests**

Run: `bun test apps/api/src/providers/`
Expected: PASS — включая НЕИЗМЕНЁННЫЙ `ffmpeg-render.test.ts` (UGC-регрессия) и новый `ffmpeg-render-ad.test.ts`. Smoke — SKIP без бинарей (на этой машине до Task 7).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/providers/ffmpeg-render.ts apps/api/src/providers/ffmpeg-render-ad.test.ts apps/api/src/providers/ffmpeg-render.smoke.test.ts
git commit -m "feat(api): ffmpeg ad overlays — subtitles, ticker, music, end card, UI inserts"
```

---

### Task 4: Тех. QC (ffprobe + volumedetect) со структурированным failureMessage

**Files:**
- Create: `apps/api/src/modules/jobs/render-qc.ts`
- Test: `apps/api/src/modules/jobs/render-qc.test.ts`

**Interfaces:**
- Consumes: Task 2 (`RenderComposition`/`RenderAdOverlay`); `@coji/shared/video` константы; `resolveFfmpegPath`/`resolveFfprobePath` из `apps/api/src/providers/ffmpeg-bin.ts` — **создаётся в Task 5 Шаге 2** (этот файл импортируется render-qc; до Task 5 тесты render-qc компилируются, т.к. Task 5 идёт следом — выполнять Step 4 этой задачи после Task 5 Step 2, либо свести 4+5 в одну ветку работ).
- Produces: `QcFailure {rule, expected, actual}`, `QcExpectation`, `qcExpectationFor(composition, overlay)`, `evaluateQc`, `parseFfprobe`, `parseMeanVolumeDb`, `runRenderQc(bytes, exp)` + пороги (`QC_DURATION_TOLERANCE_S` и др.).

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/jobs/render-qc.test.ts`:

```ts
/**
 * Tech QC for ad renders — pure rule evaluation + parsers (no binary needed),
 * plus a GATED real-binary probe test.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type QcExpectation,
  type QcProbeResult,
  evaluateQc,
  parseFfprobe,
  parseMeanVolumeDb,
  runRenderQc,
} from './render-qc.ts';

function probe(overrides: Partial<QcProbeResult> = {}): QcProbeResult {
  return {
    durationS: 59.2,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
    meanVolumeDb: -23.4,
    ...overrides,
  };
}

function expectation(overrides: Partial<QcExpectation> = {}): QcExpectation {
  return {
    expectedDurationSeconds: 59,
    width: 1080,
    height: 1920,
    fps: 30,
    clipSeconds: [6, 6, 6, 6, 6, 6, 6, 6, 7],
    endCardSeconds: 4,
    ...overrides,
  };
}

describe('evaluateQc', () => {
  test('matching probe → no failures', () => {
    expect(evaluateQc(probe(), expectation())).toEqual([]);
  });

  test('duration off by >1s → duration failure with expected/actual', () => {
    const f = evaluateQc(probe({ durationS: 62 }), expectation());
    expect(f).toEqual([{ rule: 'duration', expected: '59s ±1s', actual: '62.00s' }]);
  });

  test('wrong geometry / fps are reported separately', () => {
    const f = evaluateQc(probe({ width: 720, height: 1280, fps: 24 }), expectation());
    expect(f.some((x) => x.rule === 'dimensions' && x.expected === '1080x1920')).toBe(true);
    expect(f.some((x) => x.rule === 'fps' && x.actual === '24.00')).toBe(true);
  });

  test('missing audio stream vs silent track are different rules', () => {
    expect(evaluateQc(probe({ hasAudio: false }), expectation()).map((x) => x.rule)).toContain(
      'audio_stream',
    );
    expect(
      evaluateQc(probe({ meanVolumeDb: -80 }), expectation()).map((x) => x.rule),
    ).toContain('audio_rms');
  });

  test('a clip shorter than 2s → clip_min_length failure', () => {
    const f = evaluateQc(probe(), expectation({ clipSeconds: [6, 1.5, 6] }));
    expect(f).toEqual([{ rule: 'clip_min_length', expected: '>= 2s', actual: 'clip 2: 1.50s' }]);
  });

  test('Σclips + end card mismatching the container → timeline_sum failure', () => {
    const f = evaluateQc(probe({ durationS: 59.2 }), expectation({ clipSeconds: [10, 10, 10] }));
    expect(f.some((x) => x.rule === 'timeline_sum')).toBe(true);
  });
});

describe('parsers', () => {
  test('parseFfprobe extracts duration/geometry/fps/audio presence', () => {
    const json = {
      format: { duration: '59.233000' },
      streams: [
        { codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30/1' },
        { codec_type: 'audio' },
      ],
    };
    expect(parseFfprobe(json)).toEqual({
      durationS: 59.233,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    });
    expect(parseFfprobe({ streams: [] }).hasAudio).toBe(false);
    expect(parseFfprobe({ streams: [] }).durationS).toBeNull();
  });

  test('parseMeanVolumeDb reads volumedetect stderr', () => {
    expect(parseMeanVolumeDb('[Parsed_volumedetect_0] mean_volume: -23.4 dB max_volume: -2.1 dB')).toBe(-23.4);
    expect(parseMeanVolumeDb('no stats here')).toBeNull();
  });
});

// --- GATED real-binary probe -------------------------------------------------

const require = createRequire(import.meta.url);
function packaged(bin: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    if (bin === 'ffmpeg') {
      const p = require('ffmpeg-static') as string | null;
      return p && existsSync(p) ? p : null;
    }
    const m = require('ffprobe-static') as { path?: string };
    return m.path && existsSync(m.path) ? m.path : null;
  } catch {
    return null;
  }
}
const FFMPEG = process.env.FFMPEG_PATH || Bun.which('ffmpeg') || packaged('ffmpeg');
const FFPROBE = process.env.FFPROBE_PATH || Bun.which('ffprobe') || packaged('ffprobe');
const RUN = FFMPEG != null && FFPROBE != null;

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

describe.skipIf(!RUN)('runRenderQc (real ffprobe/ffmpeg, gated)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'coji-qc-test-'));
    await run(FFMPEG as string, [
      '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x568:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', join(dir, 'ok.mp4'),
    ]);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test(
    'matching expectation → []; wrong expectation → structured failures',
    async () => {
      const bytes = new Uint8Array(await Bun.file(join(dir, 'ok.mp4')).arrayBuffer());
      const ok = await runRenderQc(bytes, {
        expectedDurationSeconds: 4,
        width: 320,
        height: 568,
        fps: 30,
        clipSeconds: [4],
        endCardSeconds: 0,
      });
      expect(ok).toEqual([]);
      const bad = await runRenderQc(bytes, {
        expectedDurationSeconds: 59,
        width: 1080,
        height: 1920,
        fps: 30,
        clipSeconds: [55],
        endCardSeconds: 4,
      });
      const rules = bad.map((f) => f.rule);
      expect(rules).toContain('duration');
      expect(rules).toContain('dimensions');
      expect(rules).toContain('timeline_sum');
      expect(bad[0]).toHaveProperty('expected');
      expect(bad[0]).toHaveProperty('actual');
    },
    120_000,
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/jobs/render-qc.test.ts`
Expected: FAIL — `Cannot find module "./render-qc.ts"` (а пока нет `ffmpeg-bin.ts` из Task 5 — и его; это нормально, Task 5 Step 2 создаёт его сразу).

- [ ] **Step 3: Implement render-qc.ts**

`apps/api/src/modules/jobs/render-qc.ts`:

```ts
/**
 * Tech QC for AD renders (GCO ad-mode), run by the runner AFTER a successful
 * provider render, before the output is stored. Deterministic checks (design
 * spec «Тех. QC»): container duration ≈ brief length (±1s), 1080×1920, 30fps,
 * an audio stream is present and non-silent, no clip shorter than 2s
 * (truncation guard), and Σclips + end card ≈ the output duration (assembly
 * bug guard). ffprobe cannot measure loudness, so the audio-RMS check uses
 * `ffmpeg -af volumedetect`.
 *
 * Failures are a STRUCTURED list — [{rule, expected, actual}] — which the
 * runner JSON-stringifies into the render's failureMessage. renders.status
 * stays 'failed' (no renderStatusEnum change; the hold is refunded by the
 * existing failure path in applyJobResult).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderAdOverlay, RenderComposition } from '@coji/shared/providers';
import { VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH } from '@coji/shared/video';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';

export interface QcFailure {
  rule: string;
  expected: string;
  actual: string;
}

export interface QcExpectation {
  /** brief.lengthSeconds — container duration target (±QC_DURATION_TOLERANCE_S). */
  expectedDurationSeconds: number;
  width: number;
  height: number;
  fps: number;
  /** Effective seconds per rendered clip (the overlay's subtitle windows). */
  clipSeconds: number[];
  endCardSeconds: number;
}

export const QC_DURATION_TOLERANCE_S = 1;
export const QC_SUM_TOLERANCE_S = 1.5;
export const QC_MIN_CLIP_S = 2;
/** mean_volume below this counts as a silent track (volumedetect dB). */
export const QC_SILENCE_DB = -60;

/** Build the QC expectation from the composition the render ran with. */
export function qcExpectationFor(
  composition: RenderComposition,
  overlay: RenderAdOverlay,
): QcExpectation {
  return {
    expectedDurationSeconds: overlay.expectedDurationSeconds,
    width: composition.width ?? VIDEO_WIDTH,
    height: composition.height ?? VIDEO_HEIGHT,
    fps: composition.fps ?? VIDEO_FPS,
    clipSeconds: overlay.subtitles.map((s) => s.to - s.from),
    endCardSeconds: overlay.endCard.durationS,
  };
}

/** What ffprobe/volumedetect measured (null = not determinable). */
export interface QcProbeResult {
  durationS: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  meanVolumeDb: number | null;
}

/** Pure rule evaluation — unit-tested without any binary. */
export function evaluateQc(probe: QcProbeResult, exp: QcExpectation): QcFailure[] {
  const failures: QcFailure[] = [];

  if (
    probe.durationS == null ||
    Math.abs(probe.durationS - exp.expectedDurationSeconds) > QC_DURATION_TOLERANCE_S
  ) {
    failures.push({
      rule: 'duration',
      expected: `${exp.expectedDurationSeconds}s ±${QC_DURATION_TOLERANCE_S}s`,
      actual: probe.durationS == null ? 'unknown' : `${probe.durationS.toFixed(2)}s`,
    });
  }
  if (probe.width !== exp.width || probe.height !== exp.height) {
    failures.push({
      rule: 'dimensions',
      expected: `${exp.width}x${exp.height}`,
      actual: `${probe.width ?? '?'}x${probe.height ?? '?'}`,
    });
  }
  if (probe.fps == null || Math.abs(probe.fps - exp.fps) > 0.5) {
    failures.push({
      rule: 'fps',
      expected: String(exp.fps),
      actual: probe.fps == null ? 'unknown' : probe.fps.toFixed(2),
    });
  }
  if (!probe.hasAudio) {
    failures.push({ rule: 'audio_stream', expected: 'present', actual: 'missing' });
  } else if (probe.meanVolumeDb == null || probe.meanVolumeDb < QC_SILENCE_DB) {
    failures.push({
      rule: 'audio_rms',
      expected: `mean_volume > ${QC_SILENCE_DB} dB`,
      actual: probe.meanVolumeDb == null ? 'unknown' : `${probe.meanVolumeDb.toFixed(1)} dB`,
    });
  }
  exp.clipSeconds.forEach((s, i) => {
    if (s < QC_MIN_CLIP_S) {
      failures.push({
        rule: 'clip_min_length',
        expected: `>= ${QC_MIN_CLIP_S}s`,
        actual: `clip ${i + 1}: ${s.toFixed(2)}s`,
      });
    }
  });
  if (probe.durationS != null) {
    const expectedSum = exp.clipSeconds.reduce((a, b) => a + b, 0) + exp.endCardSeconds;
    if (Math.abs(expectedSum - probe.durationS) > QC_SUM_TOLERANCE_S) {
      failures.push({
        rule: 'timeline_sum',
        expected: `${expectedSum.toFixed(2)}s ±${QC_SUM_TOLERANCE_S}s`,
        actual: `${probe.durationS.toFixed(2)}s`,
      });
    }
  }
  return failures;
}

/** Parse `ffprobe -show_format -show_streams -print_format json` output. */
export function parseFfprobe(json: unknown): Omit<QcProbeResult, 'meanVolumeDb'> {
  const root = json as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }[];
  };
  const video = root.streams?.find((s) => s.codec_type === 'video');
  const hasAudio = (root.streams ?? []).some((s) => s.codec_type === 'audio');
  const durationS = root.format?.duration != null ? Number(root.format.duration) : NaN;
  const fps = (() => {
    const raw = video?.avg_frame_rate;
    if (!raw) return null;
    const [num, den] = raw.split('/').map(Number);
    return num && den ? num / den : null;
  })();
  return {
    durationS: Number.isFinite(durationS) ? durationS : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps,
    hasAudio,
  };
}

/** Parse `mean_volume: -23.4 dB` from ffmpeg volumedetect stderr. */
export function parseMeanVolumeDb(stderr: string): number | null {
  const m = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
  return m ? Number(m[1]) : null;
}

/** Run a command, capturing stdout+stderr; never rejects on the exit code. */
function capture(cmd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      out += String(d);
    });
    child.on('error', (err) => reject(new Error(`${cmd} spawn failed: ${err.message}`)));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/**
 * Probe rendered bytes (ffprobe for container/streams, ffmpeg volumedetect
 * for loudness) and evaluate the QC rules. Binaries resolve via
 * FFMPEG_PATH/FFPROBE_PATH → PATH → the packaged ffmpeg-static/ffprobe-static
 * binaries (../../providers/ffmpeg-bin.ts).
 */
export async function runRenderQc(bytes: Uint8Array, exp: QcExpectation): Promise<QcFailure[]> {
  const dir = await mkdtemp(join(tmpdir(), 'coji-qc-'));
  try {
    const file = join(dir, 'render.mp4');
    await writeFile(file, bytes);
    const probeOut = await capture(resolveFfprobePath(), [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
    ]);
    let parsed: Omit<QcProbeResult, 'meanVolumeDb'>;
    try {
      parsed = parseFfprobe(JSON.parse(probeOut.out));
    } catch {
      return [
        {
          rule: 'probe_failed',
          expected: 'ffprobe-parsable output',
          actual: probeOut.out.slice(-300) || '(empty)',
        },
      ];
    }
    const vol = await capture(resolveFfmpegPath(), ['-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
    return evaluateQc({ ...parsed, meanVolumeDb: parseMeanVolumeDb(vol.out) }, exp);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
```

- [ ] **Step 4: Run tests**

Run: `bun test apps/api/src/modules/jobs/render-qc.test.ts`
Expected: pure-тесты PASS; gated — SKIP (до Task 7 на этой машине). Импорт `../../providers/ffmpeg-bin.ts` резолвится после Task 5 Step 2 — если прогон до Task 5 падает на импорте, выполнить Task 5 Step 2 первым (это один файл, без зависимостей).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/jobs/render-qc.ts apps/api/src/modules/jobs/render-qc.test.ts
git commit -m "feat(api): deterministic tech QC for ad renders (ffprobe + volumedetect)"
```

---

### Task 5: render-stage + runner интеграция (adOverlay в payload; QC в render-ветке; failureMessage в read-модели)

**Files:**
- Create: `apps/api/src/providers/ffmpeg-bin.ts`
- Test: `apps/api/src/providers/ffmpeg-bin.test.ts`
- Modify: `apps/api/src/modules/projects/render-stage.ts`
- Modify: `apps/api/src/modules/projects/schema.ts`
- Modify: `apps/api/src/modules/jobs/runner.ts`
- Test: `apps/api/src/modules/jobs/runner-render-qc.test.ts`
- Test: `apps/api/src/modules/projects/render-stage-ad.db.test.ts` (gated)

**Interfaces:**
- Consumes: Task 2 (`loadAdOverlayForProject`), Task 3 (ad-aware провайдер), Task 4 (`runRenderQc`, `qcExpectationFor`).
- Produces: render-джоба ad-проекта несёт `payload.composition.adOverlay`; QC-фейл → `failed` + JSON failureMessage; `RenderStatusDto.failureMessage`; `resolveFfmpegPath`/`resolveFfprobePath`/`resolveBinary`.

- [ ] **Step 1: Write the failing tests**

`apps/api/src/providers/ffmpeg-bin.test.ts`:

```ts
/**
 * Binary resolution chain: env lever → PATH → project-local packaged binary
 * → bare name (the spawn error then surfaces normally). Pure, no spawn.
 */
import { describe, expect, test } from 'bun:test';
import { resolveBinary } from './ffmpeg-bin.ts';

describe('resolveBinary', () => {
  test('env lever wins over everything', () => {
    expect(resolveBinary('ffmpeg', '/custom/ffmpeg', '/packaged/ffmpeg')).toBe('/custom/ffmpeg');
  });

  test('PATH hit beats the packaged fallback (bun is always on PATH under bun test)', () => {
    const resolved = resolveBinary('bun', '', null);
    expect(resolved).not.toBe('bun'); // absolute path from Bun.which
    expect(resolved.toLowerCase()).toContain('bun');
  });

  test('packaged binary when PATH misses; bare name as the last resort', () => {
    expect(resolveBinary('definitely-missing-xyz-123', '', '/packaged/ffmpeg')).toBe('/packaged/ffmpeg');
    expect(resolveBinary('definitely-missing-xyz-123', '', null)).toBe('definitely-missing-xyz-123');
  });
});
```

`apps/api/src/modules/jobs/runner-render-qc.test.ts`:

```ts
/**
 * The runner's render branch runs tech QC when the composition carries an
 * adOverlay (GCO ad-mode). QC failures settle as a normal render failure —
 * failed ApplyResult + STRUCTURED failureMessage (JSON [{rule, expected,
 * actual}]); applyJobResult then marks renders.status='failed' and refunds
 * the hold. UGC renders (no adOverlay) never invoke QC.
 */
import { describe, expect, test } from 'bun:test';
import type { Providers } from '@coji/shared/providers';
import type { QcFailure } from './render-qc.ts';
import { executeJob } from './runner.ts';

type JobArg = Parameters<typeof executeJob>[0];

const OVERLAY = {
  subtitles: [{ from: 0, to: 6, text: 'Line one.' }],
  disclaimerText: 'Earnings are not guaranteed.',
  endCard: { slogan: 'Play. Win.', durationS: 4 },
  uiOverlays: [],
  expectedDurationSeconds: 10,
};

function makeJob(adOverlay: unknown): JobArg {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    projectId: '00000000-0000-0000-0000-000000000002',
    kind: 'render',
    provider: 'ffmpeg',
    externalId: null,
    attempts: 0,
    payload: { composition: { clips: [{ videoUrl: 'http://x/1.mp4' }], ...(adOverlay ? { adOverlay } : {}) } },
  } as unknown as JobArg;
}

function makeProviders(stored: { key?: string }): Providers {
  return {
    image: { async generate() { throw new Error('not used'); } },
    animation: {
      async submit() { throw new Error('not used'); },
      async fetchResult() { throw new Error('not used'); },
    },
    render: {
      async render() {
        return { bytes: new Uint8Array([1, 2, 3]), contentType: 'video/mp4', durationInFrames: 30 };
      },
    },
    storage: {
      async put(key: string) {
        stored.key = key;
        return { key, contentType: 'video/mp4', size: 3 };
      },
      async getSignedUrl() { throw new Error('not used'); },
      async getBytes() { throw new Error('not used'); },
      async getRange() { throw new Error('not used'); },
      async exists() { throw new Error('not used'); },
    },
  } as unknown as Providers;
}

const QC_FAILURES: QcFailure[] = [{ rule: 'fps', expected: '30', actual: '24.00' }];

describe('runner render tech QC', () => {
  test('QC failures → failed result with parseable structured failureMessage; nothing stored', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(OVERLAY), makeProviders(stored), {
      runQc: async () => QC_FAILURES,
    });
    expect(outcome.kind).toBe('apply');
    const result = (outcome as { result: { status: string; failureMessage?: string } }).result;
    expect(result.status).toBe('failed');
    expect(JSON.parse(result.failureMessage as string)).toEqual(QC_FAILURES);
    expect(stored.key).toBeUndefined();
  });

  test('QC pass → completed + output stored under the renders key', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(OVERLAY), makeProviders(stored), {
      runQc: async () => [],
    });
    expect(outcome.kind).toBe('apply');
    const result = (outcome as { result: { status: string; renderOutputUrl?: string } }).result;
    expect(result.status).toBe('completed');
    expect(stored.key).toBe('projects/00000000-0000-0000-0000-000000000002/renders/0');
  });

  test('UGC render (no adOverlay) → QC never invoked', async () => {
    const stored: { key?: string } = {};
    const outcome = await executeJob(makeJob(null), makeProviders(stored), {
      runQc: async () => {
        throw new Error('QC must not run for UGC renders');
      },
    });
    expect(outcome.kind).toBe('apply');
    expect((outcome as { result: { status: string } }).result.status).toBe('completed');
  });
});
```

`apps/api/src/modules/projects/render-stage-ad.db.test.ts`:

```ts
/**
 * DB-backed ad render-stage test (GCO ad-mode). GATED on TEST_DATABASE_URL.
 * Covers: adOverlay lands in the render job payload (subtitle windows from
 * REAL clip durations, amount auto-filled from balanceCents, end card,
 * expected duration), clips are ordered by order_idx, a UGC project gets NO
 * adOverlay, and getProjectRender surfaces the failed job's failureMessage.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AdBeat } from '@coji/shared/compliance';
import { desc, eq } from 'drizzle-orm';
import {
  adBriefs,
  avatars,
  clips,
  creditLedger,
  frames,
  projects,
  providerJobs,
  renders,
  stagePrices,
  uiTemplates,
} from '../../db/tables.ts';
import { type TestDb, applyMigrations, hasTestDb, openTestDb, truncateAll } from '../../db/testing.ts';
import { enqueueExport, getProjectRender } from './render-stage.ts';

const RUN = hasTestDb();
const caller = { userId: 'user_ad_render' };

const BEATS: AdBeat[] = [
  { idx: 1, timeFrom: 0, timeTo: 7, voLine: 'Line one.', avatarAction: 'talks', uiTemplate: 'none' },
  { idx: 2, timeFrom: 7, timeTo: 14, voLine: 'Line two.', avatarAction: 'shows phone', uiTemplate: 'balance' },
];

describe.skipIf(!RUN)('ad render stage (DB-backed)', () => {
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
    await db.insert(stagePrices).values([{ stage: 'render', unit: 'per_export', credits: 30 }]);
    await db.insert(creditLedger).values({ userId: caller.userId, kind: 'topup', credits: 1000, balanceAfter: 1000 });
    await db.insert(uiTemplates).values({
      kind: 'balance',
      imageRef: 'ui-templates/balance.png',
      textRegion: { x: 140, y: 1420, fontSize: 84 },
    });
  });

  async function seedProject(ad: boolean) {
    let briefId: string | null = null;
    if (ad) {
      const [avatar] = await db
        .insert(avatars)
        .values({ userId: caller.userId, name: 'A1', imageRef: 'avatars/1.png', voiceId: 'v1', status: 'approved' })
        .returning();
      const [brief] = await db
        .insert(adBriefs)
        .values({
          userId: caller.userId,
          title: 'Big Secret',
          platform: 'applovin',
          balanceCents: 4200,
          lengthSeconds: 59,
          endCardSlogan: 'Play. Win. Cash out.',
          musicRef: 'music/t.mp3',
          disclaimerText: 'Earnings are not guaranteed. Results may vary.',
          beats: BEATS,
          status: 'in_production',
          avatarV1Id: avatar!.id,
        })
        .returning();
      briefId = brief!.id;
    }
    const [project] = await db
      .insert(projects)
      .values({
        userId: caller.userId,
        prompt: 'Big Secret',
        status: 'clips_ready',
        audioMode: 'tts',
        voiceId: 'v1',
        adBriefId: briefId,
        versionLabel: ad ? 'V1' : null,
      })
      .returning();
    const [frame] = await db
      .insert(frames)
      .values({ projectId: project!.id, idx: 0, imageRef: 'avatars/1.png', status: 'completed' })
      .returning();
    // Insert OUT OF order to prove the export ordering is order_idx-driven.
    // Absolute http video_url passes signing through unchanged (no storage).
    await db.insert(clips).values([
      {
        frameId: frame!.id,
        script: 'Line two.',
        orderIdx: 1,
        videoUrl: 'https://cdn.example/b.mp4',
        durationSeconds: 6,
        status: 'completed',
      },
      {
        frameId: frame!.id,
        script: 'Line one.',
        orderIdx: 0,
        videoUrl: 'https://cdn.example/a.mp4',
        durationSeconds: 6,
        status: 'completed',
      },
    ]);
    return { projectId: project!.id, briefId };
  }

  test('ad export → payload.composition.adOverlay with real timeline + amount; clips in order_idx', async () => {
    const { projectId } = await seedProject(true);
    const res = await enqueueExport(db, { caller, projectId });
    expect(res.status).toBe('enqueued');

    const [job] = await db
      .select()
      .from(providerJobs)
      .where(eq(providerJobs.kind, 'render'))
      .orderBy(desc(providerJobs.createdAt))
      .limit(1);
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    const compClips = composition.clips as { videoUrl: string }[];
    expect(compClips.map((c) => c.videoUrl)).toEqual([
      'https://cdn.example/a.mp4',
      'https://cdn.example/b.mp4',
    ]);

    const overlay = composition.adOverlay as {
      subtitles: { from: number; to: number; text: string }[];
      disclaimerText: string;
      musicUrl?: string;
      endCard: { slogan: string; durationS: number };
      uiOverlays: { from: number; to: number; amountText: string; region: { x: number } }[];
      expectedDurationSeconds: number;
    };
    expect(overlay.subtitles).toEqual([
      { from: 0, to: 6, text: 'Line one.' },
      { from: 6, to: 12, text: 'Line two.' },
    ]);
    expect(overlay.disclaimerText).toBe('Earnings are not guaranteed. Results may vary.');
    expect(overlay.endCard).toMatchObject({ slogan: 'Play. Win. Cash out.', durationS: 4 });
    expect(overlay.expectedDurationSeconds).toBe(59);
    expect(overlay.uiOverlays).toHaveLength(1);
    expect(overlay.uiOverlays[0]).toMatchObject({ from: 6, to: 12, amountText: '$42.00' });
    expect(overlay.uiOverlays[0]!.region.x).toBe(140);
    // Music + template keys are signed for the server-side fetch.
    expect(overlay.musicUrl).toContain('music');
  });

  test('UGC export → no adOverlay (behaviour unchanged)', async () => {
    const { projectId } = await seedProject(false);
    await enqueueExport(db, { caller, projectId });
    const [job] = await db.select().from(providerJobs).where(eq(providerJobs.kind, 'render'));
    const composition = (job!.payload as { composition: Record<string, unknown> }).composition;
    expect(composition.adOverlay).toBeUndefined();
  });

  test('getProjectRender surfaces the failed render job’s failureMessage', async () => {
    const { projectId } = await seedProject(false);
    await db.insert(renders).values({ projectId, status: 'failed' });
    const failureMessage = JSON.stringify([{ rule: 'fps', expected: '30', actual: '24.00' }]);
    await db.insert(providerJobs).values({
      projectId,
      kind: 'render',
      provider: 'ffmpeg',
      status: 'failed',
      attempts: 0,
      idempotencyKey: `render:${projectId}:0`,
      payload: {},
      result: { status: 'failed', failureMessage },
    });
    const view = await getProjectRender(db, projectId);
    expect(view!.status).toBe('failed');
    expect(view!.failureMessage).toBe(failureMessage);
  });
});
```

- [ ] **Step 2: Create ffmpeg-bin.ts (full version, packaged fallback no-op без пакетов)**

`apps/api/src/providers/ffmpeg-bin.ts`:

```ts
/**
 * ffmpeg/ffprobe binary resolution for the render provider + tech QC.
 *
 * Chain: FFMPEG_PATH/FFPROBE_PATH env lever → PATH (Bun.which — the Docker
 * image installs ffmpeg via apk, so that path keeps working unchanged) → the
 * project-local ffmpeg-static/ffprobe-static binaries → the bare name (the
 * spawn error then surfaces as before). The packaged require() is wrapped in
 * try/catch so this module works before the packages are installed.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function packaged(bin: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    if (bin === 'ffmpeg') {
      const p = require('ffmpeg-static') as string | null;
      return p && existsSync(p) ? p : null;
    }
    const m = require('ffprobe-static') as { path?: string };
    return m.path && existsSync(m.path) ? m.path : null;
  } catch {
    return null; // package not installed (pre-wiring checkouts / partial envs)
  }
}

/** Pure resolution chain (exported for tests). */
export function resolveBinary(name: string, envValue: string, packagedPath: string | null): string {
  if (envValue) return envValue;
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  if (packagedPath) return packagedPath;
  return name;
}

export function resolveFfmpegPath(): string {
  return resolveBinary('ffmpeg', process.env.FFMPEG_PATH ?? '', packaged('ffmpeg'));
}

export function resolveFfprobePath(): string {
  return resolveBinary('ffprobe', process.env.FFPROBE_PATH ?? '', packaged('ffprobe'));
}
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `bun test apps/api/src/providers/ffmpeg-bin.test.ts apps/api/src/modules/jobs/runner-render-qc.test.ts`
Expected: bin-test PASS (независим); runner-render-qc FAIL — QC в runner ещё не встроен.
Run: `bun test apps/api/src/modules/projects/render-stage-ad.db.test.ts`
Expected: SKIP без Postgres; с Postgres — FAIL (нет adOverlay/failureMessage).

- [ ] **Step 4: render-stage.ts — adOverlay в composition + failureMessage в read-модели**

В `apps/api/src/modules/projects/render-stage.ts`:

1) Импорты:

```ts
import { and, desc, eq } from 'drizzle-orm';
import type { RenderAdOverlay } from '@coji/shared/providers';
```
(заменить существующий `import { eq } from 'drizzle-orm';`) и добавить:
```ts
import { loadAdOverlayForProject } from '../ads/ad-overlay.ts';
```
В импорте tables добавить `providerJobs`.

2) `CompletedClipRow` — расширить:

```ts
type CompletedClipRow = {
  id: string;
  videoUrl: string;
  trimStartFrame: number | null;
  trimEndFrame: number | null;
  // Ad-mode overlay inputs (per-clip VO line + real provider duration).
  script: string;
  durationSeconds: number | null;
};
```

3) В `buildComposition` — сигнатуру project и select:

```ts
async function buildComposition(
  db: AnyDb,
  project: { id: string; audioUrl: string | null; adBriefId: string | null },
  ...
```

в `.select({...})` добавить поля:

```ts
      trimStartFrame: clips.trimStartFrame,
      trimEndFrame: clips.trimEndFrame,
      script: clips.script,
      durationSeconds: clips.durationSeconds,
```

и заменить `.orderBy(frames.idx)` на:

```ts
    // Stable order: frame idx first (UGC storyboard order), then the clip's own
    // order_idx — ad projects animate ONE frame, so frame idx alone is a tie.
    .orderBy(frames.idx, clips.orderIdx);
```

4) Перед `return { clips: clipInputs, ... }` вставить построение оверлея:

```ts
  // GCO ad-mode: attach the overlay built from the brief + the REAL clip
  // timeline (provider durations + trims). Explicit clip selections (E1
  // reorder/delete) skip the overlay — the beat↔clip positional mapping is
  // undefined for them (documented limitation; ad exports use default order).
  let adOverlay: RenderAdOverlay | undefined;
  if (project.adBriefId && selection == null) {
    const loaded = await loadAdOverlayForProject(db, {
      briefId: project.adBriefId,
      clips: ready.map((r) => ({
        script: r.script,
        durationSeconds: r.durationSeconds,
        trimStartFrame: r.trimStartFrame,
        trimEndFrame: r.trimEndFrame,
      })),
      requestTrims: trims,
      sign: (key) => clipBrowserUrl(key),
    });
    if (loaded) adOverlay = loaded;
  }
```

и в return добавить:

```ts
    ...(project.audioUrl ? { audioUrl: project.audioUrl } : {}),
    ...(adOverlay ? { adOverlay } : {}),
```

Также обновить return-тип функции: добавить `adOverlay?: RenderAdOverlay;` в объектный тип.

5) `getProjectRender` — ЗАМЕНИТЬ целиком:

```ts
/**
 * Latest render status + output_url for a project (web editor polls/downloads)
 * + the failureMessage of the latest render job (structured tech-QC JSON for
 * ad renders, plain text otherwise — the web parses it). `output_url` is
 * normally a storage KEY → re-signed FRESH to a SAME-ORIGIN `/files` URL here
 * (cross-origin `<video>` is blocked by Brave; see Gotcha #13). A legacy
 * absolute URL is passed through unchanged.
 */
export async function getProjectRender(
  db: AnyDb,
  projectId: string,
): Promise<RenderStatusDto | null> {
  const rows = await db
    .select({ status: renders.status, outputUrl: renders.outputUrl, createdAt: renders.createdAt })
    .from(renders)
    .where(eq(renders.projectId, projectId))
    .orderBy(renders.createdAt);
  const latest = rows[rows.length - 1];
  if (!latest) return null;

  const jobRows = await db
    .select({ result: providerJobs.result })
    .from(providerJobs)
    .where(and(eq(providerJobs.projectId, projectId), eq(providerJobs.kind, 'render')))
    .orderBy(desc(providerJobs.createdAt))
    .limit(1);
  const failureMessage =
    typeof jobRows[0]?.result?.failureMessage === 'string'
      ? (jobRows[0].result.failureMessage as string)
      : null;

  return {
    status: latest.status,
    outputUrl: latest.outputUrl ? renderEditorUrl(latest.outputUrl) : latest.outputUrl,
    failureMessage,
  } as RenderStatusDto;
}
```

6) `apps/api/src/modules/projects/schema.ts`:
- `RenderStatusSchema` — добавить поле:

```ts
export const RenderStatusSchema = t.Object({
  status: ChildStatusSchema,
  outputUrl: t.Union([t.String(), t.Null()]),
  // Latest render job's failure message (structured QC JSON for ad renders).
  failureMessage: t.Optional(t.Union([t.String(), t.Null()])),
});
```
- `ProjectViewSchema` — в inline render-объект (поле `render:`) добавить то же `failureMessage: t.Optional(t.Union([t.String(), t.Null()])),`.

- [ ] **Step 5: runner.ts — QC в render-ветке**

В `apps/api/src/modules/jobs/runner.ts`:

1) Импорты (после существующих):

```ts
import type { RenderComposition } from '@coji/shared/providers';
import { qcExpectationFor, runRenderQc } from './render-qc.ts';
```

2) `RunnerOptions` — добавить:

```ts
  /** Test seam for the ad-render tech QC (default: the real ffprobe-based QC). */
  runQc?: typeof runRenderQc;
```

3) `executeJob` — сигнатура:

```ts
export async function executeJob(
  job: ClaimedJob,
  providers: Providers,
  deps?: { runQc?: typeof runRenderQc },
): Promise<ExecuteOutcome> {
```

4) `case 'render'` — ЗАМЕНИТЬ целиком:

```ts
    case 'render': {
      const composition = (job.payload.composition as RenderComposition | undefined) ?? {
        clips: [],
      };
      const out = await providers.render.render(composition);
      // GCO ad-mode: deterministic tech QC of the rendered file BEFORE
      // storing (spec «Тех. QC»). A QC failure settles like any render
      // failure — renders.status='failed', the hold refunded by
      // applyJobResult — with a STRUCTURED failureMessage
      // (JSON [{rule, expected, actual}]).
      const overlay = composition.adOverlay;
      if (overlay) {
        const runQc = deps?.runQc ?? runRenderQc;
        const failures = await runQc(out.bytes, qcExpectationFor(composition, overlay));
        if (failures.length > 0) {
          return {
            kind: 'apply',
            result: {
              status: 'failed',
              failureMessage: JSON.stringify(failures),
              attempt: job.attempts,
            },
          };
        }
      }
      const key = `projects/${job.projectId}/renders/${job.attempts}`;
      await providers.storage.put(key, out.bytes, out.contentType);
      // Persist the durable storage KEY (NOT a short-lived signed/absolute URL),
      // mirroring how clips store a key (ADR-5 / Gotcha #14). getProjectRender
      // re-signs it FRESH to a same-origin /files URL on read.
      return {
        kind: 'apply',
        result: { status: 'completed', renderOutputUrl: key, attempt: job.attempts },
      };
    }
```

5) В `runOnce` — вызов:

```ts
    outcome = await executeJob(job, opts.providers, { runQc: opts.runQc });
```

- [ ] **Step 6: Run tests**

Run: `bun test apps/api/src/modules/jobs/ apps/api/src/modules/projects/ apps/api/src/providers/`
Expected: PASS (runner-render-qc, bin; db-тесты SKIP без Postgres / PASS с Postgres). Существующие runner/jobs тесты остаются зелёными (deps опциональны).
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/providers/ffmpeg-bin.ts apps/api/src/providers/ffmpeg-bin.test.ts apps/api/src/modules/projects/render-stage.ts apps/api/src/modules/projects/schema.ts apps/api/src/modules/jobs/runner.ts apps/api/src/modules/jobs/runner-render-qc.test.ts apps/api/src/modules/projects/render-stage-ad.db.test.ts
git commit -m "feat(api): adOverlay in render payload + tech QC in the runner render path"
```

---

### Task 6: Превью оверлеев в редакторе (Remotion Player)

**Files:**
- Modify: `apps/api/src/modules/ads/schema.ts` (AdOverlaySchema)
- Modify: `apps/api/src/modules/projects/service.ts` (ProjectRecord, RenderStagePort.adOverlay?, метод adOverlay, view-поля)
- Modify: `apps/api/src/modules/projects/repository.ts` (маппинг adBriefId/versionLabel)
- Modify: `apps/api/src/modules/projects/schema.ts` (ProjectViewSchema += adBriefId/versionLabel)
- Modify: `apps/api/src/modules/projects/render-stage.ts` (createDbRenderStage.adOverlay)
- Modify: `apps/api/src/modules/projects/routes.ts` (`GET /:id/ad-overlay`)
- Test: `apps/api/src/modules/projects/ad-overlay-route.test.ts`
- Modify: `apps/web/src/editor-composition.tsx`
- Modify: `apps/web/src/EditorScreen.tsx`
- Modify: `apps/web/src/api.ts`

**Interfaces:**
- Consumes: Task 2 (`loadAdOverlayForProject`, `chunkSubtitles`, `subtitleAtSeconds`), Task 5 (render-stage).
- Produces: `GET /projects/:id/ad-overlay` → `AdOverlay | null` (browser-URL'ы); `EditorCompositionProps.adOverlay?`; `endCardFrames(overlay?, fps)`; `getAdOverlay(projectId)` (web); `ProjectDetailWithFrames.adBriefId?`.

- [ ] **Step 1: Write the failing test**

`apps/api/src/modules/projects/ad-overlay-route.test.ts`:

```ts
/**
 * Acceptance test for GET /projects/:id/ad-overlay — the editor preview's
 * overlay feed. Real Elysia routes via app.handle against in-memory ports
 * (zero DB): the render stage fake supplies the overlay; ownership is the
 * REAL guard (x-user-id escape hatch, see bunfig test preload).
 */
import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { projectsRoutes } from './routes.ts';
import { createProjectsService } from './service.ts';

const OVERLAY: RenderAdOverlay = {
  subtitles: [{ from: 0, to: 6, text: 'Line one.' }],
  disclaimerText: 'Earnings are not guaranteed. Results may vary.',
  endCard: { slogan: 'Play. Win. Cash out.', durationS: 4 },
  uiOverlays: [],
  expectedDurationSeconds: 59,
};

function buildApp(overlay: RenderAdOverlay | null, ownerId = 'owner') {
  const repo = {
    async findById(id: string) {
      return {
        id,
        userId: ownerId,
        prompt: 'p',
        status: 'editing',
        audioMode: 'tts',
        script: null,
        voiceId: 'v1',
        audioUrl: null,
        style: 'american',
        locale: 'en-US',
        gender: 'female',
        autoTrimmed: false,
        adBriefId: overlay ? 'aaaaaaaa-0000-0000-0000-000000000001' : null,
        versionLabel: overlay ? 'V1' : null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    },
  };
  const renderStage = {
    async adOverlay() {
      return overlay;
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: minimal structural fakes over the service ports
  const service = createProjectsService(repo as any, undefined, undefined, renderStage as any);
  return new Elysia().use(projectsRoutes(service));
}

const PID = 'aaaaaaaa-0000-0000-0000-0000000000b1'.replace('b1', '02');

describe('GET /projects/:id/ad-overlay', () => {
  test('ad project → 200 + overlay JSON', async () => {
    const app = buildApp(OVERLAY);
    const res = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'owner' },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RenderAdOverlay;
    expect(body.subtitles).toHaveLength(1);
    expect(body.endCard.durationS).toBe(4);
    expect(body.expectedDurationSeconds).toBe(59);
  });

  test('UGC project → 200 + null; cross-user → 404; anon → 401', async () => {
    const app = buildApp(null);
    const res = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'owner' },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();

    const cross = await app.handle(
      new Request(`http://localhost/projects/${PID}/ad-overlay`, {
        headers: { 'x-user-id': 'attacker' },
      }),
    );
    expect(cross.status).toBe(404);
    const anon = await app.handle(new Request(`http://localhost/projects/${PID}/ad-overlay`));
    expect(anon.status).toBe(401);
  });
});
```

(Если существующие поля ProjectRecord шире — fake-объекту разрешены лишние/недостающие поля через `as any`; тест намеренно структурный.)

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/projects/ad-overlay-route.test.ts`
Expected: FAIL — роута/метода нет (404 на существующем app или typecheck-ошибка `service.adOverlay`).

- [ ] **Step 3: Backend — schema, service, render-stage port, route**

1) `apps/api/src/modules/ads/schema.ts` — в конец добавить:

```ts
// --- Ad overlay (editor preview + render payload mirror) --------------------

export const RenderSubtitleSchema = t.Object({
  from: t.Number(),
  to: t.Number(),
  text: t.String(),
});

export const RenderEndCardSchema = t.Object({
  iconUrl: t.Optional(t.String()),
  slogan: t.String(),
  durationS: t.Number(),
});

export const RenderUiOverlayRegionSchema = t.Object({
  x: t.Number(),
  y: t.Number(),
  fontSize: t.Number(),
});

export const RenderUiOverlaySchema = t.Object({
  from: t.Number(),
  to: t.Number(),
  templateUrl: t.String(),
  amountText: t.String(),
  region: RenderUiOverlayRegionSchema,
});

/** Mirrors RenderAdOverlay (@coji/shared/providers) for the preview route. */
export const AdOverlaySchema = t.Object({
  subtitles: t.Array(RenderSubtitleSchema),
  disclaimerText: t.String(),
  musicUrl: t.Optional(t.String()),
  endCard: RenderEndCardSchema,
  uiOverlays: t.Array(RenderUiOverlaySchema),
  expectedDurationSeconds: t.Number(),
});
export type AdOverlayDto = Static<typeof AdOverlaySchema>;
```

2) `apps/api/src/modules/projects/schema.ts` — в `ProjectViewSchema` после `autoTrimmed`:

```ts
  // GCO ad-mode: set for ad projects (drives the editor's overlay preview);
  // null/absent for UGC projects.
  adBriefId: t.Optional(t.Union([t.String({ format: 'uuid' }), t.Null()])),
  versionLabel: t.Optional(t.Union([t.String(), t.Null()])),
```

3) `apps/api/src/modules/projects/service.ts`:
- `ProjectRecord` += (опциональные, чтобы не ломать in-memory фейки):

```ts
  /** GCO ad-mode (null/undefined for UGC projects). */
  adBriefId?: string | null;
  versionLabel?: string | null;
```
- `RenderStagePort` += :

```ts
  /** Ad overlay for the editor preview (null for UGC / unconfigured). */
  adOverlay?(projectId: string): Promise<RenderAdOverlay | null>;
```
- импорт типа: `import type { RenderAdOverlay } from '@coji/shared/providers';`
- в объекте, возвращаемом `createProjectsService`, добавить метод (рядом с render-методами):

```ts
    /**
     * The ad overlay for the editor preview (GCO ad-mode): subtitles, ticker,
     * end card and UI inserts with BROWSER-loadable asset URLs. Null for UGC
     * projects or when the render stage is unconfigured.
     */
    async adOverlay(caller: AuthContext, id: string): Promise<RenderAdOverlay | null> {
      await ownedOrThrow(caller, id);
      return (await renderStage?.adOverlay?.(id)) ?? null;
    },
```
- в getView (где `...toProjectDto(record), autoTrimmed: record.autoTrimmed,`) добавить:

```ts
        adBriefId: record.adBriefId ?? null,
        versionLabel: record.versionLabel ?? null,
```

4) `apps/api/src/modules/projects/repository.ts` — в `rowToRecord` (рядом с `autoTrimmed: row.autoTrimmed,`):

```ts
    adBriefId: row.adBriefId ?? null,
    versionLabel: row.versionLabel ?? null,
```

5) `apps/api/src/modules/projects/render-stage.ts` — в `createDbRenderStage` return-объект добавить (импорт `loadAdOverlayForProject` уже есть из Task 5):

```ts
    // GCO ad-mode: the editor preview's overlay feed (browser-loadable URLs —
    // clipBrowserUrl yields a same-origin /files URL for local-fs and an
    // absolute presigned URL for S3, both <img>/<Audio>-loadable).
    adOverlay: async (projectId) => {
      const projectRows = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
      const project = projectRows[0];
      if (!project?.adBriefId) return null;
      const rows = await db
        .select({
          script: clips.script,
          durationSeconds: clips.durationSeconds,
          trimStartFrame: clips.trimStartFrame,
          trimEndFrame: clips.trimEndFrame,
        })
        .from(clips)
        .innerJoin(frames, eq(clips.frameId, frames.id))
        .where(eq(frames.projectId, projectId))
        .orderBy(clips.orderIdx);
      return loadAdOverlayForProject(db, {
        briefId: project.adBriefId,
        clips: rows,
        sign: (key) => clipBrowserUrl(key),
      });
    },
```

6) `apps/api/src/modules/projects/routes.ts`:
- импорт: `import { AdOverlaySchema } from '../ads/schema.ts';`
- роут (после `/:id/render-estimate`):

```ts
      // --- Ad overlay for the editor preview (GCO ad-mode) ------------------
      .get(
        '/:id/ad-overlay',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.adOverlay(caller, params.id);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: t.Union([AdOverlaySchema, t.Null()]),
          detail: {
            summary: 'Ad-mode overlay data for the editor preview (owner)',
            tags: ['projects'],
          },
        },
      )
```

- [ ] **Step 4: Run route test + typecheck**

Run: `bun test apps/api/src/modules/projects/ad-overlay-route.test.ts`
Expected: PASS.
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean (существующие service/repository фейки не ломаются — поля опциональны).

- [ ] **Step 5: Web — composition overlays + EditorScreen wiring + api.ts**

`apps/web/src/editor-composition.tsx` — ПОЛНОЕ новое содержимое:

```tsx
/**
 * Browser-side Remotion composition for the editor Player preview.
 *
 * Uses <Video> (not <OffthreadVideo>) — <OffthreadVideo> requires the Remotion
 * server-side renderer (Chromium); in the browser Player we use the standard
 * HTML5 <Video> component which works everywhere.
 *
 * Shape mirrors remotion-compositions.tsx (server) so inputProps are compatible
 * with the RenderProvider's CojiCompositionProps.
 *
 * GCO ad-mode: when `adOverlay` is passed (ad projects), the preview shows the
 * same elements the ffmpeg export burns — chunked subtitles, the scrolling
 * disclaimer ticker, the end card (appended as a Series.Sequence), UI-template
 * inserts with the auto-filled amount, and the background music at low volume.
 * The ticker x-position is computed from the CURRENT FRAME (no CSS animation),
 * so scrubbing stays correct. Documented preview/final drift: text metrics and
 * the music fade-out are approximations of the ffmpeg render.
 */

import { AbsoluteFill, Audio, Img, Series, Video, useCurrentFrame, useVideoConfig } from 'remotion';
import { chunkSubtitles, subtitleAtSeconds } from '@coji/shared/subtitles';

export interface EditorClipProps {
  /** Signed http(s) URL of the clip. */
  videoUrl: string;
  /** Duration of this clip in frames (required for Series.Sequence). */
  durationInFrames: number;
  /** Skip this many frames from the start (Remotion startFrom). */
  startFrom?: number;
  /** Stop at this frame (Remotion endAt). */
  endAt?: number;
}

/** Mirrors RenderAdOverlay (@coji/shared/providers) for the browser preview. */
export interface AdOverlayProps {
  subtitles: { from: number; to: number; text: string }[];
  disclaimerText: string;
  musicUrl?: string;
  endCard: { iconUrl?: string; slogan: string; durationS: number };
  uiOverlays: {
    from: number;
    to: number;
    templateUrl: string;
    amountText: string;
    region: { x: number; y: number; fontSize: number };
  }[];
  expectedDurationSeconds: number;
}

export interface EditorCompositionProps {
  clips: EditorClipProps[];
  /** Optional audio track URL. */
  audioUrl?: string;
  /** GCO ad-mode overlays (ad projects only). */
  adOverlay?: AdOverlayProps;
}

/** Total frames across all clips. */
export function totalFrames(clips: EditorClipProps[]): number {
  return clips.reduce((sum, c) => sum + c.durationInFrames, 0);
}

/** Extra preview frames for the ad end card (appended after the last clip). */
export function endCardFrames(overlay: AdOverlayProps | undefined, fps: number): number {
  return overlay ? Math.max(0, Math.round(overlay.endCard.durationS * fps)) : 0;
}

const TEXT_FONT = 'Roboto, sans-serif';
const TEXT_SHADOW = '0 2px 8px rgba(0,0,0,0.9), 0 0 2px #000';

/** Chunked subtitle cue at the playhead (same chunking as the ffmpeg export). */
function AdSubtitleLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const cue = subtitleAtSeconds(chunkSubtitles(overlay.subtitles), frame / fps);
  if (!cue) return null;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 240, textAlign: 'center' }}>
      <span
        style={{
          fontFamily: TEXT_FONT,
          fontSize: 64,
          fontWeight: 700,
          color: 'white',
          textShadow: TEXT_SHADOW,
          padding: '0 60px',
        }}
      >
        {cue.text}
      </span>
    </div>
  );
}

/** Scrolling disclaimer ticker, frame-driven (scrub-safe), whole duration. */
function AdTickerLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const fontSize = 40;
  // Text width estimate (preview approximation of drawtext's text_w).
  const textWidth = overlay.disclaimerText.length * fontSize * 0.55;
  const cycle = width + textWidth;
  const x = width - (((frame / fps) * 200) % cycle);
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 90, height: 56, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          transform: `translateX(${x}px)`,
          fontFamily: TEXT_FONT,
          fontSize,
          color: 'white',
          textShadow: TEXT_SHADOW,
          whiteSpace: 'nowrap',
        }}
      >
        {overlay.disclaimerText}
      </div>
    </div>
  );
}

/** UI-template inserts (fullscreen PNG + the auto-filled amount) in their windows. */
function AdUiOverlayLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const active = overlay.uiOverlays.filter((o) => t >= o.from && t < o.to);
  return (
    <>
      {active.map((o, i) => (
        // index key is stable — overlay list is static per composition
        // biome-ignore lint/suspicious/noArrayIndexKey: static overlay list
        <div key={i} style={{ position: 'absolute', inset: 0 }}>
          <Img src={o.templateUrl} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          <div
            style={{
              position: 'absolute',
              left: o.region.x,
              top: o.region.y,
              fontFamily: TEXT_FONT,
              fontSize: o.region.fontSize,
              fontWeight: 700,
              color: 'white',
              textShadow: TEXT_SHADOW,
            }}
          >
            {o.amountText}
          </div>
        </div>
      ))}
    </>
  );
}

/** End card: flat bg + centred icon + slogan (no CTA button, same as ffmpeg). */
function AdEndCard({ overlay }: { overlay: AdOverlayProps }) {
  return (
    <AbsoluteFill
      style={{ backgroundColor: '#111', justifyContent: 'center', alignItems: 'center' }}
    >
      {overlay.endCard.iconUrl ? (
        <Img src={overlay.endCard.iconUrl} style={{ width: 280, height: 280, marginBottom: 80 }} />
      ) : null}
      <div
        style={{
          fontFamily: TEXT_FONT,
          fontSize: 72,
          fontWeight: 700,
          color: 'white',
          textAlign: 'center',
          padding: '0 80px',
        }}
      >
        {overlay.endCard.slogan}
      </div>
    </AbsoluteFill>
  );
}

export function CojiEditorComposition({ clips, audioUrl, adOverlay }: EditorCompositionProps) {
  const { fps } = useVideoConfig();
  const ecFrames = endCardFrames(adOverlay, fps);
  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <Series>
        {clips.map((clip, i) => (
          // index key is stable — clips are ordered and caller controls the array
          // biome-ignore lint/suspicious/noArrayIndexKey: ordered clip list, stable
          <Series.Sequence key={i} durationInFrames={clip.durationInFrames}>
            <Video
              src={clip.videoUrl}
              startFrom={clip.startFrom}
              endAt={clip.endAt}
              // COVER to match the ffmpeg export (fill the 9:16 frame, center-crop
              // overflow) so the editor preview is WYSIWYG with the rendered file.
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </Series.Sequence>
        ))}
        {adOverlay && ecFrames > 0 ? (
          <Series.Sequence durationInFrames={ecFrames}>
            <AdEndCard overlay={adOverlay} />
          </Series.Sequence>
        ) : null}
      </Series>
      {adOverlay ? (
        <>
          <AdUiOverlayLayer overlay={adOverlay} />
          <AdSubtitleLayer overlay={adOverlay} />
          <AdTickerLayer overlay={adOverlay} />
        </>
      ) : null}
      {audioUrl ? <Audio src={audioUrl} /> : null}
      {adOverlay?.musicUrl ? <Audio src={adOverlay.musicUrl} volume={0.15} /> : null}
    </AbsoluteFill>
  );
}
```

`apps/web/src/api.ts`:

1) В секцию shared response types (после `RenderStatus`) добавить:

```ts
// ---------------------------------------------------------------------------
// Ad overlay (GCO ad-mode) — editor preview feed
// ---------------------------------------------------------------------------

/** Mirrors the API's AdOverlaySchema (GET /projects/:id/ad-overlay). */
export interface AdOverlay {
  subtitles: { from: number; to: number; text: string }[];
  disclaimerText: string;
  musicUrl?: string;
  endCard: { iconUrl?: string; slogan: string; durationS: number };
  uiOverlays: {
    from: number;
    to: number;
    templateUrl: string;
    amountText: string;
    region: { x: number; y: number; fontSize: number };
  }[];
  expectedDurationSeconds: number;
}

/** GET /projects/:id/ad-overlay — null for UGC projects. */
export async function getAdOverlay(projectId: string): Promise<AdOverlay | null> {
  const result = await api.projects({ id: projectId })['ad-overlay'].get({ headers: authHeaders() });
  return unwrap<AdOverlay | null>(result);
}
```

2) В `ProjectDetailWithFrames` добавить:

```ts
  /** GCO ad-mode: present for ad projects (drives the overlay preview). */
  adBriefId?: string | null;
  versionLabel?: string | null;
```

3) В `RenderStatus` добавить:

```ts
  /** Latest render job's failure message (structured QC JSON for ad renders). */
  failureMessage?: string | null;
```

`apps/web/src/EditorScreen.tsx`:

1) Импорты — добавить:

```ts
import { CojiEditorComposition, type AdOverlayProps, endCardFrames } from './editor-composition.tsx';
```
(заменив существующий импорт `CojiEditorComposition`/`EditorClipProps` — объединить: `import { CojiEditorComposition, type AdOverlayProps, type EditorClipProps, endCardFrames } from './editor-composition.tsx';`) и в импорт из `./api.ts` добавить `getAdOverlay`, тип `AdOverlay`.

2) После `const playerRef = useRef<PlayerRef>(null);` добавить состояние + загрузку:

```ts
  // GCO ad-mode: overlay preview data (null for UGC / until loaded).
  const [adOverlay, setAdOverlay] = useState<AdOverlay | null>(null);
  useEffect(() => {
    if (!project.adBriefId) return;
    let cancelled = false;
    getAdOverlay(project.id)
      .then((o) => {
        if (!cancelled) setAdOverlay(o);
      })
      .catch(() => {
        /* preview degrades to the plain clip playback */
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.adBriefId]);
```

3) Player-блок (строки ~925–934) — ЗАМЕНИТЬ на:

```tsx
              <Player
                ref={playerRef}
                component={CojiEditorComposition}
                inputProps={{
                  clips: compositionClips,
                  audioUrl: project.audioUrl,
                  ...(adOverlay ? { adOverlay: adOverlay as AdOverlayProps } : {}),
                }}
                durationInFrames={Math.max(total + endCardFrames(adOverlay ?? undefined, FPS), 1)}
                compositionWidth={WIDTH}
                compositionHeight={HEIGHT}
                fps={FPS}
                style={{ width: '100%', aspectRatio: `${WIDTH}/${HEIGHT}` }}
              />
```

- [ ] **Step 6: Web typecheck + полный прогон api/web тестов**

Run: `bun run --filter '@coji/web' typecheck`
Expected: clean (Eden-типы подхватывают новый роут из literal-цепочки).
Run: `bun test apps/api/src/modules/projects/ apps/web/src/`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/ads/schema.ts apps/api/src/modules/projects/ apps/web/src/editor-composition.tsx apps/web/src/EditorScreen.tsx apps/web/src/api.ts
git commit -m "feat(api,web): ad overlay preview in the editor Remotion Player"
```

---

### Task 7: ffmpeg-static/ffprobe-static — project-local бинари + env-леверы + Docker font

**Files:**
- Modify: `apps/api/package.json` (deps), `bun.lock` (через bun add)
- Modify: `apps/api/src/config/providers.ts`
- Modify: `apps/api/Dockerfile`
- Modify: `.env.example`

**Interfaces:**
- Consumes: Task 5 (`resolveFfmpegPath` из ffmpeg-bin.ts).
- Produces: рабочий ffmpeg/ffprobe на машине без системных бинарей; smoke-тесты Task 3/4 начинают РЕАЛЬНО выполняться локально.

- [ ] **Step 1: Install the packages**

Run: `cd apps/api && bun add ffmpeg-static ffprobe-static`
Expected: в `apps/api/package.json` dependencies появились оба пакета; postinstall скачал platform-бинари (нужна сеть; бинари в `node_modules/ffmpeg-static/ffmpeg*`, `node_modules/ffprobe-static/...`). Docker-образ НЕ зависит от них (apk ffmpeg находится через PATH и выигрывает у packaged).

- [ ] **Step 2: Wire the provider factory**

`apps/api/src/config/providers.ts`:

1) Импорт:

```ts
import { resolveFfmpegPath } from '../providers/ffmpeg-bin.ts';
```

2) `case 'ffmpeg'` — ЗАМЕНИТЬ на:

```ts
    case 'ffmpeg':
      // Real export = trim + concat the already-rendered clips via ffmpeg.
      // Binary: FFMPEG_PATH env → PATH (apk in the Docker image) → the
      // project-local ffmpeg-static binary (./ffmpeg-bin.ts).
      return new FfmpegRenderProvider({ ffmpegPath: resolveFfmpegPath() });
```

- [ ] **Step 3: Dockerfile font + .env.example**

`apps/api/Dockerfile` — заменить строку установки ffmpeg:

```dockerfile
# ffmpeg — required by the export render (RENDER_PROVIDER=ffmpeg): trims +
# concatenates the already-rendered clips into the final mp4. ttf-freefont
# gives fontconfig at least one resolvable font — the ad overlays' drawtext /
# ASS subtitles fail without any font ('Roboto' substitutes to FreeSans).
RUN apk add --no-cache ffmpeg ttf-freefont
```

`.env.example` — добавить (рядом с provider-переменными):

```bash
# ffmpeg/ffprobe binaries for the export render + ad tech QC.
# Resolution: these env levers → PATH → project-local ffmpeg-static/ffprobe-static.
# FFMPEG_PATH=
# FFPROBE_PATH=
```

- [ ] **Step 4: Verify — smoke suites now RUN**

Run: `bun test apps/api/src/providers/ffmpeg-render.smoke.test.ts apps/api/src/modules/jobs/render-qc.test.ts`
Expected: gated сьюты больше не SKIP на этой машине — PASS (реальный рендер ~10–30s; таймауты 120s уже в тестах).
Run: `bun test apps/api/src/`
Expected: PASS полностью.

- [ ] **Step 5: Commit**

```bash
git add apps/api/package.json bun.lock apps/api/src/config/providers.ts apps/api/Dockerfile .env.example
git commit -m "chore(api): project-local ffmpeg/ffprobe binaries + env levers"
```

---

### Task 8: Web — библиотека аватаров (+ `AvatarDto.imageUrl` в API)

**Files:**
- Modify: `apps/api/src/modules/ads/schema.ts` (AvatarSchema.imageUrl)
- Modify: `apps/api/src/modules/ads/service.ts` (`signPhoto` опция)
- Modify: `apps/api/src/modules/ads/ads-routes.test.ts` (imageUrl assertion)
- Modify: `apps/api/src/app.ts` (wiring signPhoto)
- Modify: `apps/web/src/api.ts`
- Create: `apps/web/src/AvatarsScreen.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/AppHeader.tsx`

**Interfaces:**
- Consumes: `signedUrlFor` (`modules/files/signed-url.ts`); существующие `/ads/avatars*` роуты; `listVoices()` (web).
- Produces: `AvatarDto.imageUrl` (browser-loadable); web-обёртки `listAvatars`, `uploadAvatarPhoto`, `createAvatar`, `setAvatarStatus`; экран `/ads/avatars`.

- [ ] **Step 1: Extend the failing test (imageUrl)**

`apps/api/src/modules/ads/ads-routes.test.ts` — в `buildApp()` заменить создание сервиса:

```ts
  const service = createAdsService(createInMemoryAdsRepository(), production, {
    signPhoto: (key) => `/signed/${key}`,
  });
```

и в тесте `create → pending; approve → approved; photo upload → imageRef; bad type → 415` после `expect(avatar.status).toBe('pending');` добавить:

```ts
    expect(avatar.imageUrl).toBe('/signed/avatars/1.png');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/modules/ads/ads-routes.test.ts`
Expected: FAIL — `imageUrl` отсутствует в DTO (и `createAdsService` не принимает третий аргумент).

- [ ] **Step 3: Backend — schema + service + wiring**

1) `apps/api/src/modules/ads/schema.ts` — в `AvatarSchema` после `imageRef`:

```ts
  // Browser-loadable signed URL of the reference photo (null when no signer
  // is configured, e.g. in-memory test wiring).
  imageUrl: t.Optional(t.Union([t.String(), t.Null()])),
```

2) `apps/api/src/modules/ads/service.ts`:
- сигнатуру фабрики заменить:

```ts
export function createAdsService(
  repo: AdsRepository,
  production?: AdProductionPort,
  opts?: { signPhoto?: (imageRef: string) => string | Promise<string> },
) {
```
- после `toAvatarDto` добавить внутри фабрики (перед `return {`):

```ts
  /** DTO + a browser-loadable photo URL when a signer is configured. */
  async function withPhotoUrl(r: AvatarRecord): Promise<AvatarDto> {
    return {
      ...toAvatarDto(r),
      imageUrl: opts?.signPhoto ? await opts.signPhoto(r.imageRef) : null,
    };
  }
```
- в методах заменить маппинг аватаров: `createAvatar` → `return withPhotoUrl(record);`; `listAvatars` → `return Promise.all(rows.map(withPhotoUrl));`; `setAvatarStatus` → `return withPhotoUrl(updated as AvatarRecord);`.

3) `apps/api/src/app.ts` — wiring adsService заменить:

```ts
// GCO ad-mode: avatar library + briefs with compliance lint + V1/V2 production.
const adsService = createAdsService(createDbAdsRepository(), createDbAdProduction(), {
  signPhoto: (key) => signedUrlFor(key),
});
```
и импорт: `import { signedUrlFor } from './modules/files/signed-url.ts';`

- [ ] **Step 4: Run ads tests + typecheck**

Run: `bun test apps/api/src/modules/ads/`
Expected: PASS.
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean.

- [ ] **Step 5: Web — api wrappers**

`apps/web/src/api.ts` — новая секция после voices:

```ts
// ---------------------------------------------------------------------------
// GCO ad-mode — avatar library
// ---------------------------------------------------------------------------

export type AvatarStatus = 'pending' | 'approved' | 'rejected';

export interface AdAvatar {
  id: string;
  userId: string;
  name: string;
  imageRef: string;
  /** Browser-loadable signed URL of the reference photo. */
  imageUrl?: string | null;
  voiceId: string;
  locale: string;
  gender: string;
  status: AvatarStatus;
  createdAt: string;
  updatedAt: string;
}

/** GET /ads/avatars — the caller's avatar library, newest first. */
export async function listAvatars(): Promise<AdAvatar[]> {
  const result = await api.ads.avatars.get({ headers: authHeaders() });
  return unwrap<AdAvatar[]>(result);
}

/**
 * POST /ads/avatars/photo — raw image bytes → storage key. Raw-fetch shim:
 * the body is NOT JSON, so authHeaders()' Content-Type must be overridden.
 */
export async function uploadAvatarPhoto(file: File): Promise<{ imageRef: string }> {
  const res = await fetch(`${BASE_URL}/ads/avatars/photo`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': file.type },
    body: file,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  return res.json() as Promise<{ imageRef: string }>;
}

/** POST /ads/avatars — create a pending avatar from an uploaded photo + voice. */
export async function createAvatar(input: {
  name: string;
  imageRef: string;
  voiceId: string;
  locale?: string;
  gender?: 'female' | 'male';
}): Promise<AdAvatar> {
  const result = await api.ads.avatars.post(input, { headers: authHeaders() });
  return unwrap<AdAvatar>(result);
}

/** POST /ads/avatars/:id/approve|reject */
export async function setAvatarStatus(
  id: string,
  action: 'approve' | 'reject',
): Promise<AdAvatar> {
  const result = await api.ads.avatars({ id })[action].post({}, { headers: authHeaders() });
  return unwrap<AdAvatar>(result);
}
```

- [ ] **Step 6: AvatarsScreen**

`apps/web/src/AvatarsScreen.tsx`:

```tsx
/**
 * AvatarsScreen — the GCO avatar library (/ads/avatars).
 *
 * Lists the caller's avatars (photo, name, voice, status) with approve/reject
 * (self-service, single-operator per the design spec) and a create form:
 * reference-photo upload (POST /ads/avatars/photo → POST /ads/avatars) plus a
 * voice picker fed by the existing /v2/voices catalog (with audio preview).
 * Only `approved` avatars can be picked into a brief (enforced server-side).
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  type AdAvatar,
  type Voice,
  ApiError,
  createAvatar,
  listAvatars,
  listVoices,
  setAvatarStatus,
  uploadAvatarPhoto,
} from './api.ts';
import { Button, EmptyState } from './components/ui.tsx';

const STATUS_TONE: Record<AdAvatar['status'], string> = {
  pending: 'var(--color-warning, #e0a800)',
  approved: 'var(--color-success, #2ea043)',
  rejected: 'var(--color-error, #d64545)',
};

function AvatarCard({
  avatar,
  onChanged,
}: {
  avatar: AdAvatar;
  onChanged: (a: AdAvatar) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(action: 'approve' | 'reject') {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setAvatarStatus(avatar.id, action));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" data-testid="avatar-card" style={{ gap: '0.5rem' }}>
      {avatar.imageUrl ? (
        <img
          src={avatar.imageUrl}
          alt={avatar.name}
          style={{ width: '100%', aspectRatio: '9/16', objectFit: 'cover', borderRadius: 'var(--radius, 8px)', background: '#000' }}
        />
      ) : (
        <div style={{ width: '100%', aspectRatio: '9/16', borderRadius: 'var(--radius, 8px)', background: '#111' }} />
      )}
      <strong>{avatar.name}</strong>
      <span className="card-subtitle" style={{ fontSize: '0.8rem' }}>
        voice: {avatar.voiceId} · {avatar.locale}
      </span>
      <span className="badge" data-testid="avatar-status" style={{ color: STATUS_TONE[avatar.status] }}>
        {avatar.status}
      </span>
      {error ? <div className="banner banner-error">{error}</div> : null}
      <div className="btn-row">
        {avatar.status !== 'approved' ? (
          <Button variant="primary" loading={busy} onClick={() => act('approve')} data-testid="avatar-approve">
            Approve
          </Button>
        ) : null}
        {avatar.status !== 'rejected' ? (
          <Button variant="danger" loading={busy} onClick={() => act('reject')} data-testid="avatar-reject">
            Reject
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function AvatarsScreen() {
  const navigate = useNavigate();
  const [avatars, setAvatars] = useState<AdAvatar[] | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create form state.
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAvatars(), listVoices().catch(() => [] as Voice[])])
      .then(([a, v]) => {
        if (cancelled) return;
        setAvatars(a);
        setVoices(v);
        if (v.length > 0) setVoiceId((cur) => cur || v[0]!.id);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function previewVoice() {
    const v = voices.find((x) => x.id === voiceId);
    if (v?.previewUrl) void new Audio(v.previewUrl).play().catch(() => {});
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !name.trim() || !voiceId) return;
    setBusy(true);
    setFormError(null);
    try {
      const { imageRef } = await uploadAvatarPhoto(file);
      const avatar = await createAvatar({
        name: name.trim(),
        imageRef,
        voiceId,
        gender,
        locale: voices.find((v) => v.id === voiceId)?.locale ?? 'en-US',
      });
      setAvatars((cur) => [avatar, ...(cur ?? [])]);
      setFile(null);
      setName('');
      if (fileRef.current) fileRef.current.value = '';
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Create failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="content">
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <h1 className="card-title" style={{ margin: 0 }}>Avatar library</h1>
        <Button variant="ghost" onClick={() => navigate('/ads/briefs')} data-testid="nav-briefs">
          Ad briefs →
        </Button>
      </div>

      <form className="card" onSubmit={handleCreate} style={{ marginBottom: '1.5rem', gap: '0.75rem' }}>
        <h2 className="card-title" style={{ fontSize: '1rem' }}>New avatar</h2>
        <label className="card-subtitle" htmlFor="avatar-photo">Reference photo (jpeg/png/webp, ≤10 MB)</label>
        <input
          id="avatar-photo"
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          data-testid="avatar-photo-input"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <input
          className="input"
          placeholder="Avatar name"
          value={name}
          data-testid="avatar-name-input"
          onChange={(e) => setName(e.target.value)}
        />
        <div className="btn-row">
          <select
            className="input"
            value={voiceId}
            data-testid="avatar-voice-select"
            onChange={(e) => setVoiceId(e.target.value)}
            style={{ flex: 1 }}
          >
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.locale})
              </option>
            ))}
          </select>
          <Button type="button" variant="ghost" onClick={previewVoice}>
            ▶ Preview
          </Button>
          <select
            className="input"
            value={gender}
            onChange={(e) => setGender(e.target.value as 'female' | 'male')}
          >
            <option value="female">female</option>
            <option value="male">male</option>
          </select>
        </div>
        {formError ? <div className="banner banner-error">{formError}</div> : null}
        <Button
          variant="primary"
          loading={busy}
          disabled={!file || !name.trim() || !voiceId}
          data-testid="avatar-create-button"
        >
          Create avatar
        </Button>
      </form>

      {loadError ? <div className="banner banner-error">{loadError}</div> : null}
      {avatars === null ? (
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      ) : avatars.length === 0 ? (
        <EmptyState title="No avatars yet" subtitle="Upload a reference photo to create your first avatar." />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '1rem',
          }}
        >
          {avatars.map((a) => (
            <AvatarCard
              key={a.id}
              avatar={a}
              onChanged={(next) =>
                setAvatars((cur) => (cur ?? []).map((x) => (x.id === next.id ? next : x)))
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
```

(Если `EmptyState` имеет другие props — сверить с `apps/web/src/components/ui.tsx` и подстроить; паттерн как в GalleryScreen.)

- [ ] **Step 7: Routing + header**

`apps/web/src/App.tsx`:
1) Импорт: `import { AvatarsScreen } from './AvatarsScreen.tsx';`
2) В `<Routes>` после `/billing`:

```tsx
        <Route path="/ads/avatars" element={<AvatarsScreen />} />
```

`apps/web/src/AppHeader.tsx` — после кнопки `+ New`:

```tsx
        <Button
          variant="ghost"
          onClick={() => navigate('/ads/avatars')}
          data-testid="nav-avatars"
          style={{ fontSize: 'var(--fs-sm)', padding: '0.4rem 0.85rem' }}
        >
          Avatars
        </Button>
```

- [ ] **Step 8: Web typecheck + lint**

Run: `bun run --filter '@coji/web' typecheck && bun run lint`
Expected: clean.

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/modules/ads/schema.ts apps/api/src/modules/ads/service.ts apps/api/src/modules/ads/ads-routes.test.ts apps/api/src/app.ts apps/web/src/api.ts apps/web/src/AvatarsScreen.tsx apps/web/src/App.tsx apps/web/src/AppHeader.tsx
git commit -m "feat(api,web): avatar library screen + signed avatar photo URLs"
```

---

### Task 9: Web — список брифов + редактор (VO-таблица + инлайн нарушения)

**Files:**
- Create: `apps/web/src/lib/briefBeats.ts`
- Test: `apps/web/src/lib/briefBeats.test.ts`
- Modify: `apps/web/src/api.ts`
- Create: `apps/web/src/BriefsScreen.tsx`
- Create: `apps/web/src/BriefEditorScreen.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/AppHeader.tsx`

**Interfaces:**
- Consumes: `/ads/briefs*` API (план 1); `LintViolation {rule, severity, beatIdx?, message}`.
- Produces: web-обёртки `listBriefs`, `getBrief`, `createBrief`, `updateBrief`; типы `AdBeat`, `AdBrief`, `LintViolation`; lib `reindexBeats`, `validateBeats`, `dollarsToCents`, `centsToDollars`; экраны `/ads/briefs`, `/ads/briefs/:id`.

- [ ] **Step 1: Write the failing test**

`apps/web/src/lib/briefBeats.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { centsToDollars, dollarsToCents, reindexBeats, validateBeats } from './briefBeats.ts';

const row = (over: Record<string, unknown> = {}) => ({
  idx: 1,
  timeFrom: 0,
  timeTo: 7,
  voLine: 'Line.',
  avatarAction: 'talks',
  uiTemplate: 'none' as const,
  ...over,
});

describe('reindexBeats', () => {
  test('idx becomes the 1-based position', () => {
    const beats = reindexBeats([row({ idx: 9 }), row({ idx: 3 })]);
    expect(beats.map((b) => b.idx)).toEqual([1, 2]);
  });
});

describe('validateBeats', () => {
  test('clean rows → no errors', () => {
    expect(validateBeats([row(), row({ idx: 2, timeFrom: 7, timeTo: 14 })])).toEqual([]);
  });

  test('empty voLine / bad timing are reported per beat idx', () => {
    const errors = validateBeats([
      row({ idx: 1, voLine: '   ' }),
      row({ idx: 2, timeFrom: 8, timeTo: 8 }),
    ]);
    expect(errors).toEqual([
      { beatIdx: 1, message: 'VO line is empty' },
      { beatIdx: 2, message: 'timeFrom must be < timeTo' },
    ]);
  });
});

describe('money helpers', () => {
  test('dollars → cents (rounds half up, rejects garbage)', () => {
    expect(dollarsToCents('42')).toBe(4200);
    expect(dollarsToCents('3.05')).toBe(305);
    expect(dollarsToCents('abc')).toBeNull();
    expect(dollarsToCents('')).toBeNull();
  });

  test('cents → dollars input value', () => {
    expect(centsToDollars(4200)).toBe('42.00');
    expect(centsToDollars(305)).toBe('3.05');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/web/src/lib/briefBeats.test.ts`
Expected: FAIL — `Cannot find module "./briefBeats.ts"`.

- [ ] **Step 3: lib + api wrappers**

`apps/web/src/lib/briefBeats.ts`:

```ts
/**
 * Pure helpers for the ad-brief editor's VO table (bun:test-able, zero React).
 * The server re-runs the compliance lint on every save — client validation is
 * only UX (catch empty lines / broken timing before the round-trip).
 */

export interface BeatDraft {
  idx: number;
  timeFrom: number;
  timeTo: number;
  voLine: string;
  avatarAction: string;
  uiTemplate: 'none' | 'balance' | 'paypal';
}

/** Re-number beats by position (call before save so idx === 1-based order). */
export function reindexBeats<T extends BeatDraft>(beats: T[]): T[] {
  return beats.map((b, i) => ({ ...b, idx: i + 1 }));
}

export interface BeatRowError {
  beatIdx: number;
  message: string;
}

/** Per-row sanity checks (the compliance lint itself is server-side). */
export function validateBeats(beats: BeatDraft[]): BeatRowError[] {
  const errors: BeatRowError[] = [];
  for (const b of beats) {
    if (!b.voLine.trim()) errors.push({ beatIdx: b.idx, message: 'VO line is empty' });
    if (!(b.timeFrom < b.timeTo))
      errors.push({ beatIdx: b.idx, message: 'timeFrom must be < timeTo' });
  }
  return errors;
}

/** "42.5" → 4250; null on unparseable input. */
export function dollarsToCents(value: string): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || value.trim() === '') return null;
  return Math.round(n * 100);
}

/** 4200 → "42.00" (input value for the balance field). */
export function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}
```

`apps/web/src/api.ts` — новая секция после avatars:

```ts
// ---------------------------------------------------------------------------
// GCO ad-mode — ad briefs
// ---------------------------------------------------------------------------

export type AdPlatform = 'applovin' | 'google';
export type AdBriefStatus = 'draft' | 'lint_failed' | 'ready' | 'in_production' | 'done';
export type UiTemplateKind = 'none' | 'balance' | 'paypal';

export interface AdBeat {
  idx: number;
  timeFrom: number;
  timeTo: number;
  voLine: string;
  avatarAction: string;
  uiTemplate: UiTemplateKind;
}

export interface LintViolation {
  rule: string;
  severity: 'error' | 'warning';
  beatIdx?: number;
  message: string;
}

export interface AdBrief {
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
  createdAt: string;
  updatedAt: string;
}

export interface AdBriefInput {
  title: string;
  platform: AdPlatform;
  balanceCents: number;
  lengthSeconds?: number;
  endCardSlogan: string;
  endCardIconRef?: string | null;
  musicRef?: string | null;
  disclaimerText?: string;
  beats: AdBeat[];
}

/** GET /ads/briefs — the caller's briefs, newest first. */
export async function listBriefs(): Promise<AdBrief[]> {
  const result = await api.ads.briefs.get({ headers: authHeaders() });
  return unwrap<AdBrief[]>(result);
}

/** GET /ads/briefs/:id */
export async function getBrief(id: string): Promise<AdBrief> {
  const result = await api.ads.briefs({ id }).get({ headers: authHeaders() });
  return unwrap<AdBrief>(result);
}

/** POST /ads/briefs — the compliance lint runs server-side on save. */
export async function createBrief(input: AdBriefInput): Promise<AdBrief> {
  const result = await api.ads.briefs.post(input, { headers: authHeaders() });
  return unwrap<AdBrief>(result);
}

/** PUT /ads/briefs/:id — partial patch; the lint re-runs server-side. */
export async function updateBrief(id: string, patch: Partial<AdBriefInput>): Promise<AdBrief> {
  const result = await api.ads.briefs({ id }).put(patch, { headers: authHeaders() });
  return unwrap<AdBrief>(result);
}
```

- [ ] **Step 4: BriefsScreen (list)**

`apps/web/src/BriefsScreen.tsx`:

```tsx
/**
 * BriefsScreen — the GCO ad-brief list (/ads/briefs).
 *
 * Each card: title, platform, lifecycle status and the lint outcome (error /
 * warning counts from the last save). "New brief" creates a draft with a
 * 9-row VO-table skeleton (factbase default) and navigates to the editor.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { type AdBrief, ApiError, createBrief, listBriefs } from './api.ts';
import { Button, EmptyState } from './components/ui.tsx';

const STATUS_TONE: Record<AdBrief['status'], string> = {
  draft: 'var(--color-muted, #888)',
  lint_failed: 'var(--color-error, #d64545)',
  ready: 'var(--color-success, #2ea043)',
  in_production: 'var(--color-accent)',
  done: 'var(--color-success, #2ea043)',
};

export function newBriefSkeleton() {
  return {
    title: 'Untitled brief',
    platform: 'applovin' as const,
    balanceCents: 4200,
    lengthSeconds: 59,
    endCardSlogan: 'Play. Win. Cash out.',
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    beats: Array.from({ length: 9 }, (_, i) => ({
      idx: i + 1,
      timeFrom: Math.round(i * 6.1 * 10) / 10,
      timeTo: Math.round((i + 1) * 6.1 * 10) / 10,
      voLine: `VO line ${i + 1}`,
      avatarAction: 'talks to camera',
      uiTemplate: 'none' as const,
    })),
  };
}

export function BriefsScreen() {
  const navigate = useNavigate();
  const [briefs, setBriefs] = useState<AdBrief[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listBriefs()
      .then((b) => {
        if (!cancelled) setBriefs(b);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleNew() {
    setBusy(true);
    setError(null);
    try {
      const brief = await createBrief(newBriefSkeleton());
      navigate(`/ads/briefs/${brief.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Create failed');
      setBusy(false);
    }
  }

  return (
    <div className="content" style={{ maxWidth: '860px' }}>
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <h1 className="card-title" style={{ margin: 0 }}>Ad briefs</h1>
        <div className="btn-row">
          <Button variant="ghost" onClick={() => navigate('/ads/avatars')}>
            Avatars →
          </Button>
          <Button variant="primary" loading={busy} onClick={handleNew} data-testid="brief-new">
            + New brief
          </Button>
        </div>
      </div>

      {error ? <div className="banner banner-error">{error}</div> : null}
      {briefs === null ? (
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      ) : briefs.length === 0 ? (
        <EmptyState title="No briefs yet" subtitle="Create a brief to start an ad production." />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {briefs.map((b) => {
            const violations = b.lintViolations ?? [];
            const errors = violations.filter((v) => v.severity === 'error').length;
            const warnings = violations.filter((v) => v.severity === 'warning').length;
            return (
              <button
                key={b.id}
                type="button"
                className="card"
                data-testid="brief-card"
                onClick={() => navigate(`/ads/briefs/${b.id}`)}
                style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', gap: '0.25rem' }}
              >
                <div className="btn-row" style={{ justifyContent: 'space-between' }}>
                  <strong>{b.title}</strong>
                  <span className="badge" style={{ color: STATUS_TONE[b.status] }}>
                    {b.status}
                  </span>
                </div>
                <span className="card-subtitle" style={{ fontSize: '0.8rem' }}>
                  {b.platform} · {b.beats.length} beats · {b.lengthSeconds}s
                  {errors > 0 ? ` · ${errors} lint error${errors > 1 ? 's' : ''}` : ''}
                  {warnings > 0 ? ` · ${warnings} warning${warnings > 1 ? 's' : ''}` : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 5: BriefEditorScreen (VO-таблица + нарушения)**

`apps/web/src/BriefEditorScreen.tsx`:

```tsx
/**
 * BriefEditorScreen — the GCO ad-brief editor (/ads/briefs/:id).
 *
 * Brief fields (platform, balance, length, end-card slogan, music track ref,
 * disclaimer) + the VO table (one row per beat: time window, exact VO line,
 * avatar action, UI insert). Save = PUT /ads/briefs/:id — the compliance lint
 * re-runs SERVER-side and the response's status + lintViolations re-render:
 * global violations in a top banner, beat-scoped ones inline under their row.
 * Briefs in in_production/done are read-only (the server locks them too).
 */

import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { type AdBeat, type AdBrief, ApiError, getBrief, updateBrief } from './api.ts';
import { Button } from './components/ui.tsx';
import { centsToDollars, dollarsToCents, reindexBeats, validateBeats } from './lib/briefBeats.ts';

const MAX_BEATS = 20;

export function BriefEditorScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [brief, setBrief] = useState<AdBrief | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Editable fields (hydrated from the loaded brief).
  const [title, setTitle] = useState('');
  const [platform, setPlatform] = useState<AdBrief['platform']>('applovin');
  const [balance, setBalance] = useState('42.00');
  const [lengthSeconds, setLengthSeconds] = useState(59);
  const [endCardSlogan, setEndCardSlogan] = useState('');
  const [musicRef, setMusicRef] = useState('');
  const [disclaimerText, setDisclaimerText] = useState('');
  const [beats, setBeats] = useState<AdBeat[]>([]);

  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getBrief(id)
      .then((b) => {
        if (cancelled) return;
        setBrief(b);
        setTitle(b.title);
        setPlatform(b.platform);
        setBalance(centsToDollars(b.balanceCents));
        setLengthSeconds(b.lengthSeconds);
        setEndCardSlogan(b.endCardSlogan);
        setMusicRef(b.musicRef ?? '');
        setDisclaimerText(b.disclaimerText);
        setBeats(b.beats);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const locked = brief?.status === 'in_production' || brief?.status === 'done';
  const violations = brief?.lintViolations ?? [];
  const globalViolations = violations.filter((v) => v.beatIdx == null);
  const clientErrors = validateBeats(beats);

  function updateBeat(i: number, patch: Partial<AdBeat>) {
    setBeats((cur) => cur.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  }

  function addBeat() {
    setBeats((cur) => {
      const last = cur[cur.length - 1];
      const from = last ? last.timeTo : 0;
      return [
        ...cur,
        {
          idx: cur.length + 1,
          timeFrom: from,
          timeTo: from + 6,
          voLine: '',
          avatarAction: '',
          uiTemplate: 'none',
        },
      ];
    });
  }

  function removeBeat(i: number) {
    setBeats((cur) => reindexBeats(cur.filter((_, j) => j !== i)));
  }

  async function handleSave() {
    if (!id || clientErrors.length > 0) return;
    const balanceCents = dollarsToCents(balance);
    if (balanceCents == null) {
      setSaveError('Balance must be a number (dollars).');
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const updated = await updateBrief(id, {
        title,
        platform,
        balanceCents,
        lengthSeconds,
        endCardSlogan,
        musicRef: musicRef.trim() || null,
        disclaimerText,
        beats: reindexBeats(beats),
      });
      // The server re-linted: status + violations re-render from the response.
      setBrief(updated);
      setBeats(updated.beats);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="page">
        <div className="card">
          <div className="banner banner-error">{loadError}</div>
        </div>
      </div>
    );
  }
  if (!brief) {
    return (
      <div className="page">
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      </div>
    );
  }

  return (
    <div className="content" style={{ maxWidth: '1100px' }}>
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <Button variant="ghost" onClick={() => navigate('/ads/briefs')}>
          ← Briefs
        </Button>
        <span className="badge" data-testid="brief-status">
          {brief.status}
        </span>
      </div>

      {locked ? (
        <div className="banner banner-info">
          This brief is {brief.status} and is locked for edits.
        </div>
      ) : null}
      {brief.status === 'lint_failed' ? (
        <div className="banner banner-error" data-testid="lint-banner">
          The compliance lint blocks production — fix the violations below and save again.
        </div>
      ) : null}
      {globalViolations.length > 0 ? (
        <div className="banner banner-error" data-testid="violations-global">
          <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {globalViolations.map((v, i) => (
              // index key is stable for a server-computed list replaced wholesale
              // biome-ignore lint/suspicious/noArrayIndexKey: server list, replaced wholesale
              <li key={i}>
                <strong>{v.rule}</strong> ({v.severity}): {v.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <fieldset className="card" disabled={locked} style={{ gap: '0.75rem', marginBottom: '1rem' }}>
        <div className="btn-row">
          <input className="input" style={{ flex: 2 }} value={title} data-testid="brief-title"
            onChange={(e) => setTitle(e.target.value)} placeholder="Brief title" />
          <select className="input" value={platform} data-testid="brief-platform"
            onChange={(e) => setPlatform(e.target.value as AdBrief['platform'])}>
            <option value="applovin">applovin</option>
            <option value="google">google</option>
          </select>
          <input className="input" style={{ width: '7rem' }} value={balance} data-testid="brief-balance"
            onChange={(e) => setBalance(e.target.value)} placeholder="Balance $" />
          <input className="input" style={{ width: '6rem' }} type="number" min={10} max={120}
            value={lengthSeconds} data-testid="brief-length"
            onChange={(e) => setLengthSeconds(Number(e.target.value))} placeholder="Length s" />
        </div>
        <input className="input" value={endCardSlogan} data-testid="brief-slogan"
          onChange={(e) => setEndCardSlogan(e.target.value)} placeholder="End card slogan" />
        <input className="input" value={musicRef} data-testid="brief-music"
          onChange={(e) => setMusicRef(e.target.value)} placeholder="Music track ref (storage key, optional)" />
        <textarea className="input" rows={2} value={disclaimerText} data-testid="brief-disclaimer"
          onChange={(e) => setDisclaimerText(e.target.value)} placeholder="Disclaimer text" />
      </fieldset>

      <div className="card" style={{ marginBottom: '1rem', overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', opacity: 0.7 }}>
              <th style={{ padding: '0.25rem' }}>#</th>
              <th style={{ padding: '0.25rem' }}>From</th>
              <th style={{ padding: '0.25rem' }}>To</th>
              <th style={{ padding: '0.25rem', width: '38%' }}>VO (exact line)</th>
              <th style={{ padding: '0.25rem' }}>Avatar action</th>
              <th style={{ padding: '0.25rem' }}>UI insert</th>
              <th style={{ padding: '0.25rem' }} />
            </tr>
          </thead>
          <tbody>
            {beats.map((b, i) => {
              const rowViolations = violations.filter((v) => v.beatIdx === b.idx);
              const rowErrors = clientErrors.filter((v) => v.beatIdx === b.idx);
              return (
                <tr key={b.idx} data-testid="beat-row" style={{ verticalAlign: 'top' }}>
                  <td style={{ padding: '0.25rem' }}>{b.idx}</td>
                  <td style={{ padding: '0.25rem' }}>
                    <input className="input" style={{ width: '4.5rem' }} type="number" step="0.5" min={0}
                      value={b.timeFrom} disabled={locked}
                      onChange={(e) => updateBeat(i, { timeFrom: Number(e.target.value) })} />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <input className="input" style={{ width: '4.5rem' }} type="number" step="0.5" min={0}
                      value={b.timeTo} disabled={locked}
                      onChange={(e) => updateBeat(i, { timeTo: Number(e.target.value) })} />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <textarea className="input" rows={2} value={b.voLine} disabled={locked}
                      data-testid="vo-line-input"
                      onChange={(e) => updateBeat(i, { voLine: e.target.value })} />
                    {[...rowViolations.map((v) => `${v.rule}: ${v.message}`), ...rowErrors.map((v) => v.message)].map(
                      (m, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: derived message list
                        <div key={j} className="card-subtitle"
                          style={{ color: 'var(--color-error, #d64545)', fontSize: '0.75rem' }}
                          data-testid="beat-violation">
                          {m}
                        </div>
                      ),
                    )}
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <input className="input" value={b.avatarAction} disabled={locked}
                      onChange={(e) => updateBeat(i, { avatarAction: e.target.value })} />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <select className="input" value={b.uiTemplate} disabled={locked}
                      data-testid="ui-template-select"
                      onChange={(e) => updateBeat(i, { uiTemplate: e.target.value as AdBeat['uiTemplate'] })}>
                      <option value="none">none</option>
                      <option value="balance">balance</option>
                      <option value="paypal">paypal</option>
                    </select>
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    {!locked && beats.length > 1 ? (
                      <Button variant="ghost" onClick={() => removeBeat(i)}>✕</Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!locked && beats.length < MAX_BEATS ? (
          <Button variant="ghost" onClick={addBeat}>+ Add beat</Button>
        ) : null}
      </div>

      {saveError ? <div className="banner banner-error">{saveError}</div> : null}
      <div className="btn-row">
        <Button variant="primary" loading={busy} disabled={locked || clientErrors.length > 0}
          onClick={handleSave} data-testid="brief-save">
          Save
        </Button>
        {savedAt ? <span className="card-subtitle">Saved at {savedAt}</span> : null}
      </div>
    </div>
  );
}
```

- [ ] **Step 6: Routing + header**

`apps/web/src/App.tsx`:
1) Импорты: `import { BriefsScreen } from './BriefsScreen.tsx';` и `import { BriefEditorScreen } from './BriefEditorScreen.tsx';`
2) В `<Routes>` после `/ads/avatars`:

```tsx
        <Route path="/ads/briefs" element={<BriefsScreen />} />
        <Route path="/ads/briefs/:id" element={<BriefEditorScreen />} />
```

`apps/web/src/AppHeader.tsx` — после кнопки `Avatars`:

```tsx
        <Button
          variant="ghost"
          onClick={() => navigate('/ads/briefs')}
          data-testid="nav-briefs"
          style={{ fontSize: 'var(--fs-sm)', padding: '0.4rem 0.85rem' }}
        >
          Ad briefs
        </Button>
```

- [ ] **Step 7: Run tests + typecheck + lint**

Run: `bun test apps/web/src/`
Expected: PASS.
Run: `bun run --filter '@coji/web' typecheck && bun run lint`
Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add apps/web/src/lib/briefBeats.ts apps/web/src/lib/briefBeats.test.ts apps/web/src/api.ts apps/web/src/BriefsScreen.tsx apps/web/src/BriefEditorScreen.tsx apps/web/src/App.tsx apps/web/src/AppHeader.tsx
git commit -m "feat(web): ad briefs list + editor with VO table and inline lint violations"
```

---

### Task 10: Start V1/V2 из редактора + проекты брифа + QC-отчёт на done-экране

**Files:**
- Modify: `apps/api/src/modules/ads/service.ts` (`AdProductionPort.versionProjects`, метод `versionProjects`, тип `AdVersionProject`)
- Modify: `apps/api/src/modules/ads/production.ts` (impl)
- Modify: `apps/api/src/modules/ads/schema.ts` (AdVersionProjectSchema)
- Modify: `apps/api/src/modules/ads/routes.ts` (`GET /ads/briefs/:id/projects`)
- Modify: `apps/api/src/modules/ads/service.test.ts`, `apps/api/src/modules/ads/ads-routes.test.ts`, `apps/api/src/modules/ads/production.db.test.ts` (фейки + assertions)
- Create: `apps/web/src/lib/parseQcReport.ts`
- Test: `apps/web/src/lib/parseQcReport.test.ts`
- Modify: `apps/web/src/api.ts`
- Modify: `apps/web/src/BriefEditorScreen.tsx` (start-секция)
- Modify: `apps/web/src/ProjectScreen.tsx` (QC-отчёт)

**Interfaces:**
- Consumes: Task 8 (`listAvatars`), Task 9 (BriefEditorScreen), Task 5 (`render.failureMessage`).
- Produces: `GET /ads/briefs/:id/projects` → `[{projectId, versionLabel, status}]`; web `startBrief`, `getBriefProjects`; lib `parseQcFailures`.

- [ ] **Step 1: Extend the failing tests**

1) `apps/api/src/modules/ads/service.test.ts` — в `makeProduction()` fake-объект добавить:

```ts
    async versionProjects() {
      return [
        { projectId: 'aaaaaaaa-0000-0000-0000-000000000001', versionLabel: 'V1', status: 'rendered' },
        { projectId: 'aaaaaaaa-0000-0000-0000-000000000002', versionLabel: 'V2', status: 'editing' },
      ];
    },
```

и новый describe в конец файла:

```ts
describe('version projects', () => {
  test('owner gets the V1/V2 project ids + statuses; cross-user → OwnershipError', async () => {
    const { service } = build();
    const brief = await service.createBrief(caller, cleanBriefInput());
    const rows = await service.versionProjects(caller, brief.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ versionLabel: 'V1', status: 'rendered' });
    await expect(
      service.versionProjects({ userId: 'attacker' }, brief.id),
    ).rejects.toBeInstanceOf(OwnershipError);
  });
});
```

2) `apps/api/src/modules/ads/ads-routes.test.ts` — в `production` fake добавить тот же `versionProjects` (из п.1) и новый describe:

```ts
describe('GET /ads/briefs/:id/projects', () => {
  test('owner → 200 + version rows; cross-user → 404', async () => {
    const { brief } = await newBrief();
    const res = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/projects`, { headers: authHeaders('owner') }),
    );
    expect(res.status).toBe(200);
    const rows = (await res.json()) as { projectId: string; versionLabel: string; status: string }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.versionLabel).toBe('V1');
    const cross = await ctx.app.handle(
      new Request(`http://localhost/ads/briefs/${brief.id}/projects`, { headers: authHeaders('attacker') }),
    );
    expect(cross.status).toBe(404);
  });
});
```

3) `apps/api/src/modules/ads/production.db.test.ts` — в конец первого теста (после settle в clips_ready) добавить:

```ts
    // versionProjects exposes the fan-out for the brief page.
    const versions = await production.versionProjects(brief.id);
    expect(versions).toHaveLength(2);
    expect(versions.find((v) => v.versionLabel === 'V1')!.status).toBe('clips_ready');
    expect(versions.find((v) => v.versionLabel === 'V2')!.projectId).toBe(projectV2Id);
```

4) `apps/web/src/lib/parseQcReport.test.ts`:

```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/api/src/modules/ads/ apps/web/src/lib/parseQcReport.test.ts`
Expected: FAIL — `versionProjects` нет на порту/сервисе; `parseQcReport.ts` не существует.

- [ ] **Step 3: Backend — port + impl + schema + route**

1) `apps/api/src/modules/ads/service.ts`:
- после интерфейса `AdProductionPort` добавить тип:

```ts
/** A version project spawned from a brief (V1/V2), for the brief page. */
export interface AdVersionProject {
  projectId: string;
  versionLabel: string;
  status: string;
}
```
- в `AdProductionPort` добавить метод:

```ts
  /** The version projects spawned from this brief (empty before any start). */
  versionProjects(briefId: string): Promise<AdVersionProject[]>;
```
- в return-объект сервиса добавить метод (после `start`):

```ts
    /** The brief's V1/V2 projects with their live FSM status (owner only). */
    async versionProjects(caller: AuthContext, briefId: string): Promise<AdVersionProject[]> {
      await ownedBriefOrThrow(caller, briefId);
      return requireProduction().versionProjects(briefId);
    },
```

2) `apps/api/src/modules/ads/production.ts` — в return-объект `createDbAdProduction` добавить:

```ts
    async versionProjects(briefId) {
      const rows = await db
        .select({ id: projects.id, versionLabel: projects.versionLabel, status: projects.status })
        .from(projects)
        .where(eq(projects.adBriefId, briefId));
      return rows.map((r: { id: string; versionLabel: string | null; status: string }) => ({
        projectId: r.id,
        versionLabel: r.versionLabel ?? '',
        status: r.status,
      }));
    },
```

3) `apps/api/src/modules/ads/schema.ts` — после `StartVersionsResponseSchema`:

```ts
export const AdVersionProjectSchema = t.Object({
  projectId: t.String({ format: 'uuid' }),
  versionLabel: t.String(),
  status: t.String(),
});
export const AdVersionProjectListSchema = t.Array(AdVersionProjectSchema);
```

(импортировать в routes.ts: `AdVersionProjectListSchema`.)

4) `apps/api/src/modules/ads/routes.ts` — роут после `/:id/start`:

```ts
      .get(
        '/briefs/:id/projects',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.versionProjects(caller, params.id);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AdVersionProjectListSchema,
          detail: {
            summary: 'The brief’s V1/V2 projects with their live status',
            tags: ['ads'],
          },
        },
      )
```

- [ ] **Step 4: Run api tests + typecheck**

Run: `bun test apps/api/src/modules/ads/`
Expected: PASS (db-тест SKIP без Postgres).
Run: `bun run --filter '@coji/api' typecheck`
Expected: clean.

- [ ] **Step 5: Web — parseQcReport + api wrappers**

`apps/web/src/lib/parseQcReport.ts`:

```ts
/**
 * Parse the render failureMessage of an AD render: tech-QC failures are a
 * JSON array of {rule, expected, actual} (see apps/api render-qc). Anything
 * else (plain provider error text) → null, and the UI shows the generic
 * failure banner instead.
 */

export interface QcFailureItem {
  rule: string;
  expected: string;
  actual: string;
}

export function parseQcFailures(message: string | null | undefined): QcFailureItem[] | null {
  if (!message) return null;
  try {
    const parsed = JSON.parse(message) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const items = parsed.filter(
      (x): x is QcFailureItem =>
        typeof x === 'object' &&
        x !== null &&
        typeof (x as { rule?: unknown }).rule === 'string' &&
        typeof (x as { expected?: unknown }).expected === 'string' &&
        typeof (x as { actual?: unknown }).actual === 'string',
    );
    return items.length === parsed.length ? items : null;
  } catch {
    return null;
  }
}
```

`apps/web/src/api.ts` — в ads-секцию добавить:

```ts
export interface AdVersionProject {
  projectId: string;
  versionLabel: string;
  status: string;
}

export interface StartVersionsResult {
  briefId: string;
  status: AdBriefStatus;
  projectV1Id: string;
  projectV2Id: string;
}

/** POST /ads/briefs/:id/start — fan out V1/V2 production (two approved avatars). */
export async function startBrief(
  id: string,
  avatarV1Id: string,
  avatarV2Id: string,
): Promise<StartVersionsResult> {
  const result = await api.ads
    .briefs({ id })
    .start.post({ avatarV1Id, avatarV2Id }, { headers: authHeaders() });
  return unwrap<StartVersionsResult>(result);
}

/** GET /ads/briefs/:id/projects — the spawned V1/V2 projects + live status. */
export async function getBriefProjects(id: string): Promise<AdVersionProject[]> {
  const result = await api.ads.briefs({ id }).projects.get({ headers: authHeaders() });
  return unwrap<AdVersionProject[]>(result);
}
```

- [ ] **Step 6: BriefEditorScreen — start-секция**

В `apps/web/src/BriefEditorScreen.tsx`:

1) Импорты — добавить:

```ts
import {
  type AdAvatar,
  type AdVersionProject,
  getBriefProjects,
  listAvatars,
  startBrief,
} from './api.ts';
```
(объединить с существующим импортом из `./api.ts`.)

2) Внутри `BriefEditorScreen` после состояния `savedAt` добавить:

```tsx
  // Start V1/V2 (ready briefs) + the spawned projects (in_production/done).
  const [avatars, setAvatars] = useState<AdAvatar[]>([]);
  const [avatarV1Id, setAvatarV1Id] = useState('');
  const [avatarV2Id, setAvatarV2Id] = useState('');
  const [versions, setVersions] = useState<AdVersionProject[]>([]);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!brief) return;
    let cancelled = false;
    if (brief.status === 'ready') {
      listAvatars()
        .then((rows) => {
          if (!cancelled) setAvatars(rows.filter((a) => a.status === 'approved'));
        })
        .catch(() => {});
    }
    if (brief.status === 'in_production' || brief.status === 'done') {
      getBriefProjects(brief.id)
        .then((rows) => {
          if (!cancelled) setVersions(rows);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [brief]);

  const startValidation =
    !avatarV1Id || !avatarV2Id
      ? 'Pick two approved avatars.'
      : avatarV1Id === avatarV2Id
        ? 'V1 and V2 must use two different avatars.'
        : null;

  async function handleStart() {
    if (!brief || startValidation) return;
    setStarting(true);
    setStartError(null);
    try {
      const res = await startBrief(brief.id, avatarV1Id, avatarV2Id);
      setVersions([
        { projectId: res.projectV1Id, versionLabel: 'V1', status: 'animating' },
        { projectId: res.projectV2Id, versionLabel: 'V2', status: 'animating' },
      ]);
      setBrief({ ...brief, status: res.status });
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : 'Start failed');
    } finally {
      setStarting(false);
    }
  }
```

3) Перед закрывающим `</div>` компонента (после save `btn-row`) добавить секцию:

```tsx
      {brief.status === 'ready' ? (
        <div className="card" style={{ gap: '0.75rem', marginTop: '1rem' }}>
          <h2 className="card-title" style={{ fontSize: '1rem' }}>Start production (V1 + V2)</h2>
          <div className="btn-row">
            <select className="input" value={avatarV1Id} data-testid="start-avatar-v1"
              onChange={(e) => setAvatarV1Id(e.target.value)} style={{ flex: 1 }}>
              <option value="">V1 avatar…</option>
              {avatars.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <select className="input" value={avatarV2Id} data-testid="start-avatar-v2"
              onChange={(e) => setAvatarV2Id(e.target.value)} style={{ flex: 1 }}>
              <option value="">V2 avatar…</option>
              {avatars.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <Button variant="primary" loading={starting} disabled={!!startValidation}
              onClick={handleStart} data-testid="start-button">
              Start V1/V2
            </Button>
          </div>
          {startValidation ? <span className="card-subtitle">{startValidation}</span> : null}
          {startError ? <div className="banner banner-error">{startError}</div> : null}
        </div>
      ) : null}

      {versions.length > 0 ? (
        <div className="card" style={{ gap: '0.5rem', marginTop: '1rem' }} data-testid="version-projects">
          <h2 className="card-title" style={{ fontSize: '1rem' }}>Version projects</h2>
          {versions.map((v) => (
            <div key={v.projectId} className="btn-row" style={{ justifyContent: 'space-between' }}>
              <span>
                <strong>{v.versionLabel}</strong>{' '}
                <span className="badge">{v.status}</span>
              </span>
              <Button variant="ghost" onClick={() => navigate(`/p/${v.projectId}`)}
                data-testid={`open-project-${v.versionLabel}`}>
                Open editor →
              </Button>
            </div>
          ))}
        </div>
      ) : null}
```

- [ ] **Step 7: ProjectScreen — QC-отчёт на done-экране**

В `apps/web/src/ProjectScreen.tsx`:

1) Импорт: `import { parseQcFailures } from './lib/parseQcReport.ts';`

2) В `case 'done'` ветке, сразу после `const renderFailed = render?.status === 'failed';` добавить:

```tsx
        // Ad renders: the failure message may be a structured tech-QC report.
        const qcFailures = parseQcFailures(render?.failureMessage);
```

3) В ветке `renderFailed` заменить содержимое `<>`…`</>` на:

```tsx
                <>
                  <h1 className="card-title">
                    {qcFailures ? 'Export failed tech QC' : 'Export failed'}
                  </h1>
                  <p className="card-subtitle">
                    {qcFailures
                      ? 'The rendered video did not pass the automated technical checks. Re-open the editor, adjust, and export again.'
                      : 'The final render didn’t complete. Re-open the editor to export again.'}
                  </p>
                  {qcFailures ? (
                    <div
                      className="banner banner-error"
                      style={{ fontSize: '0.85rem', textAlign: 'left' }}
                      data-testid="qc-failures"
                    >
                      <strong>Tech QC report</strong>
                      <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.2rem' }}>
                        {qcFailures.map((f) => (
                          <li key={f.rule}>
                            <code>{f.rule}</code>: expected {f.expected}, got {f.actual}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="banner banner-error" style={{ fontSize: '0.85rem' }}>
                      Your clips are safe — only the final stitch failed.
                    </div>
                  )}
                  <div className="btn-row" style={{ justifyContent: 'center' }}>
                    <ReEditButton projectId={project.id} onReopened={reload} />
                    <Button variant="ghost" onClick={() => navigate('/')}>
                      Back to gallery
                    </Button>
                  </div>
                </>
```

(Объявление `qcFailures` поднять НАД `const stage = stageFor(...)`-блок `inner` — точнее: внутри `case 'done': {` блока, где уже объявлены `render`/`outputUrl`; объявления `render`/`outputUrl`/`renderFailed` уже там.)

- [ ] **Step 8: Run tests + typecheck + lint**

Run: `bun test apps/web/src/ apps/api/src/modules/ads/`
Expected: PASS.
Run: `bun run typecheck && bun run lint`
Expected: clean (web typecheck идёт с NODE_OPTIONS из script).

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/modules/ads/ apps/web/src/lib/parseQcReport.ts apps/web/src/lib/parseQcReport.test.ts apps/web/src/api.ts apps/web/src/BriefEditorScreen.tsx apps/web/src/ProjectScreen.tsx
git commit -m "feat(api,web): start V1/V2 from the brief editor + tech QC report on the done screen"
```

---

### Task 11: Полная верификация

**Files:** — (только прогон; коммит, если появились stray-изменения)

- [ ] **Step 1: Typecheck (all workspaces)**

Run: `bun run typecheck`
Expected: clean (web typecheck идёт с `NODE_OPTIONS=--max-old-space-size=4096` — уже в script).

- [ ] **Step 2: Lint**

Run: `bun run lint`
Expected: clean (biome). Замечания — исправить точечно, без реформата чужих файлов.

- [ ] **Step 3: Full test suite (без DB)**

Run: `bun run test`
Expected: PASS, ноль FAIL. DB-gated сьюты (`*.db.test.ts`) SKIP без Postgres — норма. Real-ffmpeg smoke-сьюты на этой машине выполняются через packaged бинари (Task 7) — PASS.

- [ ] **Step 4: Full test suite (с DB)**

Run: `TEST_DATABASE_URL=postgres://coji:coji@127.0.0.1:5432/coji_test bun run test` (или `DATABASE_URL=…`)
Expected: PASS — включая `ui-templates.db.test.ts`, `render-stage-ad.db.test.ts`, `production.db.test.ts` (в т.ч. новые assertions versionProjects) и все существующие gated сьюты. Без локального Postgres этот шаг пропускается (CI-deferred по конвенции репо).

- [ ] **Step 5: UGC-регрессия рендера**

Run: `bun test apps/api/src/providers/ffmpeg-render.test.ts`
Expected: PASS без каких-либо изменений файла — подтверждение неизменности UGC-пути.

- [ ] **Step 6: Final commit (если есть незакоммиченное)**

```bash
git status --short
# только если есть изменения из шагов 1–5:
git add -A
git commit -m "chore: ad-mode plan-2+3 verification fixes"
```

---

## Что дальше (не входит в этот план)

- **AI-визуал QC** (морфинг фона, цвет глаз, похожесть на знаменитостей) — платный AI-анализ кадров, отдельный seam (спека «Вне скоупа»).
- **Parity оверлеев в Remotion-render** — ad-экспорт идёт через ffmpeg; Remotion-провайдер оверлеи игнорирует (лёгкий рассинхрон превью/финала задокументирован).
- **Ad-экспорт с явной clip-selection** (reorder/delete в редакторе ad-проекта) — сейчас такой экспорт идёт без оверлеев; нужен remapping beats→selection.
- **Генерация VO-скрипта по концепции**, импорт брифов из Monday, webhook для Kling.
- Загрузка кастомных музыкальных треков и end-card иконок через web UI (сейчас — storage key вручную / сиды).
