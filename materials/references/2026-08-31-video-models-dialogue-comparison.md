# Видеомодели с нативным аудио для хук-конвейера (2026-08-31)

Статус: актуально на 31.08.2026. Источник — официальные страницы fal.ai
(схемы API и цены), проверено прямыми запросами в тот же день.
Вопрос: какая модель лучше следует промпту и реплике, чтобы заменить или
подменить Kling v3 Standard ($0.63/5с) в hook-conveyor.

Критерии под наш кейс: i2v, 9:16 720p, нативная речь (диалог по строке из
промпта), поддержка END-кадра (start+end anchor), цена за 5с с аудио.

## Сравнение

| Модель | fal endpoint | Аудио/речь | END-кадр | 720p 5с | Примечание |
|---|---|---|---|---|---|
| **Seedance 1.5 Pro** (ByteDance) | `fal-ai/bytedance/seedance/v1.5/pro/image-to-video` | да, generate_audio; в примере доки диалог ("he says ...") | **да, end_image_url** | **~$0.26** | дешевле Kling в 2.4 раза при той же схеме START+END; 480p/720p/1080p, 4–12с |
| **Veo 3.1 Fast** (Google) | `fal-ai/veo3.1/fast/image-to-video` (+ `/first-last-frame-to-video`) | да, generate_audio | **да** (отдельный endpoint first-last-frame) | **$0.75** ($0.15/с) | Veo 3.x — эталон по диалогам/липсинку; seed-параметр есть |
| Veo 3.1 (полная) | `fal-ai/veo3.1/image-to-video` | да | да | $2.00 ($0.40/с) | дорого для конвейера |
| **Grok Imagine** (xAI) | `xai/grok-imagine-video/image-to-video` | да, нативное аудио | **нет** | **$0.35** ($0.07/с 720p) | на fal с 29.01.2026; 480p/720p, 1–15с, 9:16 есть; следование реплике не проверено |
| Sora 2 (OpenAI) | `fal-ai/sora-2/image-to-video` | да | **нет** | $0.50 ($0.10/с) | на fal предупреждение о таймаутах апстрима; 4–20с, только 720p |
| Hailuo 2.3 (MiniMax) | `fal-ai/minimax/hailuo-2.3/standard/image-to-video` | нет нативной речи (audio-поля в доке относятся к MiniMax TTS API, не к видео) | — | $0.28/6с | для говорящих хуков не подходит |
| Wan 2.5 preview (Alibaba) | `fal-ai/wan-25-preview/image-to-video` | нет нативной речи: audio_url = фоновая музыка | — | $0.50 | не подходит |
| **MiniMax H3 Max** | `minimax/h3-max/image-to-video` | **да, диалог + липсинк; промпт поддерживает таймкоды и soundscape-поля** | **да, end_image_url** | **$0.20/5с 768p (промо до 01.09; потом $0.40)** | новый лонч (конец августа 2026); 480P/768P, seed есть |
| Kling v3 Standard (текущая) | `fal-ai/kling-video/v3/standard/image-to-video` | да | да | $0.63 ($0.126/с) | эталон сравнения |

## Выводы

0. **MiniMax H3 Max — новый фаворит на пробу.** Свежее (конец 08.2026).
   В примере их доки промпт содержит ТАЙМКОДЫ ("By 00:05.000, ...") и
   структурированные звуковые поля (overall_soundscape, dialogue с липсинком)
   — то есть тайминг речи можно задать В ПРОМПТЕ, а не ловить лотерею.
   Плюс end_image_url (наш якорь), плюс дешевле всех: $0.20/5с по промо
   (до 01.09.2026, дальше $0.40 — всё равно дешевле Kling). Разрешение 768P
   (не ровно 720×1280 — проверить кроп/скейл в пайплайне).
1. **Seedance 1.5 Pro — первый кандидат на пробу.** Единственная модель,
   которая дешевле Kling ($0.26 против $0.63) и при этом держит всю нашу
   схему: start+end anchor, нативная речь, 720p. Если следование реплике
   хотя бы не хуже Kling — это чистая экономия и, возможно, меньше брака.
2. **Veo 3.1 Fast — кандидат на качество.** Диалоги — сильнейшая сторона
   Veo 3.x (по репутации лучше Kling по липсинку и дикции), есть
   first-last-frame endpoint. Дороже Kling на 19% — оправдано, если доля
   брака по тексту/таймингу заметно ниже.
3. **Grok Imagine — дешёвый тёмный конь** ($0.35), но без END-кадра: наша
   дисциплина движения (якорь траектории) потеряется. Пробовать только
   любопытства ради.
4. Sora 2, Hailuo, Wan — мимо: нет END-кадра или нет нативной речи.

## План проверки (когда будет бюджет, ~$1.4)

Один дубль на кандидате с теми же START/END кадрами H02V02 и тем же
откаченным промптом (fcfd632): H3 Max $0.20 (промо до 01.09!) +
Seedance $0.26 + Veo 3.1 Fast $0.75 (+ Grok $0.35 опционально). Оценка по тем же QC-критериям, что уже встроены
в конвейер: тайминг речи (silencedetect ≥1.7с) + транскрипт vs строка.
QC-гейт модель-агностичен — переключение видео-стадии = константа MODEL +
маппинг полей (image_url/end_image_url, resolution вместо нативного 720p).

## Допущения и ограничения

- Цены — из лендингов fal на 31.08.2026; «Pricing is subject to change».
- Качество следования реплике — репутационная оценка, НЕ проверено
  прогонами; без тестов это гипотеза, не факт.
- У Seedance токен-тарификация ($2.4/1M токенов с аудио): $0.26 — оценка
  для 720p 5с из их же доки; другие длительности считать по формуле.
- Sora 2 на fal имел предупреждение о нестабильности апстрима — учитывать
  при выборе.

## Источники

- https://fal.ai/models/fal-ai/bytedance/seedance/v1.5/pro/image-to-video
- https://fal.ai/models/fal-ai/veo3.1/fast/image-to-video (+ /api)
- https://fal.ai/models/fal-ai/veo3.1/image-to-video
- https://fal.ai/models/xai/grok-imagine-video/image-to-video
- https://fal.ai/docs/model-api-reference/video-generation-api/xai-grok-imagine-video
- https://blog.fal.ai/grok-imagine-is-now-available-on-fal/ (29.01.2026)
- https://fal.ai/models/fal-ai/sora-2/image-to-video
- https://fal.ai/models/fal-ai/minimax/hailuo-2.3/standard/image-to-video
- https://fal.ai/models/fal-ai/wan-25-preview/image-to-video
- https://fal.ai/models/minimax/h3-max/image-to-video (+ /api)
