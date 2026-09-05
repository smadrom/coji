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
