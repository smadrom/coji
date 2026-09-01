# TikTok: правила размещения AI-UGC рекламы Freecash

- **Дата:** 2026-09-01
- **Статус актуальности:** проверено на 2026-09-01; политики TikTok меняются, перепроверять перед публикацией.
- **Исходный вопрос:** какие правила TikTok регулируют размещение наших роликов (AI-аватар + геймплей Freecash + реферальная механика).
- **Контекст:** internal test renders `H01V01–V05-FINAL-20260901` (см. REQ-20260831-001 в UGC_Tiktok). Публикация задачей не разрешена; этот файл — справка для будущего publication gate.

## Краткий вывод

Размещать можно, но три независимых обязательства: (1) метка AI-контента, (2) метка коммерческого/брендированного контента через штатный toggle (вшитого текста недостаточно), (3) никаких вводящих в заблуждение обещаний заработка — TikTok уже удалял Freecash-рекламу аффилиатов именно по этой статье.

## Проверенные факты с источниками

### 1. AI-generated content — обязательная метка

- TikTok требует маркировать контент, полностью сгенерированный или существенно изменённый ИИ, если он изображает реалистичных людей, сцены, звук. Есть ручной toggle при постинге и автоматическая маркировка (AI-эффекты TikTok, C2PA Content Credentials — TikTok первым из видеоплатформ внедрил C2PA в мае 2024). Источники: [AI Generated TikTok Videos Label Policy (2026)](https://aiimagetovideo.pro/blog/ai-generated-tiktok-videos/), [Moras — AI Content on TikTok Shop](https://moras.ai/blog/tiktok-ai-content-rules), [Mega Digital — TikTok Ads Not Approved](https://megadigital.ai/en/blog/tiktok-ads-not-approved/).
- Наша вшитая строка «AI-GENERATED HOST» — хорошая практика, но НЕ заменяет платформенный toggle «AI-generated content» при постинге.

### 2. Коммерческий контент — обязательный toggle

- Любой пост за оплату/подарки/партнёрское вознаграждение/реферальную комиссию обязан включать «Disclose commercial content» toggle (Branded content / Your brand) — он добавляет метку «Paid partnership»/«Ad». Текста в caption или вшитого в видео disclosure недостаточно, если toggle выключен. Источники: [Polici — TikTok Shop Disclosure Guide](https://polici.net/guides/tiktok-shop-disclosure-guide), [Mega Digital — TikTok Branded Content Policy 2026](https://megadigital.ai/en/blog/tiktok-branded-content-policy/), [Influencer Marketing Hub — Commercial Content Library](https://influencermarketinghub.com/tiktok-commercial-content-library/).
- Наша вшитая строка «AD • WE MAY RECEIVE A REFERRAL REWARD» закрывает FTC-сторону (материальная связь раскрыта в самом креативе), но платформенный toggle всё равно обязателен.

### 3. Финансовые claim'ы — зона реального риска

- WIRED (2026-01-23): TikTok удалил волну Freecash-рекламы аффилиатов («платят $35/час за скролл TikTok») как нарушение правил о финансовой дезинформации; представитель TikTok Ben Rathe подтвердил. Freecash/Almedia ответили, что рекламу делали сторонние affiliate-партнёры, и пообещали «tightening monitoring». Источник: [WIRED — No, the Freecash App Won't Pay You to Scroll TikTok](https://www.wired.com/story/no-the-freecash-app-wont-pay-you-to-scroll-tiktok/).
- Практический вывод: обещания вида «заработай $X» / «платят за скролл» = удаление и риск для аккаунта. Наша наррация это учитывает: «Rewards vary, so read each task» + «Ad: we may receive a referral reward».
- ⚠️ Геймплей-футажи GPREF-001 содержат вшитые reward-механики (WINNER-экраны, cash meter, «Unlock Cash»). Это исторические финалы клиента, но для TikTok модерации они выглядят как обещание выигрыша. Риск снятия выше у вариантов с явными денежными счётчиками (GP-FC-002 PingPong: $0.00→$88.00).

### 4. Реклама через Ads Manager vs органика

- Для paid ads действуют те же AIGC-метки + рекламные политики по финансовым продуктам; немаркированный AIGC = отклонение объявления. Источник: [Mega Digital](https://megadigital.ai/en/blog/tiktok-ads-not-approved/).

## Допущения и оценки

- Правила выше описаны по вторичным источникам (агентства/гайды 2025–2026), не по первоисточнику tiktok.com — перед реальной публикацией сверить с актуальными Community Guidelines и Branded Content Policy.
- «Virtual Creator»/персонаж-блог (PERSONA-001) подпадает под те же AI-метки.

## Практические выводы для пайплайна

1. Вшитые disclosure-строки (сделаны в h01-series: верхняя полоса «AD • WE MAY RECEIVE A REFERRAL REWARD / AI-GENERATED HOST») — оставить, но при публикации оператор ОБЯЗАН дополнительно включить оба toggle: AI-generated + Branded content.
2. Не использовать в caption/озвучке обещаний конкретного заработка; текущая наррация compliant.
3. Publication gate остаётся: Q-010 clean-room + live policy/offer clearance по Freecash (см. CURRENT.md UGC_Tiktok) — этот файл их не отменяет.

## Открытые вопросы

- Как TikTok трактует вшитые в футаж денежные счётчики (cash meter) — проверяется только живым тестом или у оператора с опытом.
- Нужна ли пометка «Virtual Creator» в bio аккаунта персонажа (PERSONA-001) — решать при character lock.

---

## Прогрев аккаунта (добавлено 2026-09-01, практика сообщества — TikTok официально не документирует)

Статус: community-практика, не подтверждена платформой. Под US-аудиторию.

**Подготовка:** телефон в заводские, регион/язык/часовой пояс US; US prepaid
eSIM с номером (Mint, T-Mobile) — VoIP-номера TikTok часто отклоняет;
регистрация на этот номер; один стабильный сетевой выход, без VPN-скачков.

**Дни 1–7 (только потребление):** 2 сессии/день по 20–30 мин по US-времени;
скролл For You, досмотры нишевого (игры, reward apps, side hustle), лайки не
подряд, 5–10 подписок на нишевых креаторов, 1–2 комментария/день, поиск по
ключевикам ниши. День 2–3: профиль (аватар/ник/био), нейтрально, без ссылок.
Цель: тематическая лента For You.

**Дни 7–14 (первые посты, нейтральные):** 1 пост/день без ссылки и жёсткого
CTA. Критерий прогрева: стабильные 200–500 просмотров (базовый пул). <100 —
греть ещё неделю.

**День 14+ (рабочий режим):** 1–3 поста/день, рекламный контент; ссылка в био;
на ИИ-аватаре включать платформенную метку AI-generated (вшитый в видео
disclosure её НЕ заменяет); отвечать на комменты.

**Ломают прогрев:** смена IP/страны или устройства, пачки однотипных действий,
реклама в первую неделю, массовые удаления/перезаливы.

**Критерий готовности:** неделя без «0 views», 5+ роликов с охватом >300.

**Про инфраструктуру:** эмулятор Android + eSIM — не существует (eSIM = чип в
железе) и эмуляторы детектятся (Play Integrity, сенсоры) → нулевые пулы/баны.
Варианты: реальный Android с eSIM (б/у Pixel), облачные телефоны (GeeLark,
DuoPlus — реальное железо в облаке), или Spark Ads через креаторов без своих
аккаунтов.
