# Система шаблонов рекламных роликов (T1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Слой шаблонов поверх доказанного H01: декларативный конфиг таймлайна (`t1.json`) + манифест на ролик + параметризованная Remotion-композиция + пайплайн «ассеты → премикс (STS + дакинг) → forced alignment → cues → Remotion → mp4».

**Architecture:** Чистые (pure) модули с юнит-тестами живут в `packages/render-spike/src/templates/` (типы, таймлайн-математика, генерация субтитров). Сетевые/ffmpeg-стадии и оркестратор — в `apps/api/src/scripts/ad-templates/`, рядом с существующими h01-series/hook-conveyor скриптами. Композиция `TemplateAssemble.tsx` переиспользует `CaptionBlock`, `DisclosureBar`, `serveFiles`, пресеты из `src/h01/`. Каждая стадия пишет артефакт на диск в `output/templates/<videoId>/work/`; платные стадии (STS, forced alignment) идемпотентны.

**Tech Stack:** Bun 1.3.14 (runtime + `bun test`), Remotion 4 (`@remotion/bundler`, `@remotion/renderer` — программный рендер, CLI не используется), ffmpeg/ffprobe через `apps/api/src/providers/ffmpeg-bin.ts`, ElevenLabs STS + forced alignment (fetch, `xi-api-key`).

## Global Constraints

- Канва 1080×1920 @ 30fps; disclosure-бар 80px перманентный сверху (как в H01).
- ВСЕ видео-слои в композиции `muted` — звук только из премикс-инпута; в Remotion нет sidechain-компрессора, премикс делается ffmpeg'ом заранее.
- Никакого zod: plain TS interfaces + императивные guard-функции (конвенция h01-series/hook-conveyor).
- Скрипты запускаются как `bun <path>`; env через `loadEnvChain(REPO)` из `apps/api/src/scripts/hook-conveyor/util.ts`; ключ — `required('ELEVENLABS_API_KEY')`.
- Платные стадии идемпотентны: артефакт на диске = пропуск, перезапуск стоит $0. Для переделки — удалить work dir.
- Константы пейджинга субтитров (0.3s gap, страницы 3–6 слов, ≤32 chars, ≤3.0s, ≤950px) портированы из `buildAss` verbatim — не «улучшать» без вердикта Богдана.
- `serveFiles` ключует по basename: все файлы-слоты в манифесте должны иметь РАЗНЫЕ имена файлов.
- Layout T1 (variant A, замещение): геймплей играет непрерывно с 0-й сек; ген-клип (muted) закрывает картинку на первые N сек; эндкард закрывает картинку на последние M сек; геймплейный звук — фоном с нулевой секунды, приглушён под голос.
- Длительность ролика = длительность финальной (ревойснутой) дорожки narration.
- `voiceId: null` в манифесте = бесплатный прогон без STS (draft VO как есть) — для фикстур и черновиков.

---

### Task 1: Типы шаблона/манифеста + `t1.json` + пример манифеста

**Files:**
- Create: `packages/render-spike/src/templates/types.ts`
- Create: `packages/render-spike/src/templates/types.test.ts`
- Create: `packages/render-spike/src/templates/t1.json`
- Create: `packages/render-spike/src/templates/manifest.example.json`

**Interfaces:**
- Consumes: ничего (первый модуль слоя).
- Produces: `TemplateAudioConfig`, `TemplateConfig`, `VideoManifestSlots`, `VideoManifest`, `validateTemplateConfig(c: unknown): string[]`, `validateManifestStructure(m: unknown): string[]`, `loadTemplateConfig(templatesDir: string, id: string): TemplateConfig`, `loadManifest(path: string): VideoManifest`. Ошибки валидации возвращаются массивом строк; loaders бросают `Error` с перечнем.

- [ ] **Step 1: Write the failing test**

`packages/render-spike/src/templates/types.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadManifest,
  loadTemplateConfig,
  validateManifestStructure,
  validateTemplateConfig,
} from './types.ts';

const HERE = resolve(import.meta.dir);

describe('validateTemplateConfig', () => {
  test('t1.json on disk passes structural validation', () => {
    const raw = JSON.parse(readFileSync(join(HERE, 't1.json'), 'utf8'));
    expect(validateTemplateConfig(raw)).toEqual([]);
  });

  test('rejects bad fps / dimensions / audio', () => {
    const base = {
      id: 't1',
      fps: 30,
      width: 1080,
      height: 1920,
      disclosureBarPx: 80,
      audio: { masterTargetLufs: -10, masterToleranceLu: 1, bedBelowNarrationLu: 9, sampleRate: 48000 },
    };
    expect(validateTemplateConfig({ ...base, fps: 0 })).toContain('fps must be > 0');
    expect(validateTemplateConfig({ ...base, width: 0 })[0]).toContain('width');
    expect(validateTemplateConfig({ ...base, audio: { ...base.audio, sampleRate: 0 } })[0]).toContain('sampleRate');
    expect(validateTemplateConfig({ ...base, id: '' })[0]).toContain('id');
  });
});

describe('validateManifestStructure', () => {
  test('manifest.example.json on disk passes structural validation', () => {
    const raw = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure(raw)).toEqual([]);
  });

  test('rejects empty videoId / negative start / empty transcript / empty voiceId', () => {
    const base = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure({ ...base, videoId: '' })[0]).toContain('videoId');
    expect(
      validateManifestStructure({ ...base, slots: { ...base.slots, gameplayStartSec: -1 } })[0],
    ).toContain('gameplayStartSec');
    expect(validateManifestStructure({ ...base, transcript: '' })[0]).toContain('transcript');
    expect(
      validateManifestStructure({ ...base, slots: { ...base.slots, voiceId: '' } })[0],
    ).toContain('voiceId');
  });

  test('rejects a videoId that is unsafe as a directory name', () => {
    const base = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure({ ...base, videoId: '../evil' })[0]).toContain('videoId');
  });
});

describe('loaders', () => {
  test('loadTemplateConfig reads t1.json', () => {
    const c = loadTemplateConfig(HERE, 't1');
    expect(c.fps).toBe(30);
    expect(c.audio.masterTargetLufs).toBe(-10);
  });

  test('loadManifest throws with the error list on an invalid manifest', () => {
    const tmp = join(HERE, '__bad_manifest.test-fixture.json');
    writeFileSync(tmp, JSON.stringify({ videoId: '', template: 't1', slots: {}, transcript: '' }));
    try {
      expect(() => loadManifest(tmp)).toThrow(/videoId/);
    } finally {
      rmSync(tmp, { force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/render-spike/src/templates/types.test.ts`
Expected: FAIL — `Cannot find module "./types.ts"` (или ошибка резолва).

- [ ] **Step 3: Write minimal implementation**

`packages/render-spike/src/templates/types.ts`:

```ts
/** Template system types (design: docs/superpowers/specs/2026-09-05-template-system-design.md).
 *  Template = timeline structure, not assets. Plain TS interfaces + imperative
 *  guards returning error lists — repo convention, no zod in scripts. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TemplateAudioConfig {
  /** Integrated loudness target of the final mix (H01: -10, matches the approved V01 reference). */
  masterTargetLufs: number;
  /** Correction pass triggers when |mix - target| exceeds this (H01: 1.0). */
  masterToleranceLu: number;
  /** Bed sits this many LU under the narration before sidechain ducking (H01: 9). */
  bedBelowNarrationLu: number;
  sampleRate: number;
}

export interface TemplateConfig {
  id: string;
  fps: number;
  width: number;
  height: number;
  /** Permanent disclosure bar height, px (H01: 80). */
  disclosureBarPx: number;
  audio: TemplateAudioConfig;
}

export interface VideoManifestSlots {
  /** Gen-clip mp4 — covers the picture for the first N sec, muted. */
  genClip: string;
  /** Gameplay mp4 — plays continuously from 0:00 under everything. */
  gameplay: string;
  /** Source time (sec) where the gameplay underlay starts. */
  gameplayStartSec: number;
  /** Endcard mp4 — covers the picture for the last M sec, muted. */
  endcard: string;
  /** Draft voiceover audio (wav/mp3) — the STS source. */
  draftVoiceover: string;
  /** ElevenLabs voice_id for STS; null = keep the draft voice (free dry runs). */
  voiceId: string | null;
  /** StylePreset id from h01/style-presets.ts; undefined = approved v18 default. */
  captionPreset?: string;
}

export interface VideoManifest {
  /** Used as the output directory name — must be path-safe. */
  videoId: string;
  /** Template id, e.g. 't1' → templates/t1.json. */
  template: string;
  slots: VideoManifestSlots;
  /** Verbatim voiceover text — forced alignment needs the exact transcript. */
  transcript: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(errors: string[], v: unknown, field: string, minExclusive: number): void {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= minExclusive) {
    errors.push(`${field} must be > ${minExclusive}`);
  }
}

export function validateTemplateConfig(c: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(c)) return ['template config must be an object'];
  if (typeof c.id !== 'string' || c.id.length === 0) errors.push('id must be a non-empty string');
  num(errors, c.fps, 'fps', 0);
  num(errors, c.width, 'width', 0);
  num(errors, c.height, 'height', 0);
  num(errors, c.disclosureBarPx, 'disclosureBarPx', 0);
  if (!isObj(c.audio)) {
    errors.push('audio must be an object');
  } else {
    num(errors, c.audio.masterToleranceLu, 'audio.masterToleranceLu', 0);
    num(errors, c.audio.bedBelowNarrationLu, 'audio.bedBelowNarrationLu', 0);
    num(errors, c.audio.sampleRate, 'audio.sampleRate', 0);
    if (typeof c.audio.masterTargetLufs !== 'number' || !Number.isFinite(c.audio.masterTargetLufs)) {
      errors.push('audio.masterTargetLufs must be a finite number');
    }
  }
  return errors;
}

export function validateManifestStructure(m: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(m)) return ['manifest must be an object'];
  if (typeof m.videoId !== 'string' || !/^[A-Za-z0-9._-]+$/.test(m.videoId)) {
    errors.push('videoId must be non-empty and path-safe ([A-Za-z0-9._-])');
  }
  if (typeof m.template !== 'string' || m.template.length === 0) {
    errors.push('template must be a non-empty string');
  }
  if (!isObj(m.slots)) {
    errors.push('slots must be an object');
  } else {
    for (const key of ['genClip', 'gameplay', 'endcard', 'draftVoiceover'] as const) {
      if (typeof m.slots[key] !== 'string' || (m.slots[key] as string).length === 0) {
        errors.push(`slots.${key} must be a non-empty string`);
      }
    }
    if (
      typeof m.slots.gameplayStartSec !== 'number' ||
      !Number.isFinite(m.slots.gameplayStartSec) ||
      m.slots.gameplayStartSec < 0
    ) {
      errors.push('slots.gameplayStartSec must be a finite number >= 0');
    }
    if (m.slots.voiceId !== null && (typeof m.slots.voiceId !== 'string' || m.slots.voiceId.length === 0)) {
      errors.push('slots.voiceId must be null or a non-empty string');
    }
    if (m.slots.captionPreset !== undefined && typeof m.slots.captionPreset !== 'string') {
      errors.push('slots.captionPreset must be a string when present');
    }
  }
  if (typeof m.transcript !== 'string' || m.transcript.trim().length === 0) {
    errors.push('transcript must be a non-empty string');
  }
  return errors;
}

export function loadTemplateConfig(templatesDir: string, id: string): TemplateConfig {
  const path = join(templatesDir, `${id}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validateTemplateConfig(raw);
  if (errors.length) throw new Error(`invalid template ${path}:\n- ${errors.join('\n- ')}`);
  return raw as TemplateConfig;
}

export function loadManifest(path: string): VideoManifest {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validateManifestStructure(raw);
  if (errors.length) throw new Error(`invalid manifest ${path}:\n- ${errors.join('\n- ')}`);
  return raw as VideoManifest;
}
```

`packages/render-spike/src/templates/t1.json`:

```json
{
  "id": "t1",
  "fps": 30,
  "width": 1080,
  "height": 1920,
  "disclosureBarPx": 80,
  "audio": {
    "masterTargetLufs": -10,
    "masterToleranceLu": 1.0,
    "bedBelowNarrationLu": 9,
    "sampleRate": 48000
  }
}
```

`packages/render-spike/src/templates/manifest.example.json`:

```json
{
  "videoId": "T1-EXAMPLE",
  "template": "t1",
  "slots": {
    "genClip": "assets/genclip.mp4",
    "gameplay": "assets/gameplay.mp4",
    "gameplayStartSec": 0,
    "endcard": "assets/endcard.mp4",
    "draftVoiceover": "assets/draft_vo.wav",
    "voiceId": null,
    "captionPreset": "S01"
  },
  "transcript": "Verbatim draft voiceover text — forced alignment needs the exact transcript."
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test packages/render-spike/src/templates/types.test.ts`
Expected: PASS (8 тестов).

- [ ] **Step 5: Commit**

```bash
git add packages/render-spike/src/templates/
git commit -m "feat(render-spike): template system types + t1 config + manifest example"
```

---

### Task 2: Таймлайн-математика и probe-валидация

**Files:**
- Create: `packages/render-spike/src/templates/timeline.ts`
- Create: `packages/render-spike/src/templates/timeline.test.ts`

**Interfaces:**
- Consumes: `VideoManifest` из `./types.ts` (Task 1).
- Produces: `ProbedVideo`, `ProbedAssets`, `Timeline`, `buildTimeline(input): Timeline`, `validateProbedAssets(m: VideoManifest, p: ProbedAssets): string[]`. `buildTimeline` принимает `{ fps, voSec, genClipSec, endcardSec, gameplayStartSec }` и возвращает кадры: `totalFrames`, `genClipFrames`, `endcardFrames`, `gameplayStartFrame`. Раннер (Task 6) и оркестратор (Task 9) опираются на эти имена.

- [ ] **Step 1: Write the failing test**

`packages/render-spike/src/templates/timeline.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { buildTimeline, validateProbedAssets, type ProbedAssets } from './timeline.ts';
import type { VideoManifest } from './types.ts';

const manifest: VideoManifest = {
  videoId: 'T1-X',
  template: 't1',
  slots: {
    genClip: 'gen.mp4',
    gameplay: 'gp.mp4',
    gameplayStartSec: 8.348,
    endcard: 'end.mp4',
    draftVoiceover: 'vo.wav',
    voiceId: null,
  },
  transcript: 'Hello world this is a test.',
};

const okProbed: ProbedAssets = {
  genClip: { durationSec: 5.17, width: 1080, height: 1920, fps: 30 },
  gameplay: { durationSec: 30.04, width: 1080, height: 1920, fps: 30 },
  endcard: { durationSec: 3.0, width: 1080, height: 1920, fps: 30 },
  voSec: 12.16,
};

describe('buildTimeline', () => {
  test('seconds → frames at the template fps', () => {
    const tl = buildTimeline({
      fps: 30,
      voSec: 12.16,
      genClipSec: 5.17,
      endcardSec: 3.0,
      gameplayStartSec: 8.348,
    });
    expect(tl.totalFrames).toBe(365);
    expect(tl.genClipFrames).toBe(155);
    expect(tl.endcardFrames).toBe(90);
    expect(tl.gameplayStartFrame).toBe(250);
  });
});

describe('validateProbedAssets', () => {
  test('a coherent probe set passes', () => {
    expect(validateProbedAssets(manifest, okProbed)).toEqual([]);
  });

  test('gen-clip longer than gameplay → error (spec rule)', () => {
    const p = { ...okProbed, genClip: { ...okProbed.genClip, durationSec: 31 } };
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('gen-clip'))).toBe(true);
  });

  test('gameplay too short from the start offset → error', () => {
    const p = { ...okProbed, gameplay: { ...okProbed.gameplay, durationSec: 15 } };
    // 15 - 8.348 = 6.65s < 12.16s narration
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('gameplay'))).toBe(true);
  });

  test('gen-clip + endcard longer than narration → error', () => {
    const p = { ...okProbed, endcard: { ...okProbed.endcard, durationSec: 8 } };
    expect(validateProbedAssets(manifest, p).some((e) => e.includes('endcard'))).toBe(true);
  });

  test('fps below 24 / missing stream → errors', () => {
    const p1 = { ...okProbed, genClip: { ...okProbed.genClip, fps: 15 } };
    expect(validateProbedAssets(manifest, p1).some((e) => e.includes('fps'))).toBe(true);
    const p2 = { ...okProbed, gameplay: { ...okProbed.gameplay, width: 0, height: 0 } };
    expect(validateProbedAssets(manifest, p2).some((e) => e.includes('gameplay'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/render-spike/src/templates/timeline.test.ts`
Expected: FAIL — модуль не существует.

- [ ] **Step 3: Write minimal implementation**

`packages/render-spike/src/templates/timeline.ts`:

```ts
/** T1 timeline math + probed-asset validation (spec: "манифест валидируется
 *  до рендера: все файлы есть, ген-клип ≤ геймплея, fps/разрешение").
 *  Pure module — no fs/ffprobe here; probing lives in apps/api probe.ts. */
import type { VideoManifest } from './types.ts';

export interface ProbedVideo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export interface ProbedAssets {
  genClip: ProbedVideo;
  gameplay: ProbedVideo;
  endcard: ProbedVideo;
  /** Seconds of the final narration track (revoiced, or the draft when voiceId is null). */
  voSec: number;
}

export interface Timeline {
  totalFrames: number;
  /** Gen-clip overlay window: frames [0, genClipFrames). */
  genClipFrames: number;
  /** Endcard overlay window: frames [totalFrames - endcardFrames, totalFrames). */
  endcardFrames: number;
  /** Source frame where the gameplay underlay starts (OffthreadVideo startFrom). */
  gameplayStartFrame: number;
}

export function buildTimeline(input: {
  fps: number;
  voSec: number;
  genClipSec: number;
  endcardSec: number;
  gameplayStartSec: number;
}): Timeline {
  return {
    totalFrames: Math.round(input.voSec * input.fps),
    genClipFrames: Math.round(input.genClipSec * input.fps),
    endcardFrames: Math.max(1, Math.round(input.endcardSec * input.fps)),
    gameplayStartFrame: Math.round(input.gameplayStartSec * input.fps),
  };
}

const MIN_FPS = 24;

export function validateProbedAssets(m: VideoManifest, p: ProbedAssets): string[] {
  const errors: string[] = [];
  const videos = { genClip: p.genClip, gameplay: p.gameplay, endcard: p.endcard } as const;
  for (const [name, v] of Object.entries(videos)) {
    if (!Number.isFinite(v.durationSec) || v.durationSec <= 0) {
      errors.push(`${name}: invalid duration ${v.durationSec}`);
    }
    if (v.width <= 0 || v.height <= 0) {
      errors.push(`${name}: no video stream (got ${v.width}x${v.height})`);
    }
    if (Number.isFinite(v.fps) && v.fps > 0 && v.fps < MIN_FPS) {
      errors.push(`${name}: fps ${v.fps.toFixed(2)} below ${MIN_FPS}`);
    }
  }
  if (!Number.isFinite(p.voSec) || p.voSec <= 0) {
    errors.push(`narration: invalid duration ${p.voSec}`);
  }
  if (p.genClip.durationSec > p.gameplay.durationSec) {
    errors.push(
      `gen-clip (${p.genClip.durationSec.toFixed(2)}s) longer than gameplay (${p.gameplay.durationSec.toFixed(2)}s)`,
    );
  }
  const gameplayCover = p.gameplay.durationSec - m.slots.gameplayStartSec;
  if (gameplayCover < p.voSec) {
    errors.push(
      `gameplay from ${m.slots.gameplayStartSec}s covers ${gameplayCover.toFixed(2)}s, narration needs ${p.voSec.toFixed(2)}s`,
    );
  }
  if (p.genClip.durationSec + p.endcard.durationSec > p.voSec) {
    errors.push(
      `gen-clip + endcard (${(p.genClip.durationSec + p.endcard.durationSec).toFixed(2)}s) longer than narration (${p.voSec.toFixed(2)}s)`,
    );
  }
  return errors;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test packages/render-spike/src/templates/timeline.test.ts`
Expected: PASS (6 тестов).

- [ ] **Step 5: Commit**

```bash
git add packages/render-spike/src/templates/timeline.ts packages/render-spike/src/templates/timeline.test.ts
git commit -m "feat(render-spike): T1 timeline math + probed asset validation"
```

---

### Task 3: Генерация караоке-субтитров из forced alignment (без ASS-раундтрипа)

**Files:**
- Create: `packages/render-spike/src/templates/caption-cues.ts`
- Create: `packages/render-spike/src/templates/caption-cues.test.ts`

**Interfaces:**
- Consumes: тип `CaptionCue` из `../h01/H01Captions.tsx`.
- Produces: `AlignWord { text: string; start: number; end: number }`, `CharAlignment { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }`, `wordsFromAlignment(a: CharAlignment): AlignWord[]`, `buildCaptionCues(words: AlignWord[]): CaptionCue[]`. Раннер (Task 6) строит cues как `buildCaptionCues(wordsFromAlignment(alignment))`; `CharAlignment` — это и формат `alignment.json` на диске (пишет Task 8).

Пейджинг портирован из `buildAss` в `apps/api/src/scripts/h01-series/assemble-h01-series.ts` (правила v13/v14, одобрены Богданом 2026-09-01): фразы режутся по пунктуации `[.,?!]` и паузам ≥0.3s; короткие фразы (<3 слов) сливаются вперёд, пока ≤6 слов/≤32 chars/≤3.0s; страницы набираются жадно ≤6 слов и ≤32 chars; страница длиннее 3.0s делится пополам; перенос ≤2 строк по ширине (оценка для Arial Black 100, лимит 950px); один cue на слово, активное слово `hot`, страница не меняется внутри; висячие `,`/`.` на концах строк/страниц обрезаются (вопросительный — нет); события вплотную, без зазоров.

- [ ] **Step 1: Write the failing test**

`packages/render-spike/src/templates/caption-cues.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { buildCaptionCues, wordsFromAlignment, type AlignWord, type CharAlignment } from './caption-cues.ts';

function word(text: string, start: number, end: number): AlignWord {
  return { text, start, end };
}

/** n words, 0.4s each, back-to-back. Lowercase on purpose — the uppercase
 *  assertion below must actually exercise the mapping. */
function words(n: number, startAt = 0): AlignWord[] {
  return Array.from({ length: n }, (_, i) => word(`word${i}`, startAt + i * 0.4, startAt + i * 0.4 + 0.35));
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
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual(['WORD0', 'WORD1', 'WORD2', 'WORD3', 'WORD4']);
    expect(cues[5]!.lines.flat().map((s) => s.t)).toEqual(['WORD5', 'WORD6', 'WORD7', 'WORD8', 'WORD9']);
    // page text fixed within the page, only the hot flag moves
    expect(cues[4]!.lines.flat().map((s) => s.t)).toEqual(cues[0]!.lines.flat().map((s) => s.t));
    expect(cues[4]!.lines.flat().filter((s) => s.hot).map((s) => s.t)).toEqual(['WORD4']);
  });

  test('punctuation ends a phrase', () => {
    const cues = buildCaptionCues([
      word('HELLO.', 0, 0.3), word('WORLD', 0.35, 0.65), word('THIS', 0.7, 1.0),
      word('IS', 1.05, 1.25), word('IT', 1.3, 1.5),
    ]);
    // "HELLO. WORLD" (2 words) merges forward into the 3-word phrase → one 5-word page
    expect(cues[0]!.lines.flat().length).toBe(5);
  });

  test('a >=0.3s gap ends a phrase', () => {
    const cues = buildCaptionCues([
      word('ONE', 0, 0.3), word('TWO', 0.35, 0.6), word('THREE', 0.65, 0.95),
      word('FOUR', 1.5, 1.8), word('FIVE', 1.85, 2.1), word('SIX', 2.15, 2.4),
    ]);
    // gap 0.55s before FOUR → two 3-word pages
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual(['ONE', 'TWO', 'THREE']);
    expect(cues[3]!.lines.flat().map((s) => s.t)).toEqual(['FOUR', 'FIVE', 'SIX']);
  });

  test('a page spanning > 3.0s is halved', () => {
    // single letters stay under the 32-char cap, so the 3.0s span rule is what splits
    const slow = ['A', 'B', 'C', 'D', 'E', 'F'].map((t, i) => word(t, i * 0.6, i * 0.6 + 0.55));
    const cues = buildCaptionCues(slow);
    expect(cues[0]!.lines.flat().map((s) => s.t)).toEqual(['A', 'B', 'C']);
    expect(cues[3]!.lines.flat().map((s) => s.t)).toEqual(['D', 'E', 'F']);
  });

  test('wide words wrap to a second line (<=2 lines, 950px @ size 100)', () => {
    const cues = buildCaptionCues([
      word('WWWWWWWW', 0, 0.4), word('WWWWWWWW', 0.45, 0.85), word('GO', 0.9, 1.2),
    ]);
    expect(cues[0]!.lines.length).toBe(2);
    expect(cues[0]!.lines[0]!.map((s) => s.t)).toEqual(['WWWWWWWW']);
  });

  test('dangling comma/period stripped at line ends, "?" kept', () => {
    const cues = buildCaptionCues([
      word('READ', 0, 0.3), word('EACH', 0.35, 0.6), word('TASK,', 0.65, 0.95),
      word('READY?', 1.0, 1.3), word('GO', 1.35, 1.6), word('NOW', 1.65, 1.9),
    ]);
    // "TASK," is last word of the first 3-word line/page → comma stripped; "READY?" keeps "?"
    const first = cues[0]!.lines.flat().map((s) => s.t);
    expect(first).toContain('TASK');
    expect(first).not.toContain('TASK,');
    const second = cues[3]!.lines.flat().map((s) => s.t);
    expect(second).toContain('READY?');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/render-spike/src/templates/caption-cues.test.ts`
Expected: FAIL — модуль не существует.

- [ ] **Step 3: Write minimal implementation**

`packages/render-spike/src/templates/caption-cues.ts`:

```ts
/** Paged karaoke captions for the template pipeline: forced-alignment words →
 *  CaptionCue[] directly (no ASS round-trip). Paging rules ported verbatim from
 *  buildAss in apps/api/src/scripts/h01-series/assemble-h01-series.ts
 *  (v13/v14, approved by Bogdan 2026-09-01) — do not tune without a verdict. */
import type { CaptionCue, CaptionSpan } from '../h01/H01Captions.tsx';

export interface AlignWord {
  text: string;
  start: number;
  end: number;
}

/** Normalized ElevenLabs forced-alignment shape (parallel arrays). */
export interface CharAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

/** Words (text + start/end seconds) from character-level alignment.
 *  Verbatim copy of wordsFromAlignment() in assemble-h01-series.ts. */
export function wordsFromAlignment(a: CharAlignment): AlignWord[] {
  const words: AlignWord[] = [];
  let cur: AlignWord | null = null;
  for (let i = 0; i < a.characters.length; i++) {
    const ch = a.characters[i]!;
    if (ch === ' ' || ch === '\n') {
      if (cur) {
        words.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) cur = { text: '', start: a.character_start_times_seconds[i]!, end: a.character_end_times_seconds[i]! };
    cur.text += ch;
    cur.end = a.character_end_times_seconds[i]!;
  }
  if (cur) words.push(cur);
  return words;
}

/** Rough width estimate for Arial Black italic caps, in px (from buildAss). */
function estWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) {
    em += ch === ' ' ? 0.3 : /[MW]/.test(ch) ? 0.95 : /[IJ.,:'!?]/.test(ch) ? 0.38 : 0.66;
  }
  return em * size;
}

const GAP_SPLIT_S = 0.3;
const PAGE_MIN_WORDS = 3;
const PAGE_TARGET = 6;
const PAGE_MAX_CHARS = 32;
const PAGE_MAX_SPAN_S = 3.0;
const LINE_MAX_PX = 950;
const BODY_SIZE = 100;
const END_PAD_S = 0.2;

export function buildCaptionCues(bodyWords: AlignWord[]): CaptionCue[] {
  if (bodyWords.length === 0) return [];
  const charCount = (ws: AlignWord[]): number =>
    ws.map((w) => w.text.length).reduce((a, b) => a + b, 0) + ws.length - 1;
  const span = (ws: AlignWord[]): number => ws[ws.length - 1]!.end - ws[0]!.start;

  // 1. Phrase split: punctuation (. , ? !) ends a phrase; a >=0.3s alignment
  //    gap before the next word also ends it.
  const phrases: AlignWord[][] = [];
  let phrase: AlignWord[] = [];
  for (let i = 0; i < bodyWords.length; i++) {
    const w = bodyWords[i]!;
    phrase.push(w);
    const next = bodyWords[i + 1];
    const gap = next ? next.start - w.end : 0;
    if (/[.,?!]$/.test(w.text) || gap >= GAP_SPLIT_S) {
      phrases.push(phrase);
      phrase = [];
    }
  }
  if (phrase.length) phrases.push(phrase);

  // 2. Merge too-short phrases forward when the merged page stays in limits.
  const merged: AlignWord[][] = [];
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i]!;
    const next = phrases[i + 1];
    if (
      p.length < PAGE_MIN_WORDS &&
      next &&
      [...p, ...next].length <= PAGE_TARGET &&
      charCount([...p, ...next]) <= PAGE_MAX_CHARS &&
      span([...p, ...next]) <= PAGE_MAX_SPAN_S
    ) {
      phrases[i + 1] = [...p, ...next];
    } else {
      merged.push(p);
    }
  }

  // 3. Split long phrases into pages (greedy <=PAGE_TARGET words and
  //    <=PAGE_MAX_CHARS), then rebalance a too-short trailing page.
  const pages: AlignWord[][] = [];
  for (const p of merged) {
    const rest = [...p];
    while (rest.length > 0) {
      const page: AlignWord[] = [];
      while (
        rest.length > 0 &&
        page.length < PAGE_TARGET &&
        charCount([...page, rest[0]!]) <= PAGE_MAX_CHARS
      ) {
        page.push(rest.shift()!);
      }
      if (page.length === 0) page.push(rest.shift()!); // a single overlong word still shows
      while (rest.length > 0 && rest.length < PAGE_MIN_WORDS && page.length > PAGE_MIN_WORDS) {
        rest.unshift(page.pop()!);
      }
      pages.push(page);
    }
  }

  // 4. Pages spanning > PAGE_MAX_SPAN_S are halved by word count.
  const finalPages: AlignWord[][] = [];
  for (const p of pages) {
    if (span(p) > PAGE_MAX_SPAN_S && p.length > PAGE_MIN_WORDS) {
      const mid = Math.ceil(p.length / 2);
      finalPages.push(p.slice(0, mid), p.slice(mid));
    } else {
      finalPages.push(p);
    }
  }

  // 5. Wrap each page into <=2 lines by width (word indices per line).
  const wrapLines = (ws: AlignWord[]): number[][] => {
    const lines: number[][] = [[]];
    for (let idx = 0; idx < ws.length; idx++) {
      const cur = lines[lines.length - 1]!;
      const cand = [...cur.map((j) => ws[j]!.text.toUpperCase()), ws[idx]!.text.toUpperCase()];
      if (cur.length > 0 && estWidth(cand.join(' '), BODY_SIZE) > LINE_MAX_PX && lines.length < 2) {
        lines.push([idx]);
      } else {
        cur.push(idx);
      }
    }
    return lines;
  };

  // 6. Emit one cue per word; page text stays fixed inside the page, the
  //    spoken word is hot. Cues back-to-back, zero gaps; the last one gets a
  //    0.2s pad. Display-only strip of dangling commas/periods at page and
  //    line ends (v14); "?" stays. T1 has no hook section — all cues 'Body'.
  const flat: Array<{ w: AlignWord; page: AlignWord[]; lines: number[][] }> = [];
  for (const p of finalPages) {
    const lines = wrapLines(p);
    for (const w of p) flat.push({ w, page: p, lines });
  }
  const cues: CaptionCue[] = [];
  for (let i = 0; i < flat.length; i++) {
    const { w, page, lines } = flat[i]!;
    const end = i + 1 < flat.length ? flat[i + 1]!.w.start : w.end + END_PAD_S;
    const cueLines: CaptionSpan[][] = lines.map((idxs) =>
      idxs.map((idx, j) => ({
        t:
          j === idxs.length - 1
            ? page[idx]!.text.toUpperCase().replace(/[,.]+$/, '')
            : page[idx]!.text.toUpperCase(),
        hot: page[idx] === w,
      })),
    );
    cues.push({ start: w.start, end, style: 'Body', lines: cueLines });
  }
  return cues;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test packages/render-spike/src/templates/caption-cues.test.ts`
Expected: PASS. Если тест `pages hold 3-6` в части сравнения lines окажется слишком хрупким — заменить вторую половину на проверку `cues[6]!.lines.flat().length === 4`.

- [ ] **Step 5: Commit**

```bash
git add packages/render-spike/src/templates/caption-cues.ts packages/render-spike/src/templates/caption-cues.test.ts
git commit -m "feat(render-spike): paged karaoke cues from forced alignment (no ASS round-trip)"
```

---

### Task 4: Композиция `TemplateAssemble.tsx` + регистрация в root

**Files:**
- Create: `packages/render-spike/src/templates/TemplateAssemble.tsx`
- Modify: `packages/render-spike/src/root.tsx` (добавить `Composition id="TemplateAssemble"`)

**Interfaces:**
- Consumes: `CaptionBlock`, `DisclosureBar`, `activeCue`, `CaptionCue`, `CaptionStyleConfig` из `../h01/H01Captions.tsx`.
- Produces: `TemplateAssembleProps` (контракт inputProps для раннера Task 6): `gameplaySrc, gameplayStartFrame, genClipSrc, genClipFrames, endcardSrc, endcardFrames, audioSrc, fontUrl, cues, totalFrames, styleConfig?`.

Отличие от `H01Assemble` (`src/h01/H01Assemble.tsx`): вместо hard-cut Series из двух сегментов — один полноэкранный геймплей-андерлей на всю длину + два overlay-`Sequence` (ген-клип с кадра 0, эндкард в хвосте). Segment-обёртка (fit 1080×1840 под disclosure-баром, чёрная подложка), ожидание шрифтов и блок субтитров переносятся как есть. Все видео `muted` (урок 2026-09-03: OffthreadVideo иначе подмешивает свой звук поверх премикса).

- [ ] **Step 1: Write the composition**

`packages/render-spike/src/templates/TemplateAssemble.tsx`:

```tsx
/**
 * T1 template composition (design: docs/superpowers/specs/2026-09-05-template-system-design.md).
 * Variant A (замещение): gameplay OffthreadVideo runs full-length underneath
 * (its sound is in the pre-mixed audio input, NOT here — muted); the gen-clip
 * covers the picture for the first genClipFrames; the endcard covers the last
 * endcardFrames. Captions + permanent 80px disclosure bar identical to H01.
 * All video layers are MUTED (2026-09-03 H01 lesson: OffthreadVideo audio
 * leaks onto the pre-mixed track otherwise).
 */
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';
import { useEffect, useState } from 'react';
import { CaptionBlock, DisclosureBar, activeCue, type CaptionCue, type CaptionStyleConfig } from '../h01/H01Captions.tsx';

export interface TemplateAssembleProps {
  gameplaySrc: string;
  /** Source frame where the gameplay underlay starts (gameplayStartSec * fps). */
  gameplayStartFrame: number;
  genClipSrc: string;
  genClipFrames: number;
  endcardSrc: string;
  endcardFrames: number;
  audioSrc: string;
  fontUrl: string;
  cues: CaptionCue[];
  totalFrames: number;
  /** Caption style preset; omit for the approved v18 default. */
  styleConfig?: CaptionStyleConfig;
}

/** Fit into 1080x1840 under the 80px disclosure bar, black padding. */
const Segment: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AbsoluteFill>
    <div
      style={{
        position: 'absolute',
        top: 80,
        left: 0,
        width: 1080,
        height: 1840,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        backgroundColor: 'black',
      }}
    >
      {children}
    </div>
  </AbsoluteFill>
);

const fitStyle: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'contain' };

export const TemplateAssemble: React.FC<TemplateAssembleProps> = ({
  gameplaySrc,
  gameplayStartFrame,
  genClipSrc,
  genClipFrames,
  endcardSrc,
  endcardFrames,
  audioSrc,
  fontUrl,
  cues,
  totalFrames,
  styleConfig,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const [handle] = useState(() => delayRender('loading fonts'));
  useEffect(() => {
    document.fonts.ready.then(() => continueRender(handle));
  }, [handle]);

  const active = activeCue(cues, t);

  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <style>{`@font-face { font-family: 'Montserrat'; src: url('${fontUrl}'); font-weight: 800; }`}</style>
      <Segment>
        <OffthreadVideo muted src={gameplaySrc} startFrom={gameplayStartFrame} style={fitStyle} />
      </Segment>
      <Sequence from={0} durationInFrames={genClipFrames}>
        <Segment>
          <OffthreadVideo muted src={genClipSrc} style={fitStyle} />
        </Segment>
      </Sequence>
      <Sequence from={totalFrames - endcardFrames} durationInFrames={endcardFrames}>
        <Segment>
          <OffthreadVideo muted src={endcardSrc} style={fitStyle} />
        </Segment>
      </Sequence>
      <Audio src={audioSrc} />
      <DisclosureBar />
      {active ? <CaptionBlock cue={active} styleConfig={styleConfig} /> : null}
    </AbsoluteFill>
  );
};
```

- [ ] **Step 2: Register the composition in root.tsx**

В `packages/render-spike/src/root.tsx` добавить импорт и композицию (паттерн как у `H01Assemble` — cast + `calculateMetadata` из props):

```tsx
import { TemplateAssemble } from './templates/TemplateAssemble.tsx';
```

и внутри `RemotionRoot`, после композиции `H01Assemble`:

```tsx
      {/* T1 ad template (gen-clip overlay + gameplay underlay + endcard);
          props from templates/render-template.ts. Duration = narration length. */}
      <Composition
        id="TemplateAssemble"
        component={TemplateAssemble as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={300}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={
          {
            gameplaySrc: '',
            gameplayStartFrame: 0,
            genClipSrc: '',
            genClipFrames: 0,
            endcardSrc: '',
            endcardFrames: 1,
            audioSrc: '',
            fontUrl: '',
            cues: [],
            totalFrames: 300,
          } as Record<string, unknown>
        }
        calculateMetadata={({ props }) => ({
          durationInFrames: props.totalFrames as number,
        })}
      />
```

- [ ] **Step 3: Typecheck**

Run: `cd packages/render-spike && bun run typecheck`
Expected: PASS (`tsc --noEmit`, 0 errors). Если biome ругается на формат — `bunx biome check --write packages/render-spike/src/templates/`.

- [ ] **Step 4: Commit**

```bash
git add packages/render-spike/src/templates/TemplateAssemble.tsx packages/render-spike/src/root.tsx
git commit -m "feat(render-spike): TemplateAssemble composition (T1 overlay timeline) + root registration"
```

---

### Task 5: Probe-стадия (ffprobe → `probed.json`)

**Files:**
- Create: `apps/api/src/scripts/ad-templates/probe.ts`
- Create: `apps/api/src/scripts/ad-templates/probe.test.ts`
- Create (не в git): `output/templates/T1-FIXTURE-20260905/manifest.json`, `output/templates/fixtures/endcard.mp4` — фикстура для проверок Task 5–9.

**Interfaces:**
- Consumes: `resolveFfprobePath` из `../../providers/ffmpeg-bin.ts`; `ProbedVideo`, `ProbedAssets` из `packages/render-spike/src/templates/timeline.ts`; `loadManifest` из `packages/render-spike/src/templates/types.ts`.
- Produces: `parseFps(rate: string): number`, `parseProbeJson(json: string): ProbedVideo`, `probeVideo(path: string): ProbedVideo`, `probeAudioSeconds(path: string): number`, `resolveSlotPath(manifestPath: string, p: string): string`, `probeStage(manifestPath: string): Promise<ProbedAssets>` (пишет `work/probed.json`). Оркестратор (Task 9) вызывает `probeStage`.

Пути импорта: из `apps/api/src/scripts/ad-templates/` до корня репо — 5 уровней вверх (`ad-templates` → `scripts` → `src` → `api` → `apps` → root). Поэтому import-спецификаторы до `packages/` — пять `../`: `'../../../../../packages/render-spike/src/templates/timeline.ts'`, а repo root из `import.meta.dir` — `resolve(import.meta.dir, '../../../../..')`. Если tsc/bun не находит модуль — пересчитать уровни, не угадывать.

- [ ] **Step 1: Write the failing test**

`apps/api/src/scripts/ad-templates/probe.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { parseFps, parseProbeJson, resolveSlotPath } from './probe.ts';

describe('parseFps', () => {
  test('fractional and integer rates', () => {
    expect(parseFps('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFps('30/1')).toBe(30);
    expect(parseFps('25')).toBe(25);
  });

  test('garbage → 0 (validation catches it downstream)', () => {
    expect(parseFps('0/0')).toBe(0);
    expect(parseFps('')).toBe(0);
  });
});

describe('parseProbeJson', () => {
  test('video stream + format duration → ProbedVideo', () => {
    const json = JSON.stringify({
      streams: [{ width: 1080, height: 1920, r_frame_rate: '30/1' }],
      format: { duration: '30.040000' },
    });
    expect(parseProbeJson(json)).toEqual({ durationSec: 30.04, width: 1080, height: 1920, fps: 30 });
  });

  test('no video stream → zeroed dims (validateProbedAssets rejects)', () => {
    const json = JSON.stringify({ streams: [], format: { duration: '5' } });
    const v = parseProbeJson(json);
    expect(v.width).toBe(0);
    expect(v.durationSec).toBe(5);
  });
});

describe('resolveSlotPath', () => {
  test('relative resolves against the manifest dir; absolute passes through', () => {
    const rel = resolveSlotPath('/repo/out/T1/manifest.json', 'assets/gen.mp4').replace(/\\/g, '/');
    expect(rel).toBe('/repo/out/T1/assets/gen.mp4');
    expect(resolveSlotPath('/repo/out/T1/manifest.json', 'G:/abs/gp.mp4')).toBe('G:/abs/gp.mp4');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/ad-templates/probe.test.ts`
Expected: FAIL — модуль не существует.

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/scripts/ad-templates/probe.ts`:

```ts
/** ffprobe → ProbedAssets artifact (work/probed.json). Probing happens ONCE,
 *  in the orchestrator; the render runner reads the artifact (no ffprobe in
 *  render-spike — its hardcoded compositor ffprobe is Windows-only).
 *  Pure parsing (parseFps/parseProbeJson/resolveSlotPath) is exported for tests. */
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { loadManifest } from '../../../../../packages/render-spike/src/templates/types.ts';
import type { ProbedAssets, ProbedVideo } from '../../../../../packages/render-spike/src/templates/timeline.ts';

export function parseFps(rate: string): number {
  const [num, den] = rate.split('/').map(Number);
  if (!num || !Number.isFinite(num)) return 0;
  return den ? num / den : num;
}

export function parseProbeJson(json: string): ProbedVideo {
  const j = JSON.parse(json) as {
    streams?: Array<{ width?: number; height?: number; r_frame_rate?: string }>;
    format?: { duration?: string };
  };
  const s = j.streams?.[0] ?? {};
  return {
    durationSec: Number(j.format?.duration ?? 0),
    width: s.width ?? 0,
    height: s.height ?? 0,
    fps: parseFps(s.r_frame_rate ?? '0/1'),
  };
}

export function probeVideo(path: string): ProbedVideo {
  const r = spawnSync(
    resolveFfprobePath(),
    [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
      '-of', 'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`ffprobe failed for ${path}: ${(r.stderr ?? '').slice(0, 300)}`);
  return parseProbeJson(r.stdout);
}

/** Duration of an audio file (narration.wav) via format=duration. */
export function probeAudioSeconds(path: string): number {
  const r = spawnSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`ffprobe failed for ${path}: ${(r.stderr ?? '').slice(0, 300)}`);
  const s = Number(r.stdout.trim());
  if (!Number.isFinite(s) || s <= 0) throw new Error(`ffprobe returned invalid duration for ${path}: ${r.stdout}`);
  return s;
}

/** Relative slot paths resolve against the manifest file's directory. */
export function resolveSlotPath(manifestPath: string, p: string): string {
  return isAbsolute(p) ? p : resolve(dirname(manifestPath), p);
}

export async function probeStage(manifestPath: string): Promise<ProbedAssets> {
  const manifest = loadManifest(manifestPath);
  const repo = resolve(import.meta.dir, '../../../../..'); // ad-templates → root = 5 ups
  const workDir = join(repo, 'output', 'templates', manifest.videoId, 'work');
  const narrationPath = join(workDir, 'narration.wav');
  const probed: ProbedAssets = {
    genClip: probeVideo(resolveSlotPath(manifestPath, manifest.slots.genClip)),
    gameplay: probeVideo(resolveSlotPath(manifestPath, manifest.slots.gameplay)),
    endcard: probeVideo(resolveSlotPath(manifestPath, manifest.slots.endcard)),
    voSec: probeAudioSeconds(narrationPath),
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, 'probed.json'), `${JSON.stringify(probed, null, 2)}\n`);
  return probed;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/ad-templates/probe.test.ts`
Expected: PASS.

- [ ] **Step 5: Создать фикстуру T1 и прогнать probe на ней**

Фикстура собирается из существующих артефактов H01 (бесплатно, без API):

```bash
# Эндкард: 3s из хвоста геймплея V01 (источник одобренного эндкарда)
mkdir -p output/templates/fixtures output/templates/T1-FIXTURE-20260905/work
GP="G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals/Freecash_061_Parking_V1_1080x1920_24112025.mp4"
test -f "$GP" || { echo "Drive не смонтирован или путь изменился — подставь актуальный gameplay mp4"; exit 1; }
ffmpeg -y -loglevel error -ss 27 -t 3 -i "$GP" -c:v libx264 -crf 18 -an output/templates/fixtures/endcard.mp4
```

`output/templates/T1-FIXTURE-20260905/manifest.json` (пути относительные — от каталога манифеста; `videoId: null`-voice = бесплатный прогон):

```json
{
  "videoId": "T1-FIXTURE-20260905",
  "template": "t1",
  "slots": {
    "genClip": "../../hooks/h01-series/H01V01/take2/final.mp4",
    "gameplay": "G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals/Freecash_061_Parking_V1_1080x1920_24112025.mp4",
    "gameplayStartSec": 0,
    "endcard": "../fixtures/endcard.mp4",
    "draftVoiceover": "../../h01/finals/h01-series/work/H01V03-VOICETEST-20260903/narration_body.wav",
    "voiceId": null,
    "captionPreset": "S01"
  },
  "transcript": "This is Freecash, a rewards platform with available games, surveys, app tests, and offers.\nRewards vary, so read each task.\nFollow to see what our test finds."
}
```

Проверка probe вживую (narration.wav пока нет — создаём конвертацией draft):

```bash
ffmpeg -y -loglevel error -i output/h01/finals/h01-series/work/H01V03-VOICETEST-20260903/narration_body.wav \
  -ar 48000 -ac 1 -c:a pcm_s16le output/templates/T1-FIXTURE-20260905/work/narration.wav
bun -e "import('./apps/api/src/scripts/ad-templates/probe.ts').then(async (m) => { const p = await m.probeStage('output/templates/T1-FIXTURE-20260905/manifest.json'); console.log(JSON.stringify(p)); })"
```

Expected: `probed.json` записан; `voSec` ≈ 12.16; `genClip.durationSec` ≈ 5.1; `gameplay.durationSec` ≈ 30.04; все width=1080 height=1920 fps≈30.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/scripts/ad-templates/probe.ts apps/api/src/scripts/ad-templates/probe.test.ts
git commit -m "feat(api): ad-templates probe stage (ffprobe → probed.json artifact)"
```

(Фикстуры в `output/` в git не идут — каталог в .gitignore.)

---

### Task 6: Рендер-раннер `render-template.ts` (+ smoke-режим)

**Files:**
- Create: `packages/render-spike/src/templates/render-template.ts`

**Interfaces:**
- Consumes: `loadManifest`, `loadTemplateConfig` (Task 1); `buildTimeline`, `validateProbedAssets`, `ProbedAssets` (Task 2); `buildCaptionCues`, `wordsFromAlignment`, `CharAlignment` (Task 3); `TemplateAssembleProps` (Task 4); `serveFiles` из `../h01/shared.ts`; `presetById` из `../h01/style-presets.ts`.
- Produces: CLI `bun packages/render-spike/src/templates/render-template.ts <manifest.json> [--smoke]` → `output/templates/<videoId>/<videoId>-SMOKE.mp4` или `<videoId>.mp4` + `<videoId>_manifest.json` (только полный прогон).

Юнит-тестов нет (конвенция репо: рендер-раннеры не тестируются, проверка — артефактом; см. `render-h01-series.ts`). Верификация — smoke-рендер на фикстуре.

- [ ] **Step 1: Подготовить stand-in артефакты work dir для smoke**

Для Task 6 премикс/alignment ещё не написаны — используем существующие корректные артефакты VOICETEST как stand-in (они ровно соответствуют fixture draft VO):

```bash
W=output/templates/T1-FIXTURE-20260905/work
cp output/h01/finals/h01-series/work/H01V03-VOICETEST-20260903/narration_body.wav "$W/audio_mixed.wav"
cp output/h01/finals/h01-series/work/H01V03-VOICETEST-20260903/alignment_voicetest.json "$W/alignment.json"
test -f "$W/probed.json" || echo "сначала Task 5 Step 5"
```

- [ ] **Step 2: Write the runner**

`packages/render-spike/src/templates/render-template.ts`:

```ts
/**
 * Template render runner: manifest + work-dir artifacts → mp4.
 *
 * Run:  bun packages/render-spike/src/templates/render-template.ts <manifest.json> [--smoke]
 *
 * Reads probed.json / alignment.json / audio_mixed.wav from
 * output/templates/<videoId>/work/ (produced by assemble-template.ts — run it
 * first). --smoke renders the first 3 seconds to <videoId>-SMOKE.mp4 and
 * skips the manifest write; the full run writes <videoId>.mp4 + a manifest
 * with the frozen params (mirrors render-h01-series.ts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { serveFiles } from '../h01/shared.ts';
import { presetById } from '../h01/style-presets.ts';
import { buildCaptionCues, wordsFromAlignment, type CharAlignment } from './caption-cues.ts';
import { buildTimeline, validateProbedAssets, type ProbedAssets } from './timeline.ts';
import { loadManifest, loadTemplateConfig } from './types.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '..', '..', '..', '..');
const FONT_PATH = join(REPO, 'apps', 'api', 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');

function resolveSlot(manifestPath: string, p: string): string {
  return isAbsolute(p) ? p : resolve(dirname(manifestPath), p);
}

async function main(): Promise<void> {
  const manifestArg = process.argv[2];
  if (!manifestArg) throw new Error('usage: render-template.ts <manifest.json> [--smoke]');
  const manifestPath = resolve(manifestArg);
  const smoke = process.argv.includes('--smoke');

  const manifest = loadManifest(manifestPath);
  const template = loadTemplateConfig(HERE, manifest.template);

  const outDir = join(REPO, 'output', 'templates', manifest.videoId);
  const workDir = join(outDir, 'work');
  for (const f of ['probed.json', 'alignment.json', 'audio_mixed.wav']) {
    if (!existsSync(join(workDir, f))) {
      throw new Error(`${f} missing in ${workDir} — run assemble-template.ts first`);
    }
  }

  const probed = JSON.parse(readFileSync(join(workDir, 'probed.json'), 'utf8')) as ProbedAssets;
  const errors = validateProbedAssets(manifest, probed);
  if (errors.length) throw new Error(`probed asset validation failed:\n- ${errors.join('\n- ')}`);

  const timeline = buildTimeline({
    fps: template.fps,
    voSec: probed.voSec,
    genClipSec: probed.genClip.durationSec,
    endcardSec: probed.endcard.durationSec,
    gameplayStartSec: manifest.slots.gameplayStartSec,
  });

  const alignment = JSON.parse(readFileSync(join(workDir, 'alignment.json'), 'utf8')) as CharAlignment;
  const cues = buildCaptionCues(wordsFromAlignment(alignment));

  const preset = manifest.slots.captionPreset ? presetById(manifest.slots.captionPreset) : undefined;
  if (manifest.slots.captionPreset && !preset) {
    throw new Error(`${manifest.videoId}: unknown caption preset ${manifest.slots.captionPreset}`);
  }

  const genClip = resolveSlot(manifestPath, manifest.slots.genClip);
  const gameplay = resolveSlot(manifestPath, manifest.slots.gameplay);
  const endcard = resolveSlot(manifestPath, manifest.slots.endcard);
  const audio = join(workDir, 'audio_mixed.wav');
  const outPath = join(outDir, smoke ? `${manifest.videoId}-SMOKE.mp4` : `${manifest.videoId}.mp4`);
  await mkdir(outDir, { recursive: true });

  // NOTE: serveFiles keys by basename — slot files must have distinct basenames.
  const server = serveFiles([genClip, gameplay, endcard, audio, FONT_PATH]);
  try {
    const inputProps = {
      gameplaySrc: server.urlFor(gameplay),
      gameplayStartFrame: timeline.gameplayStartFrame,
      genClipSrc: server.urlFor(genClip),
      genClipFrames: timeline.genClipFrames,
      endcardSrc: server.urlFor(endcard),
      endcardFrames: timeline.endcardFrames,
      audioSrc: server.urlFor(audio),
      fontUrl: server.urlFor(FONT_PATH),
      cues,
      totalFrames: timeline.totalFrames,
      ...(preset ? { styleConfig: preset.style } : {}),
    };
    console.log(`[template] bundling… (${manifest.videoId}${smoke ? ', smoke 3s' : ''})`);
    const serveUrl = await bundle({ entryPoint: join(HERE, '..', 'entry.ts') });
    const comp = await selectComposition({ serveUrl, id: 'TemplateAssemble', inputProps });
    const t0 = performance.now();
    await renderMedia({
      serveUrl,
      composition: comp,
      codec: 'h264',
      crf: 18,
      outputLocation: outPath,
      inputProps,
      ...(smoke ? { frameRange: [0, 3 * template.fps - 1] as [number, number] } : {}),
    });
    const renderSeconds = Math.round((performance.now() - t0) / 1000);
    if (!smoke) {
      const renderManifest = {
        videoId: manifest.videoId,
        createdAt: new Date().toISOString(),
        kind: 'internal_test_render_no_publication',
        pipeline: 'template_assembly',
        template: template.id,
        slots: manifest.slots,
        probed,
        timeline: { fps: template.fps, ...timeline },
        captions: {
          cueCount: cues.length,
          style: preset
            ? { presetId: preset.id, seed: preset.seed, ...preset.style, hypothesis: preset.hypothesis, verdict: preset.verdict }
            : 'approved v18 default (Arial Black 100 italic, #FFE400 highlight, bottom 320, blurred shadow)',
        },
        audio: { path: audio, note: 'pre-mixed by ffmpeg pipeline (sidechain); Remotion has no sidechain' },
        renderSeconds,
      };
      await writeFile(
        join(outDir, `${manifest.videoId}_manifest.json`),
        `${JSON.stringify(renderManifest, null, 2)}\n`,
      );
    }
    console.log(`[template] ${manifest.videoId}${smoke ? ' smoke' : ''} done in ${renderSeconds}s (${comp.durationInFrames} frames) → ${outPath}`);
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error('[template] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
```

- [ ] **Step 3: Smoke-рендер на фикстуре**

Run: `bun packages/render-spike/src/templates/render-template.ts output/templates/T1-FIXTURE-20260905/manifest.json --smoke`
Expected: exit 0; `output/templates/T1-FIXTURE-20260905/T1-FIXTURE-20260905-SMOKE.mp4` создан.

Проверка артефакта:

```bash
ffprobe -v error -show_entries format=duration -of csv=p=0 output/templates/T1-FIXTURE-20260905/T1-FIXTURE-20260905-SMOKE.mp4
# Expected: ≈ 3.000000
ffmpeg -y -loglevel error -i output/templates/T1-FIXTURE-20260905/T1-FIXTURE-20260905-SMOKE.mp4 -vf "select=eq(n\,45)" -frames:v 1 output/templates/T1-FIXTURE-20260905/smoke_frame45.jpg
```

Открыть `smoke_frame45.jpg` глазами: картинка ген-клипа (хук), субтитр с караоке-подсветкой, disclosure-бар сверху. (Если ffprobe не на PATH — `FFPROBE_PATH`/`FFMPEG_PATH` env или полный путь к ffmpeg-static.)

- [ ] **Step 4: Commit**

```bash
git add packages/render-spike/src/templates/render-template.ts
git commit -m "feat(render-spike): template render runner with 3s smoke mode"
```

---

### Task 7: Ревойс (STS) + премикс (sidechain-дакинг)

**Files:**
- Create: `apps/api/src/scripts/ad-templates/revoice.ts`
- Create: `apps/api/src/scripts/ad-templates/premix.ts`
- Create: `apps/api/src/scripts/ad-templates/premix.test.ts`

**Interfaces:**
- Consumes: `resolveFfmpegPath` из `../../providers/ffmpeg-bin.ts`; `required` из `../hook-conveyor/util.ts`.
- Produces:
  - `revoice.ts`: `stsRevoiceToNarration(opts: { draftPath: string; voiceId: string; workDir: string }): Promise<string>` → `workDir/narration.wav` (48k mono pcm); `draftToNarration(opts: { draftPath: string; workDir: string }): string` — та же цель без STS (voiceId null).
  - `premix.ts`: `TARGET_MIX_LUFS = -10`, `MIX_TOLERANCE_LU = 1.0`, `BED_BELOW_NARRATION_LU = 9`; `computeBedGainDb(bedLufs, narrationLufs, bedBelowNarrationLu?): number`; `buildPremixFilter(args: { bedStartSec: number; totalSec: number; bedGainDb: number }): string`; `measureLoudness(path, seg?): { i: number; lra: number; truePeakDbfs: number }`; `premix(opts: { narrationPath: string; gameplayPath: string; gameplayStartSec: number; totalSec: number; outPath: string }): { i: number }`.

Источники для портирования (не выдумывать): константы/формы STS — `apps/api/src/scripts/hook-conveyor/stages/revoice.ts`; sidechain-цепочка и `measureLoudness` — `assembleOne` в `apps/api/src/scripts/h01-series/assemble-h01-series.ts:409-425,439-441,567-583`. Отличия T1 от H01: нет hook-секции (нет hookChain/hookDuck), нет locked-вариантов (всегда measured-gain путь), `alimiter=limit=0.95:level=false` всегда.

- [ ] **Step 1: Write the failing test**

`apps/api/src/scripts/ad-templates/premix.test.ts`:

```ts
import { describe, expect, test } from 'bun:test';
import { buildPremixFilter, computeBedGainDb } from './premix.ts';

describe('computeBedGainDb', () => {
  test('bed lands bedBelowNarrationLu under the narration', () => {
    // narration -19 LUFS, bed -12 LUFS, target gap 9 → bed needs -28 → gain -16 dB
    expect(computeBedGainDb(-12, -19, 9)).toBeCloseTo(-16, 6);
  });

  test('default gap is 9 LU (H01 constant)', () => {
    expect(computeBedGainDb(-20, -19)).toBeCloseTo(-8, 6);
  });
});

describe('buildPremixFilter', () => {
  const f = buildPremixFilter({ bedStartSec: 8.348, totalSec: 12.16, bedGainDb: -16 });

  test('bed chain: mono downmix → gain → source trim → pad/cut to total → fade-out', () => {
    expect(f).toContain('[1:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,volume=-16.00dB');
    expect(f).toContain('atrim=start=8.348,asetpts=PTS-STARTPTS,apad,atrim=0:12.160');
    expect(f).toContain('afade=t=out:st=11.760:d=0.4[bed]');
  });

  test('sidechain + mix + limiter (H01 V03+ recipe, level=false)', () => {
    expect(f).toContain('[bed][0:a]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=500:makeup=1[ducked]');
    expect(f).toContain('[0:a][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false[out]');
  });

  test('totalSec < 0.4 clamps the fade start at 0', () => {
    expect(buildPremixFilter({ bedStartSec: 0, totalSec: 0.3, bedGainDb: 0 })).toContain('afade=t=out:st=0.000:d=0.4');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/ad-templates/premix.test.ts`
Expected: FAIL — модуль не существует.

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/scripts/ad-templates/premix.ts`:

```ts
/** Template premix: narration + sidechain-ducked gameplay bed → audio_mixed.wav.
 *  Chain ported from assemble-h01-series.ts (V03 voicetest4 recipe, locked by
 *  Bogdan 2026-09-03): measured bed gain (bed = narration − 9 LU pre-duck),
 *  sidechaincompress, amix, alimiter level=false, then a correction pass toward
 *  −10 LUFS integrated (±1 LU). T1 differences: no hook section (no hookChain /
 *  hook duck), no locked variants — the measured-gain path always runs.
 *  Remotion has no sidechain compressor — this artifact is the composition's
 *  only audio input. */
import { spawnSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { resolveFfmpegPath } from '../../providers/ffmpeg-bin.ts';

export const TARGET_MIX_LUFS = -10;
export const MIX_TOLERANCE_LU = 1.0;
export const BED_BELOW_NARRATION_LU = 9;

function runFfmpeg(args: string[]): void {
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr ?? '').slice(-500)}`);
}

/** Integrated LUFS + LRA + true peak via ebur128=peak=true.
 *  Verbatim copy of measureLoudness() in assemble-h01-series.ts. */
export function measureLoudness(
  path: string,
  seg?: { ss?: number; to?: number },
): { i: number; lra: number; truePeakDbfs: number } {
  const args: string[] = ['-nostats'];
  if (seg?.ss !== undefined) args.push('-ss', seg.ss.toFixed(3));
  if (seg?.to !== undefined) args.push('-to', seg.to.toFixed(3));
  args.push('-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-');
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  const stderr = r.stderr ?? '';
  if (r.status !== 0) throw new Error(`ffmpeg ebur128 failed for ${path}: ${stderr.slice(-300)}`);
  const i = [...stderr.matchAll(/Summary:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].pop()?.[1];
  const lra = [...stderr.matchAll(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/g)].pop()?.[1];
  const tp = [...stderr.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].pop()?.[1];
  if (i === undefined) throw new Error(`ebur128 parse failed for ${path}`);
  return {
    i: Number(i),
    lra: lra !== undefined ? Number(lra) : Number.NaN,
    truePeakDbfs: tp !== undefined ? Number(tp) : Number.NaN,
  };
}

/** Bed gain so the bed sits bedBelowNarrationLu under the narration (pre-duck). */
export function computeBedGainDb(
  bedLufs: number,
  narrationLufs: number,
  bedBelowNarrationLu = BED_BELOW_NARRATION_LU,
): number {
  return narrationLufs - bedBelowNarrationLu - bedLufs;
}

/** filter_complex for: [0]=narration wav, [1]=gameplay mp4 → [out] mixed. */
export function buildPremixFilter(args: { bedStartSec: number; totalSec: number; bedGainDb: number }): string {
  const t = args.totalSec.toFixed(3);
  const fadeStart = Math.max(0, args.totalSec - 0.4).toFixed(3);
  return [
    `[1:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,volume=${args.bedGainDb.toFixed(2)}dB,` +
      `atrim=start=${args.bedStartSec.toFixed(3)},asetpts=PTS-STARTPTS,apad,atrim=0:${t},` +
      `afade=t=out:st=${fadeStart}:d=0.4[bed]`,
    '[bed][0:a]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=500:makeup=1[ducked]',
    '[0:a][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false[out]',
  ].join(';');
}

/** Narration + gameplay bed → outPath (48k mono pcm). Returns the measured
 *  integrated LUFS of the result; a correction pass re-runs when off target. */
export function premix(opts: {
  narrationPath: string;
  gameplayPath: string;
  gameplayStartSec: number;
  totalSec: number;
  outPath: string;
}): { i: number } {
  const narration = measureLoudness(opts.narrationPath).i;
  const bed = measureLoudness(opts.gameplayPath, {
    ss: opts.gameplayStartSec,
    to: opts.gameplayStartSec + opts.totalSec,
  }).i;
  const bedGainDb = computeBedGainDb(bed, narration);
  console.log(
    `[premix] narration ${narration.toFixed(1)} LUFS, bed ${bed.toFixed(1)} LUFS → bed gain ${bedGainDb.toFixed(2)} dB`,
  );

  const filter = buildPremixFilter({
    bedStartSec: opts.gameplayStartSec,
    totalSec: opts.totalSec,
    bedGainDb,
  });
  runFfmpeg([
    '-y', '-loglevel', 'error',
    '-i', opts.narrationPath,
    '-i', opts.gameplayPath,
    '-filter_complex', filter,
    '-map', '[out]',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    opts.outPath,
  ]);

  let mix = measureLoudness(opts.outPath).i;
  const corr = TARGET_MIX_LUFS - mix;
  if (Math.abs(corr) > MIX_TOLERANCE_LU) {
    console.log(`[premix] mix ${mix.toFixed(1)} LUFS off target ${TARGET_MIX_LUFS} — correcting ${corr.toFixed(2)} dB`);
    const tmp = `${opts.outPath}.corr.wav`;
    runFfmpeg([
      '-y', '-loglevel', 'error',
      '-i', opts.outPath,
      '-af', `volume=${corr.toFixed(2)}dB,alimiter=limit=0.95:level=false`,
      '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      tmp,
    ]);
    renameSync(tmp, opts.outPath);
    mix = measureLoudness(opts.outPath).i;
    if (Math.abs(mix - TARGET_MIX_LUFS) > MIX_TOLERANCE_LU) {
      throw new Error(`premix loudness still off target after correction: ${mix.toFixed(1)} LUFS`);
    }
  }
  console.log(`[premix] done: ${mix.toFixed(1)} LUFS → ${opts.outPath}`);
  return { i: mix };
}
```

> **As-built (Task 7, reviewer-adjudicated 2026-09-05):** коррекция громкости в реализации — итеративная (до 3 проходов с перемером), а не однопроходная: alimiter при большом бусте (+5.4 dB на фикстуре) «съедает» ~1.8 LU коррекции, и однопроходный вариант бросал ошибку на реальных данных. Гарантия сохранена: выход в пределах ±1 LU, иначе — throw. Код выше показывает однопроходную форму для читаемости; см. `premix.ts` за актуальной версией.

`apps/api/src/scripts/ad-templates/revoice.ts`:

```ts
/** Draft voiceover → final narration track (work/narration.wav, 48k mono pcm).
 *  With a voiceId: ElevenLabs speech-to-speech converts the timbre while
 *  preserving the draft's timing/prosody. Constants copied from
 *  hook-conveyor/stages/revoice.ts (2026-08-31) — the video-muxing variant
 *  stays there. With voiceId null: plain format conversion (free dry runs). */
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveFfmpegPath } from '../../providers/ffmpeg-bin.ts';
import { required } from '../hook-conveyor/util.ts';

const API_BASE = 'https://api.elevenlabs.io/v1';
const STS_MODEL = 'eleven_multilingual_sts_v2';
const STS_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: true,
} as const;

function toNarrationWav(srcPath: string, workDir: string): string {
  const narrationPath = join(workDir, 'narration.wav');
  const r = spawnSync(
    resolveFfmpegPath(),
    ['-y', '-loglevel', 'error', '-i', srcPath, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', narrationPath],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr ?? '').slice(-500)}`);
  return narrationPath;
}

/** voiceId null path: draft VO → narration.wav, no API call. */
export function draftToNarration(opts: { draftPath: string; workDir: string }): string {
  return toNarrationWav(opts.draftPath, opts.workDir);
}

/** STS path: draft VO → vo_revoiced.mp3 → narration.wav. ~$0.01 per call. */
export async function stsRevoiceToNarration(opts: {
  draftPath: string;
  voiceId: string;
  workDir: string;
}): Promise<string> {
  const apiKey = required('ELEVENLABS_API_KEY');
  const form = new FormData();
  form.append('audio', new Blob([new Uint8Array(await readFile(opts.draftPath))], { type: 'audio/wav' }), 'draft.wav');
  form.append('model_id', STS_MODEL);
  form.append('voice_settings', JSON.stringify(STS_VOICE_SETTINGS));
  const r = await fetch(`${API_BASE}/speech-to-speech/${opts.voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
  });
  if (!r.ok) throw new Error(`STS HTTP ${r.status}: ${(await r.text()).slice(0, 1_000)}`);
  const mp3Path = join(opts.workDir, 'vo_revoiced.mp3');
  await writeFile(mp3Path, new Uint8Array(await r.arrayBuffer()));
  return toNarrationWav(mp3Path, opts.workDir);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/ad-templates/premix.test.ts`
Expected: PASS.

- [ ] **Step 5: Премикс на фикстуре (заменяет stand-in из Task 6 настоящим миксом)**

```bash
bun -e "
import('./apps/api/src/scripts/ad-templates/premix.ts').then((m) => {
  const r = m.premix({
    narrationPath: 'output/templates/T1-FIXTURE-20260905/work/narration.wav',
    gameplayPath: 'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals/Freecash_061_Parking_V1_1080x1920_24112025.mp4',
    gameplayStartSec: 0,
    totalSec: 12.16,
    outPath: 'output/templates/T1-FIXTURE-20260905/work/audio_mixed.wav',
  });
  console.log('mix LUFS:', r.i);
})"
```

Expected: `audio_mixed.wav` перезаписан настоящим миксом; напечатанная громкость в пределах −10 ± 1 LUFS.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/scripts/ad-templates/revoice.ts apps/api/src/scripts/ad-templates/premix.ts apps/api/src/scripts/ad-templates/premix.test.ts
git commit -m "feat(api): ad-templates STS revoice + sidechain premix stages"
```

---

### Task 8: Forced alignment (нормализация ответа + идемпотентный вызов)

**Files:**
- Create: `apps/api/src/scripts/ad-templates/align.ts`
- Create: `apps/api/src/scripts/ad-templates/align.test.ts`

**Interfaces:**
- Consumes: `required` из `../hook-conveyor/util.ts`; тип `CharAlignment` из `packages/render-spike/src/templates/caption-cues.ts` (Task 3).
- Produces: `normalizeAlignmentResponse(j: unknown): CharAlignment`; `forceAlign(opts: { wavPath: string; text: string; outPath: string }): Promise<string>` — идемпотентно (артефакт на диске = reuse, $0). Пишет нормализованный JSON в `outPath` — это `alignment.json`, который читает раннер Task 6.

Порт из `forceAlign()` в `apps/api/src/scripts/h01-series/produce-h01-voicetest.ts:188-218` — POST `https://api.elevenlabs.io/v1/forced-alignment`, multipart `file` (wav) + `text` (транскрипт), ответ нормализуется к parallel-arrays форме.

- [ ] **Step 1: Write the failing test**

`apps/api/src/scripts/ad-templates/align.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/api/src/scripts/ad-templates/align.test.ts`
Expected: FAIL — модуль не существует.

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/scripts/ad-templates/align.ts`:

```ts
/** Forced alignment of the FINAL (revoiced) narration → work/alignment.json.
 *  Ported from forceAlign() in h01-series/produce-h01-voicetest.ts: the response
 *  is normalized to the legacy parallel-arrays shape consumed by
 *  wordsFromAlignment(). Idempotent: an existing artifact is reused ($0). */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { CharAlignment } from '../../../../../packages/render-spike/src/templates/caption-cues.ts';
import { required } from '../hook-conveyor/util.ts';

export function normalizeAlignmentResponse(j: unknown): CharAlignment {
  const obj = j as Record<string, unknown>;
  const src = (obj.alignment ?? obj) as Record<string, unknown>;
  let normalized: CharAlignment;
  if (Array.isArray(src.characters) && (src.characters.length === 0 || typeof src.characters[0] === 'string')) {
    normalized = src as unknown as CharAlignment;
  } else if (Array.isArray(src.characters)) {
    const chars = src.characters as Array<{ text: string; start: number; end: number }>;
    normalized = {
      characters: chars.map((c) => c.text),
      character_start_times_seconds: chars.map((c) => c.start),
      character_end_times_seconds: chars.map((c) => c.end),
    };
  } else {
    throw new Error(`forced-alignment: unexpected response shape (keys: ${Object.keys(obj).join(', ')})`);
  }
  if (
    normalized.characters.length !== normalized.character_start_times_seconds.length ||
    normalized.characters.length !== normalized.character_end_times_seconds.length
  ) {
    throw new Error(
      `forced-alignment: array length mismatch (${normalized.characters.length}/${normalized.character_start_times_seconds.length}/${normalized.character_end_times_seconds.length})`,
    );
  }
  return normalized;
}

export async function forceAlign(opts: { wavPath: string; text: string; outPath: string }): Promise<string> {
  if (existsSync(opts.outPath)) {
    console.log('[align] forced alignment reused');
    return opts.outPath;
  }
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(await readFile(opts.wavPath))], { type: 'audio/wav' }), 'narration.wav');
  form.append('text', opts.text);
  const r = await fetch('https://api.elevenlabs.io/v1/forced-alignment', {
    method: 'POST',
    headers: { 'xi-api-key': required('ELEVENLABS_API_KEY') },
    body: form,
  });
  if (!r.ok) throw new Error(`forced-alignment HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  const normalized = normalizeAlignmentResponse(await r.json());
  await writeFile(opts.outPath, `${JSON.stringify(normalized)}\n`);
  console.log(`[align] forced alignment saved (${normalized.characters.length} chars)`);
  return opts.outPath;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/api/src/scripts/ad-templates/align.test.ts`
Expected: PASS (5 тестов).

- [ ] **Step 5: Прогнать на фикстуре (реальный вызов, ~$0.001)**

Stand-in из Task 6 — это настоящий alignment ровно этого VO; удаляем его, чтобы упражнять вызов:

```bash
rm output/templates/T1-FIXTURE-20260905/work/alignment.json
bun -e "
const u = await import('./apps/api/src/scripts/hook-conveyor/util.ts');
await u.loadEnvChain(process.cwd());
const m = await import('./apps/api/src/scripts/ad-templates/align.ts');
const fs = await import('node:fs');
const manifest = JSON.parse(fs.readFileSync('output/templates/T1-FIXTURE-20260905/manifest.json', 'utf8'));
await m.forceAlign({
  wavPath: 'output/templates/T1-FIXTURE-20260905/work/narration.wav',
  text: manifest.transcript,
  outPath: 'output/templates/T1-FIXTURE-20260905/work/alignment.json',
});
"
```

Expected: `alignment.json` создан; повторный запуск печатает `forced alignment reused`.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/scripts/ad-templates/align.ts apps/api/src/scripts/ad-templates/align.test.ts
git commit -m "feat(api): ad-templates forced alignment stage (idempotent)"
```

---

### Task 9: Оркестратор `assemble-template.ts`

**Files:**
- Create: `apps/api/src/scripts/ad-templates/assemble-template.ts`

**Interfaces:**
- Consumes: `loadManifest` (Task 1), `validateProbedAssets`/`ProbedAssets` (Task 2), `probeStage`/`probeVideo`/`probeAudioSeconds`/`resolveSlotPath` (Task 5), `premix` (Task 7), `draftToNarration`/`stsRevoiceToNarration` (Task 7), `forceAlign` (Task 8), `loadEnvChain` из `../hook-conveyor/util.ts`.
- Produces: CLI `bun apps/api/src/scripts/ad-templates/assemble-template.ts <manifest.json> [--full]`. Без `--full`: все стадии + smoke-рендер, затем инструкция. С `--full`: дополнительно полный рендер.

Юнит-тестов нет (тонкий оркестратор, конвенция produce-h01.ts); верификация — e2e на фикстуре (Step 2–3).

- [ ] **Step 1: Write the orchestrator**

`apps/api/src/scripts/ad-templates/assemble-template.ts`:

```ts
/**
 * Template pipeline orchestrator: manifest → narration (STS или draft) → probe
 * → premix → forced alignment → smoke render → (with --full) full render.
 *
 * Run:  bun apps/api/src/scripts/ad-templates/assemble-template.ts <manifest.json> [--full]
 *
 * Each stage leaves an artifact in output/templates/<videoId>/work/;
 * paid stages (STS, forced alignment) are idempotent — an existing artifact is
 * reused, so a rerun after a failed stage costs $0. Delete the work dir to redo.
 * The render itself is spawned as a child process (produce-h01.ts pattern).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadManifest } from '../../../../../packages/render-spike/src/templates/types.ts';
import { validateProbedAssets } from '../../../../../packages/render-spike/src/templates/timeline.ts';
import { loadEnvChain } from '../hook-conveyor/util.ts';
import { forceAlign } from './align.ts';
import { premix } from './premix.ts';
import { probeStage, resolveSlotPath } from './probe.ts';
import { draftToNarration, stsRevoiceToNarration } from './revoice.ts';

const REPO = resolve(import.meta.dir, '../../../../..');
const RENDER_TEMPLATE = join(REPO, 'packages', 'render-spike', 'src', 'templates', 'render-template.ts');

async function main(): Promise<void> {
  const manifestArg = process.argv[2];
  if (!manifestArg) throw new Error('usage: assemble-template.ts <manifest.json> [--full]');
  const manifestPath = resolve(manifestArg);
  const full = process.argv.includes('--full');

  await loadEnvChain(REPO);
  const manifest = loadManifest(manifestPath);

  // 0. All slot files must exist BEFORE any paid stage.
  const slotPaths = {
    genClip: resolveSlotPath(manifestPath, manifest.slots.genClip),
    gameplay: resolveSlotPath(manifestPath, manifest.slots.gameplay),
    endcard: resolveSlotPath(manifestPath, manifest.slots.endcard),
    draftVoiceover: resolveSlotPath(manifestPath, manifest.slots.draftVoiceover),
  };
  const missing = Object.entries(slotPaths).filter(([, p]) => !existsSync(p));
  if (missing.length) {
    throw new Error(`missing slot files:\n- ${missing.map(([k, p]) => `${k}: ${p}`).join('\n- ')}`);
  }

  const outDir = join(REPO, 'output', 'templates', manifest.videoId);
  const workDir = join(outDir, 'work');
  await mkdir(workDir, { recursive: true });

  // 1. Narration (STS revoice, or draft passthrough when voiceId is null).
  const narrationPath = join(workDir, 'narration.wav');
  if (existsSync(narrationPath)) {
    console.log('[template] narration reused');
  } else if (manifest.slots.voiceId === null) {
    console.log('[template] voiceId null — draft voice kept (dry run)');
    draftToNarration({ draftPath: slotPaths.draftVoiceover, workDir });
  } else {
    await stsRevoiceToNarration({ draftPath: slotPaths.draftVoiceover, voiceId: manifest.slots.voiceId, workDir });
  }

  // 2. Probe + validate (spec: files exist, gen-clip ≤ gameplay, fps/resolution).
  const probed = await probeStage(manifestPath);
  const errors = validateProbedAssets(manifest, probed);
  if (errors.length) throw new Error(`asset validation failed:\n- ${errors.join('\n- ')}`);

  // 3. Premix (sidechain duck; Remotion has no compressor).
  const mixPath = join(workDir, 'audio_mixed.wav');
  if (existsSync(mixPath)) {
    console.log('[template] premix reused');
  } else {
    premix({
      narrationPath,
      gameplayPath: slotPaths.gameplay,
      gameplayStartSec: manifest.slots.gameplayStartSec,
      totalSec: probed.voSec,
      outPath: mixPath,
    });
  }

  // 4. Forced alignment of the final narration (idempotent inside forceAlign).
  await forceAlign({ wavPath: narrationPath, text: manifest.transcript, outPath: join(workDir, 'alignment.json') });

  // 5. Smoke render (3s) before the full one (spec: "smoke-рендер 3 сек перед полным").
  execFileSync('bun', [RENDER_TEMPLATE, manifestPath, '--smoke'], { stdio: 'inherit' });
  if (!full) {
    console.log(
      `[template] smoke done — review ${join(outDir, `${manifest.videoId}-SMOKE.mp4`)}, then rerun with --full`,
    );
    return;
  }

  // 6. Full render (+ render manifest written by the runner).
  execFileSync('bun', [RENDER_TEMPLATE, manifestPath], { stdio: 'inherit' });
  console.log(`[template] FULL done → ${join(outDir, `${manifest.videoId}.mp4`)}`);
}

main().catch((err) => {
  console.error('[template] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
```

- [ ] **Step 2: e2e на чистой фикстуре — все стадии с нуля**

```bash
rm -rf output/templates/T1-FIXTURE-20260905/work
bun apps/api/src/scripts/ad-templates/assemble-template.ts output/templates/T1-FIXTURE-20260905/manifest.json
```

Expected: стадии проходят по порядку (draft→narration, probe, premix с LUFS-логом, forced alignment — реальный вызов, smoke-рендер), exit 0, в конце инструкция про `--full`. Существуют: `work/narration.wav`, `work/probed.json`, `work/audio_mixed.wav`, `work/alignment.json`, `T1-FIXTURE-20260905-SMOKE.mp4`.

- [ ] **Step 3: Полный рендер + проверка артефактов**

```bash
bun apps/api/src/scripts/ad-templates/assemble-template.ts output/templates/T1-FIXTURE-20260905/manifest.json --full
ffprobe -v error -show_entries format=duration -of csv=p=0 output/templates/T1-FIXTURE-20260905/T1-FIXTURE-20260905.mp4
```

Expected: повторные стадии напечатали `reused` (перезапуск стоил $0); финальный mp4 ≈ 12.16–12.4s; `T1-FIXTURE-20260905_manifest.json` содержит template `t1`, timeline, cueCount > 0, style preset S01. Глазами: 3 кадра (середина ген-клипа / середина тела / последний кадр — эндкард):

```bash
V=output/templates/T1-FIXTURE-20260905/T1-FIXTURE-20260905.mp4
ffmpeg -y -loglevel error -ss 2.5 -i "$V" -frames:v 1 output/templates/T1-FIXTURE-20260905/qc_genclip.jpg
ffmpeg -y -loglevel error -ss 8 -i "$V" -frames:v 1 output/templates/T1-FIXTURE-20260905/qc_body.jpg
ffmpeg -y -loglevel error -sseof -0.1 -i "$V" -frames:v 1 output/templates/T1-FIXTURE-20260905/qc_endcard.jpg
```

Ожидание: qc_genclip — картинка хука + субтитр; qc_body — геймплей + субтитр; qc_endcard — эндкард; disclosure-бар на всех; слышимость голоса над фоном — на слух по mp4.

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/scripts/ad-templates/assemble-template.ts
git commit -m "feat(api): ad-templates pipeline orchestrator (manifest → mp4, idempotent stages)"
```

---

### Task 10: Финальная верификация

**Files:** — (только прогоны; правки — если прогон что-то найдёт)

- [ ] **Step 1: Все тесты**

Run: `bun test apps packages`
Expected: PASS, включая 4 новых файла тестов (types, timeline, caption-cues, probe, premix, align). Существующие gated DB-сьюты без локального Postgres пропускаются (конвенция репо) — это не фейл.

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: PASS по всем workspace-пакетам (в т.ч. `@coji/render-spike` с новым `src/templates/`).

- [ ] **Step 3: Lint**

Run: `bunx biome check packages/render-spike/src/templates apps/api/src/scripts/ad-templates`
Expected: 0 errors (warnings по стилю — поправить `bunx biome check --write`).

- [ ] **Step 4: Чек-лист первого реального манифеста (для пользователя, не выполнять)**

Зафиксировать в конце сессии как памятку:
1. Скопировать `manifest.example.json`, заполнить слоты реальными путями, `voiceId` из `apps/api/src/scripts/h01-series/voice-pool.json` (community-голос должен быть добавлен в My Voices — см. `ensureVoiceInAccount()` в produce-h01-voicetest.ts).
2. Basename всех файлов-слотов — разные (ограничение `serveFiles`).
3. Транскрипт — verbatim текст черновой озвучки, иначе forced alignment разъедется.
4. Прогон: `bun apps/api/src/scripts/ad-templates/assemble-template.ts path/to/manifest.json` → смотрим smoke → `--full`.

---

## Self-Review (пройдено при написании)

**Spec coverage:**
- Шаблон = структура таймлайна, слоты переменные → `t1.json` + `VideoManifest` (Task 1) ✅
- Таймлайн T1 variant A (геймплей с 0-й сек непрерывно, ген-клип muted поверх первые N сек, эндкард в конце) → `TemplateAssemble.tsx` (Task 4) ✅
- Аудио: STS в voice_id из манифеста, дакинг sidechain-премиксом → Tasks 7 ✅
- Субтитры: forced alignment → караоке-подсветка, пресеты из style-presets.ts → Tasks 3, 8, пресет в раннере (Task 6) ✅
- Пайплайн по стадиям с артефактами на диске → оркестратор (Task 9) ✅
- Валидация манифеста до рендера (файлы есть, ген-клип ≤ геймплея, fps/разрешение) → Tasks 1, 2, 5 ✅
- Smoke-рендер 3 сек перед полным → Task 6 (`--smoke`, frameRange), вызывается оркестратором ✅

**Известные отклонения/ограничения (зафиксировать в сессии):**
- `CaptionStyleConfig` не имеет scale-эффекта на подсветке (только цвет) — спека просит «цвет/скейл»; скейл подсветки — отдельное изменение `CaptionBlock`, в этот план не входит (пометить Богдану как открытый вопрос, если нужен).
- Cue-генерация строит `CaptionCue[]` напрямую из alignment, минуя ASS-раундтрип (в H01: `buildAss`→`burn.ass`→`parseCues`). Правила пейджинга идентичны, код — порт.
- Кросс-пакетные import'ы `apps/api → packages/render-spike/src/templates/*` идут по относительным путям (bun резолвит TS); если проект перейдёт на workspace-зависимость `@coji/render-spike` — заменить на пакетный импорт.
