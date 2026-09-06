# T1 template system — реализация завершена (2026-09-05)

Статус: ✅ реализовано и проверено e2e. Спека: `docs/superpowers/specs/2026-09-05-template-system-design.md`, план: `docs/superpowers/plans/2026-09-05-template-system.md`.

## Что построено

Слой шаблонов поверх H01 (subagent-driven development, 9 задач, ревью каждой задачи + финальный whole-branch review — «Ready to merge: Yes»):

- `packages/render-spike/src/templates/` — `types.ts` (TemplateConfig/VideoManifest + валидация), `timeline.ts` (кадровая математика + probe-валидация), `caption-cues.ts` (караоке из forced alignment без ASS-раундтрипа, порт buildAss), `TemplateAssemble.tsx` (геймплей-андерлей + ген-клип/эндкард overlay, всё muted), `render-template.ts` (раннер с `--smoke` 3 сек), `t1.json`, `manifest.example.json`.
- `apps/api/src/scripts/ad-templates/` — `probe.ts` (ffprobe → probed.json), `revoice.ts` (STS → narration.wav; `voiceId: null` = бесплатный драфт-прогон), `premix.ts` (sidechain-дакинг, −10 LUFS, итеративная коррекция ≤3 проходов, клампы гейна из залоченного H01-рецепта), `align.ts` (forced alignment, идемпотентно), `assemble-template.ts` (оркестратор).
- Композиция `TemplateAssemble` зарегистрирована в `packages/render-spike/src/root.tsx`.

## Проверки

- Тесты: 1046 total, 0 fail (38 в новых модулях); typecheck чист (8 известных пре-существующих ошибок в нетронутых файлах); biome чист.
- e2e на фикстуре T1-FIXTURE-20260905 (ассеты H01, voiceId null — бесплатно, единственный платный вызов forced alignment ~$0.001): полный пайплайн зелёный, повторный прогон $0 (все стадии reused), финал 12.224s, манифест t1/S01/27 cues, QC-кадры: ген-клип+субтитр, геймплей+субтитр, эндкард, disclosure-бар везде.

## Как сделать реальный ролик

1. Скопировать `packages/render-spike/src/templates/manifest.example.json`, заполнить слоты; `voiceId` из `apps/api/src/scripts/h01-series/voice-pool.json` (community-голос сначала добавить в My Voices).
2. Basename всех файлов-слотов — разные (ограничение serveFiles).
3. Транскрипт — verbatim текст черновой озвучки.
4. `bun apps/api/src/scripts/ad-templates/assemble-template.ts path/to/manifest.json` → смотрим `<videoId>-SMOKE.mp4` → перезапуск с `--full`.

## Открытые вопросы / follow-ups (не блокеры)

- Спека просит караоке-подсветку «цвет/скейл» — `CaptionBlock` умеет только цвет; скейл = отдельное изменение (спросить Богдана, нужен ли).
- `t1.json`: живут только `id` и `fps` (есть guard против чужой геометрии); `width/height/disclosureBarPx/audio` — описательные, пока не wired.
- Мелочи из ревью (ledger `.superpowers/sdd/progress.md`): charset-guard для template-поля, fps≤0 валидация, r.error в spawn-ошибках, хеш-инвалидация артефактов, typed inputProps.
- Пре-существующее: `apps/api/assets/fonts/` не в git — пайплайн ломается на чистом клоне.
- Первая реальная проверка STS-пути (voiceId != null) ещё не делалась — fixture гонялась с voiceId null.

## Живой прогон T1-TEST-20260905 (вечер 2026-09-05)

Полный pipeline с настоящим STS (voiceId = Course Creator 4v4Aiul4nRXeh3c3syXm из voice-pool; Matilda по пулу — fallback, помечена «too robotic»). Затраты ~$0.011. Результат: `output/templates/T1-TEST-20260905/T1-TEST-20260905.mp4` (12.224s, 365 кадров, микс −11.0 LUFS).

Три дефекта вскрылись только живым прогоном и пофикшены:

1. **Мастеринг громкости — три ловушки (главный урок дня).** (a) STS-дорожка может прийти тихой (−22.8 LUFS) → narration нормализуется перед миксом; (b) НЕ статическим volume — буст +5.3 dB загнал true peak в −0.4 dBFS, и никакая последующая коррекция уже не могла поднять интеграл (всё резал лимитер) — нормализация через loudnorm с потолком TP −3 dBFS; (c) мастер-коррекция обязана быть H01-строкой 596 verbatim: volume + alimiter с ДЕФОЛТНЫМ level=true — make-up gain лимитера работает как комп-лимитер и закрывает +9 LU за несколько проходов. level=false из позднего voicetest-рецепта годится только на ±1–2 LU; loudnorm single-pass тоже недобирает. Ground truth: одобренный V01 = −7.2 LUFS / TP +0.7 dBFS (горячо, лёгкий клип — норма рецепта). Финальный микс T1-TEST2: −10.7 LUFS за 4 прохода.
2. **Partial-артефакт упавшей стадии переиспользовался**: audio_mixed.wav от брошенного прогона жил в work dir и rerun брал его как готовый. Фикс `16109c9`: premix публикует артефакт атомарно (staging + rename после громкостного гейта). Правило на будущее: любая стадия пишет артефакт только по успеху.
3. **Склеенные слова субтитров** («AREWARDS PLATFORM»): CaptionBlock конкатенирует span.t без сепараторов — в H01-ASS-пути пробелы жили внутри текста спанов, в buildCaptionCues потерялись. Фикс `b1a938a`+`47ddc2c`: не-первые спаны строки несут ведущий пробел; контракт запинен тестами.

QC-кадры после фиксов: ген-клип + «A REWARDS PLATFORM» (hot PLATFORM), геймплей + «SO READ EACH TASK», эндкард + «OUR TEST FINDS», disclosure-бар на всех.

## T1-TEST2-20260906 (хук + боди VO, вечер 2026-09-05)

Первый прогон использовал body-only VO поверх ГОВОРЯЩЕГО хук-тейка — женщина беззвучно открывала рот, хук-строки не было (маятниковый вывод: ген-клип со речью требует VO, покрывающей и хук-часть; либо ген-клип должен быть немым вижуалом). Перегенерация: draft VO = одобренный мастер V01 (narration_full.wav 17.9с, хук+боди), геймплей с 12.0с, транскрипт с хук-строкой. Результат: output/templates/T1-TEST2-20260906/T1-TEST2-20260906.mp4 — 18.03с, мастер −10.7 LUFS, хук «AH GIRL WHAT IS THAT?» на месте с караоке, QC-кадры чистые. Затраты сессии ~$0.023 (2 STS + 2 alignment).
