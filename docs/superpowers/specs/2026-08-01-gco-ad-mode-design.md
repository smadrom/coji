# Дизайн: GCO ad-режим — полный цикл производства видео-рекламы Game Cashouts в coji

Дата: 2026-08-01. Статус: утверждён пользователем (brainstorming-сессия).
Источник требований: фактбаза `nassir_factbase.md` + 7 эталонных задач (GCO_test, вне репо).
Контекст кодбазы: `docs/superpowers/specs/2026-07-24-generation-pipeline-findings.md` (baseline пайплайна).

**Продукт:** Game Cashouts (GCO) — мобильное приложение «играй → реальные деньги на PayPal».
Производим: AI UGC talking-head рекламу для Applovin и Google UAC.
**Формат выхода:** 59s, 1080×1920, 9 клипов (~6–7s), один аватар/сеттинг на весь ролик,
VO с lip-sync + фоновая музыка, субтитры (Roboto), бегущая строка-дисклеймер,
end card (иконка + слоган, без кнопки Play), 2 версии (V1/V2 — разные аватары, один VO).

## Решения, принятые в brainstorming

| Вопрос | Решение |
|---|---|
| Охват системы | **Полный цикл**: от брифа (VO-таблица) до готового mp4 со всеми элементами + автопроверки |
| Источник VO-скрипта | **Только готовый скрипт** — пользователь вставляет VO-таблицу дословно; система не сочиняет текст |
| Управление аватарами | **Библиотека аватаров**: одобренный персонаж = фото + voiceId, переиспользуется между задачами |
| Автопроверки | **Текст (до генерации) + технический QC (после сборки)**, оба детерминированные; AI-визуал QC — вне скоупа |
| UI-вставки (баланс, PayPal) | **Шаблоны с автоподстановкой суммы** из брифа — UI совпадает с VO по построению |
| Подход | **Ad-режим поверх существующего Project** (не отдельный модуль, не внешние скрипты) |

## Архитектура

Ad-задача = строка `adBriefs` + два обычных проекта (`projects`), по одному на версию (V1/V2).
Переиспользуются без изменений: FSM, job runner, `applyJobResult`, кредиты (hold→debit→refund),
animation-stage (одна джоба на клип), редактор (trim/reorder/reanimate), storage.

### Модель данных (Drizzle, `apps/api/src/db/tables.ts`)

Новые таблицы:

- **`avatars`** — библиотека персонажей: `id`, `name`, `imageRef` (storage key референс-фото),
  `voiceId` (фиксированный голос — закрывает класс ошибок «акцент переключается между клипами»),
  `locale`, `gender`, `status` (`pending | approved | rejected`), `createdAt`.
  Создание: загрузка фото **или** генерация через существующий `ImageProvider`
  (4 варианта → выбор 1), выбор голоса из каталога `VoicesProvider`.
  Approve/reject — ручной шаг человека (здесь отлавливается «похож на знаменитость»);
  `rejected` нельзя выбрать в новом брифе.
  Approve/reject — self-service владельца: допущение single-operator (инструмент
  оператора GCO), подтверждено пользователем.
- **`adBriefs`** — GCO-задача: `id`, `title`, `platform` (`applovin | google`),
  `balanceCents` (int), `lengthSeconds` (дефолт 59), `endCardSlogan`, `endCardIconRef`,
  `musicRef` (storage key трека; nullable — без него рендер без музыки, warning в UI),
  `disclaimerText` (дефолт: «Earnings are not guaranteed. Results may vary.»),
  `beats` (jsonb, VO-таблица, N строк — по фактбазе 9; верхний cap — существующий
  `MAX_CLIPS_PER_PROJECT = 20`: `{idx, timeFrom, timeTo, voLine, avatarAction,
  uiTemplate: 'none' | 'balance' | 'paypal'}`), `avatarV1Id`, `avatarV2Id` (nullable до старта),
  `status` (`draft | lint_failed | ready | in_production | done`), `createdAt`.
- **`uiTemplates`** — шаблоны экранов: `id`, `kind` (`balance | paypal`), `imageRef`
  (PNG-подложка), `textRegion` (jsonb: `{x, y, fontSize}`). Сумма подставляется из
  `adBriefs.balanceCents` на этапе рендера.

Изменения существующего:

- **`projects`** += `adBriefId` (nullable FK), `versionLabel` (`V1 | V2`, nullable),
  `avatarId` (nullable FK). UGC-проекты: все три поля NULL — поведение не меняется.
- **`frames`** — у ad-проекта ровно один кадр (`idx = 0`): фото аватара. Все 9 клипов
  анимируют его (поле `clips.frameId` уже поддерживает переиспользование) — согласованность
  лица, глаз и фона между клипами по построению.
- **`renders`** — не трогаем: V1/V2 живут в разных проектах, мультиверсионность не нужна.

Тайминги в `beats` (`timeFrom`/`timeTo`) — **целевые ориентиры**: используются линтом
(правило первых 3 секунд) и отображаются в UI. Фактический таймлайн строится по реальным
`clips.durationSeconds` от провайдера (word-level таймингов у HeyGen/Kling нет).

## Пайплайн (ad-режим)

1. **Бриф.** Форма в вебе: название, платформа, баланс, VO-таблица (N строк,
   по фактбазе 9: время, точный текст, действие аватара, UI-вставка),
   слоган + иконка end card, музыкальный трек, два аватара из библиотеки (V1, V2).
2. **Compliance-линт** — на сохранении брифа, до любых платных вызовов.
   Нарушения → `status = lint_failed` со списком; создание проектов заблокировано,
   пока бриф не станет `ready`.
3. **Старт V1/V2.** Одна кнопка: в одной транзакции на версию создаются
   `projects` (сразу в статусе `composing` — image-стадия и preview gate не нужны,
   FSM не меняется), `frames` (фото аватара), N `clips` по числу битов
   (`script = beat.voLine`, `orderIdx = beat.idx`, `frameId` = кадр аватара),
   `projects.voiceId = avatar.voiceId`.
4. **Анимация** — существующий animation-stage: одна джоба на клип, TTS с голосом аватара.
   Точечная правка runner'а: в submit передаются `resolution` (из `projects.quality`)
   и `aspectRatio: '9:16'` (seam это поддерживает; extras применяются ТОЛЬКО к
   ad-проектам — UGC остаётся на env-левере HEYGEN_RESOLUTION; решение пользователя
   после whole-branch review плана 1).
5. **Редактор** — существующий (trim/reorder/reanimate). В превью (Remotion Player,
   `editor-composition.tsx`) добавляются субтитры, тикер-дисклеймер и end card —
   результат виден до экспорта.
6. **Экспорт** — расширенный `FfmpegRenderProvider` (см. ниже) → mp4 1080×1920@30.
7. **Тех. QC** готового файла (см. ниже) → `rendered` или `failed_qc` + отчёт.

## Compliance-линт (`packages/shared/src/compliance/`)

Чистая детерминированная функция (не provider seam — внешних вызовов нет):
`lintAdBrief(brief) → LintViolation[]` (`{rule, beatIdx?, message}`). Правила из фактбазы:

| Правило | Детали |
|---|---|
| Запрещённые фразы | Конфиг-список: `easy money`, `get rich`, `real cash`, `I'm broke`, `addict*`-корень (gambling context), shaming-паттерны (`need extra cash?`, `can't afford`), обещания «$X за N минут», сравнения сумм («$24 yesterday, $18…») — regex на «сумма + время» |
| Лимит баланса | Applovin: `balanceCents ≤ 5000`; Google: `300 ≤ balanceCents ≤ 1000` |
| Первые 3 секунды | У битов с `timeFrom < 3` в `voLine` нет `$`-сумм, `cash`, `money`, `balance`, `paid`, `PayPal` |
| UI-шаблоны платформы | Google: только whitelisted `uiTemplate` (`balance`, `paypal` — других пока нет, правило на будущее) |
| Длина VO | Оценка: слова ÷ ~2.5 wps против `lengthSeconds` минус end card (~4s); выход за пределы — violation |
| Музыка | `musicRef` пуст → **warning** (не блокирует) |

Список фраз — редактируемый конфиг (`rules.ts`), не зашит в код проверок.

## Рендер: оверлеи (`FfmpegRenderProvider`)

`RenderComposition` += опциональное поле `adOverlay` (NULL у UGC-рендеров — старый путь
фильтрграфа без изменений):

```ts
adOverlay?: {
  subtitles: { from: number; to: number; text: string }[];   // секунды
  disclaimerText: string;                                     // бегущая строка
  musicUrl?: string;                                          // фоновая музыка
  endCard: { iconUrl: string; slogan: string; durationS: number };
  uiOverlays: { from: number; to: number; templateUrl: string;
                amountText: string; region: { x: number; y: number; fontSize: number } }[];
}
```

- **Субтитры.** Генерируется ASS-файл (Roboto): фраза клипа = `clips.script`; внутри клипа
  режется на чанки по 3–4 слова, тайминг чанка пропорционален числу слов
  (допущение: равномерная речь — word-level таймингов нет). Жжётся через subtitles filter.
- **Дисклеймер.** drawtext со скроллом (`x = w - t*speed`), внизу, на всей длительности.
- **Музыка.** Второй аудиовход: `volume=0.15` + `amix` с VO, fade-out в конце
  (реализуем `composition.audioUrl` — сейчас ffmpeg-провайдер его игнорирует).
- **End card.** Финальный сегмент (~4s): фон + иконка + слоган (drawtext Roboto),
  конкатенируется после клипа 9. Кнопки Play нет по построению.
- **UI-вставки.** Для битов с `uiTemplate`: overlay PNG-шаблона + drawtext суммы
  (`amountText` из `balanceCents`) в заданном `region`, во временном окне клипа.
- **Remotion-render** (альтернативный провайдер) — parity по оверлеям откладывается
  follow-up'ом; ad-экспорт идёт через ffmpeg. Превью в редакторе (Remotion Player)
  оверлеи показывает — лёгкий рассинхрон превью/финала допустим и документирован.

## Тех. QC (после рендера, детерминированный)

Новый шаг в render-stage после успешного провайдера (для ad-проектов; UGC — без изменений):

- ffprobe: длительность = `lengthSeconds` ±1s; 1080×1920; 30 fps.
- Аудиодорожка присутствует, RMS > 0; нет клипов короче 2s (обрыв).
- Σ`clips.durationSeconds` (с учётом trims) + end card ≈ длительность выхода
  (страховка от багов монтажа; overlap при concat невозможен по построению).
- Провал → render `failed_qc` с отчётом (правило + фактические значения), hold рефандится
  как при обычном `failed`; re-export доступен после правок.

## Обработка ошибок

- Линт блокирует старт — деньги не тратятся на заведомо непройдущий скрипт.
- Упавшие клипы — существующие retry/reanimate.
- `rejected`-аватар недоступен для новых брифов; уже идущие проекты не отменяются.
- Новых внешних интеграций нет → новых provider seams не требуется.

## Тестирование (bun:test, CI без платных вызовов)

- **Unit:** compliance-линт (каждое правило + граничные случаи), разбивка субтитров
  (чанкинг + тайминги), генератор ASS, построитель end card, маппинг beats → clips,
  filtergraph-builder ffmpeg (чистая функция строки фильтра).
- **DB (`*.db.test.ts`, гейт `TEST_DATABASE_URL`):** миграции новых таблиц, создание
  V1/V2 из брифа, старт в `composing`.
- **HTTP acceptance:** бриф → линт (блокировка при нарушении) → проекты → export payload
  — через существующие in-memory port-фейки.
- **Регрессия:** существующие тесты (`fsm`, `composer-stage`, `apply-decision` и др.)
  остаются зелёными — UGC-флоу не затрагивается.

## Вне скоупа (follow-ups)

- AI-визуал QC (морфинг фона, цвет глаз, похожесть на знаменитостей) — нужен платный
  AI-анализ кадров, отдельный seam, отдельный цикл.
- Генерация VO-скрипта по концепции (сейчас — только готовый скрипт).
- Parity оверлеев в Remotion-render; webhook для Kling (см. kling-спеку).
- Интеграция с Monday (импорт брифов) — ручной ввод пока достаточен.
