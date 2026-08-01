# Дизайн: KlingAnimationProvider (fal.ai) — замена HeyGen как дефолтного провайдера анимации

Дата: 2026-08-01. Статус: утверждён пользователем (brainstorming-сессия).
Контекст: `docs/superpowers/specs/2026-07-24-generation-pipeline-findings.md` (baseline пайплайна).

## Решения, принятые в brainstorming

| Вопрос | Решение |
|---|---|
| Доступ к Kling | **fal.ai** (один ключ, queue API + все Kling-модели) |
| Схема генерации | **Kling Avatar v2 + Kling TTS** (точный аналог HeyGen avatar_iv) |
| Карта голосов | **Curated en-список** в `@coji/shared` (конвенция STATIC_VOICES) |
| HeyGen | **Не трогаем** — остаётся за `ANIMATION_PROVIDER=heygen` (откат, единственный путь для ru-RU) |
| Доставка результата | **Polling-only** через существующий reconciler (webhook — возможное след-up) |
| Язык озвучки | Только **en** (Kling TTS: `voice_language` = zh/en; ru-RU — через HeyGen) |

## Архитектура

Новый провайдер `apps/api/src/providers/kling.ts`, реализующий существующий seam
`AnimationProvider` (`packages/shared/src/providers/types.ts`): `submit(input)` →
`{ externalId }`, `fetchResult(externalId)` → `AnimationResult`.

Выбирается фабрикой `resolveAnimation()` (`apps/api/src/config/providers.ts`) при
`ANIMATION_PROVIDER=kling`. FSM, `applyJobResult`, холды/рефанды кредитов,
ре-хостинг клипов в storage — **без изменений**: для раннера это один job на клип,
как у HeyGen.

Одна точечная правка runner'а всё же нужна: дискриминация retryable сейчас
`err instanceof HeyGenRetryableError` (runner.ts) — Kling-ошибки под неё не
попадут и 429 ушёл бы в terminal с рефандом. Заменяем на структурную проверку
`err.kind === 'retryable'` (поле `kind` уже есть у HeyGen-классов — оно для этого
и задумано); поведение HeyGen-пути не меняется.

### Данные по fal (проверено 2026-08-01)

- Аутентификация: заголовок `Authorization: Key $FAL_KEY`.
- Queue API (plain HTTP, SDK не нужен — конвенция plain fetch как в heygen.ts):
  - Submit: `POST https://queue.fal.run/{model_id}` → `{ request_id, … }`
  - Status: `GET https://queue.fal.run/{model_id}/requests/{request_id}/status` → `{ status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" }`
  - Result: `GET https://queue.fal.run/{model_id}/requests/{request_id}` → output payload
- TTS: модель `fal-ai/kling-video/v1/tts`, вход `{ text, voice_id, voice_speed }`,
  выход `{ audio: { url } }` (mp3 на fal.media).
- Avatar: модель `fal-ai/kling-video/ai-avatar/v2/standard` ($0.0562/сек) и
  `fal-ai/kling-video/ai-avatar/v2/pro` ($0.115/сек), вход
  `{ image_url, audio_url, prompt }`, выход `{ video: { url }, duration }`.
- Голоса TTS — фиксированный enum (~47 id), `voice_language` только zh/en
  (источник: fal.ai schema страницы `kling-video/v1/tts`).

## Компоненты

### 1. `KlingAnimationProvider` (apps/api/src/providers/kling.ts)

`submit(input: AnimationSubmitInput)` — композиция двух fal-вызовов:

1. **TTS.** Поддерживается только `input.audio.mode === 'tts'` (voiceId + script);
   `mode === 'audio_url'` — тоже допустим (пропускаем шаг TTS, используем URL как есть).
   - Ключ кэша: `tts/<sha256(voiceId + "\n" + script + "\n" + speed)>.mp3` в нашем
     `StorageProvider`. `exists()` → hit: берём signed URL; miss: submit TTS-задачи
     в fal + внутренний poll до готовности (секунды; таймаут и retry ниже), скачиваем
     mp3, `put()` в storage.
   - Кэш гарантирует: retry submit того же клипа не платит за TTS дважды; нет
     зависимости от времени жизни fal.media-URL.
2. **Avatar.** `POST queue.fal.run/{KLING_AVATAR_MODEL}` с
   `{ image_url: storage.getSignedUrl(input.frameRef, TTL), audio_url: signed URL
   закэшированного mp3, prompt: input.prompt ?? default }`.
   - TTL signed URL — `storageSignedUrlTtlSeconds` (1800с, покрывает fetch-window fal, M2).
   - Возвращаем `{ externalId: request_id }` avatar-задачи.

`fetchResult(externalId)` — poll status + result avatar-модели:

- `IN_QUEUE` → `pending`, `IN_PROGRESS` → `processing`, `COMPLETED` → `completed`
  (`videoUrl` из `video.url`, **`durationSeconds` из `duration`** — заодно закрывает
  известный gap с незаполненной длительностью).
- HTTP 404/422 на status (неизвестный request_id) → `failed` (terminal).
- Ошибка в payload результата → `failed` + `failureMessage`.

Промпт аватара (эмоция/тон) задаётся опцией провайдера `avatarPrompt` с дефолтом —
seam `AnimationSubmitInput` **не расширяем** (YAGNI: сквозного промпта от клипа
пока нет, добавим когда появится потребность).

### 2. Ошибки (зеркало heygen.ts)

- `KlingRetryableError` (`kind: 'retryable'`): HTTP 429/5xx на любом fal-вызове,
  сетевые сбои, таймаут внутреннего TTS-poll → раннер ретраит с backoff, без рефанда.
- `KlingTerminalError` (`kind: 'terminal'`, `failureCode?`): прочие 4xx →
  раннер завершает job с рефандом холда.
- TTS-шаг: те же правила. TTS успешен + avatar submit терминально упал → retry
  переиспользует закэшированный mp3 (платим только за avatar).

### 3. Карта голосов (packages/shared/src/style/kling-voices.ts)

- `KLING_VOICES: Voice[]` — curated en-подмножество Kling-enum (~6 id):
  `commercial_lady_en_f-v1` (f), `reader_en_m-v1` (m), `oversea_male1` (m),
  `uk_boy1` (m), `uk_man2` (m), `uk_oldman3` (m).
  Тип `Voice` — существующий из `providers/voices.ts` (id/name/locale/gender/previewUrl).
- `KLING_VOICE_DEFAULTS: Record<Gender, string>` (female → `commercial_lady_en_f-v1`,
  male → `reader_en_m-v1`).
- ⚠️ Верификационный шаг перед фиксацией списка: прогнать каждый id живым TTS-вызовом
  (1 платный вызов на голос, ~копейки), подтвердить язык=en и пол; список
  скорректировать по факту. Результат — в `docs/api-verification.md`.
- Предпрослушка (previewUrl): генерация mp3 требует живого FAL_KEY (в репо его
  нет). Поставляем ручной скрипт `apps/api/scripts/verify-kling-voices.ts`,
  который за один прогон верифицирует голоса и складывает mp3 в
  `apps/web/public/voices/kling/`; сам прогон + подключение previewUrl —
  follow-up после появления ключа.

### 4. Выбор списка голосов (apps/api/src/modules/voices)

`VoicesProvider` seam уже существует; сервис кэширует `list()` с TTL.
Добавляем `KlingStaticVoicesProvider` (детерминированный, без API-вызовов — как
`StaticVoicesProvider`) и выбор провайдера в точке сборки voices-сервиса:
`ANIMATION_PROVIDER=kling` → kling-список, иначе текущий. Пикер на `/new` и
`GET /voices` не меняются.

### 5. Дефолтный голос проекта

`defaultVoiceId(locale, gender)` сегодня отдаёт HeyGen-id. Делаем provider-aware:
при `ANIMATION_PROVIDER=kling` дефолт — из `KLING_VOICE_DEFAULTS` (en). Реализация —
в точке create project (там известен env), сигнатуру shared-функции не ломаем.
ru-RU + kling: curated-список en-only; документируем, что ru-RU требует
`ANIMATION_PROVIDER=heygen`. Без кодовых костылей.

### 6. Конфигурация

- `env.ts`: `falApiKey: str('FAL_KEY', '')`,
  `klingAvatarModel: str('KLING_AVATAR_MODEL', 'fal-ai/kling-video/ai-avatar/v2/standard')`
  (pro — рычаг качества, зеркало HEYGEN_RESOLUTION).
- `resolveAnimation()`: case `'kling'` → `new KlingAnimationProvider(env.falApiKey,
  resolveStorage(), { avatarModel: env.klingAvatarModel })`; unknown-value error
  дополнить `'kling'`.
- `.env.example`: `FAL_KEY`, `KLING_AVATAR_MODEL`, `ANIMATION_PROVIDER=kling` в
  комментарии-примере.

## Поток данных (на клип — без изменений с точки зрения раннера)

```
runner claims animation job
  → enqueueAnimation: AnimationSubmitInput{ frameRef, audio:{mode:'tts', script, voiceId}, callbackId }
  → KlingAnimationProvider.submit()
      ├─ storage.exists(tts/<hash>.mp3)? ─hit→ signed URL
      └─ miss → fal TTS (submit+poll) → mp3 → storage.put → signed URL
      → fal Avatar submit (image signed URL + audio signed URL) → request_id
  → provider_jobs.external_id = request_id; status processing
  → reconciler poll → fetchResult(request_id)
  → completed → applyJobResult (re-host video в storage, durationSeconds из fal)
```

Стоимость: TTS — суб-цент за клип; avatar — per-second ($0.0562 standard /
$0.115 pro), длительность = длине аудио. Per-clip холд в кредитах не меняется
(покрывает worst case, как у HeyGen); при необходимости пересмотра цен — отдельная
задача биллинга, вне скоупа.

## Тестирование

- `apps/api/src/providers/kling.test.ts` — паттерн `heygen.test.ts` (мок
  `globalThis.fetch`, ноль сети):
  - happy path submit: TTS miss → 2 fal submit-вызова + storage.put; TTS hit →
    только avatar submit;
  - `audio_url` mode: TTS-шаг пропущен;
  - маппинг ошибок: 429/5xx → retryable (оба шага), 4xx → terminal;
  - fetchResult: IN_QUEUE/IN_PROGRESS/COMPLETED/ошибки, извлечение videoUrl +
    durationSeconds;
  - валидация voiceId: submit терминально падает на voiceId вне curated-списка
    (fail-fast до платного вызова, а не 422 от fal после него).
- Voices: kling-список отдаётся при `ANIMATION_PROVIDER=kling` (юнит на выбор
  провайдера).
- Существующие тесты (runner, transition-policy, webhook, heygen) не трогаем;
  CI — Noop, платных вызовов нет.
- Гейты перед мерджем: `bun run typecheck`, `bun run lint`, `bun run test`.

## Документация

- `docs/wiki/Providers.md` — секция Kling/fal (модели, цены, env, ограничения:
  en/zh только, ru-RU через HeyGen).
- `docs/api-verification.md` — результат верификации голосов и живых контрактов fal.
- `docs/wiki/Follow-ups.md` — отметить: voice picker теперь kling-backed;
  добавить follow-ups: fal webhook (fast path), voice previews для kling (если не
  вошло), pro/standard как quality-флаг проекта.

## Вне скоупа (явно)

- Webhook от fal (polling-only MVP; reconciler уже покрывает).
- Удаление/изменение HeyGen-провайдера, webhook-routes, HEYGEN_* env.
- i2v + Lip Sync и v3 native audio схемы (альтернативы, не выбраны).
- Изменение цен в `stage_prices` / биллинга.
- ru-RU озвучка через Kling (невозможна — нет языка).
