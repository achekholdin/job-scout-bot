# Changelog

## 3.0.33–3.0.44

- Preserve salary bounds, surface remote restrictions and use a consistent offer format.
- Put the title first, group secondary actions, and preserve the current position when editing a browse message.
- Add numbered lists, quick review with undo, dashboard sections, filters and display preferences.
- Link alerts and digest items to cards. Add folder management, criterion-based comparison and company details.
- Schedule interviews in local time with confirmation. Group labelled sections of the original job description.
- Add coverage for English, Russian and Bulgarian navigation, long text and incomplete listings.

## 3.0.21–3.0.32

- Added per-field missing data rules, unread navigation, listing freshness and availability checks.
- Added career profiles, explainable ranking, grouped search terms, synonyms and diagnostics.
- Expanded digests and job actions with folders, comparisons, reminders, company follows and change alerts.
- Added application stages, interview calendars, ICS export, activity tracking and CSV/JSON reports.
- Added interview preparation, optional local AI drafts, CV version management and PDF/DOCX text import.
- Added per-user English, Russian and Bulgarian navigation. See docs/TELEGRAM_UI.md for commands and limits.

## 3.0.20

- Added disabled search copies and per-user company exclusions for search, initial matches and delivery.
- Added an application tracker with status history, private notes, recruiter contacts, optional reminders and an archive.
- Added weekly personal stats with opt-in suggestions based on repeated feedback about roles.

## 3.0.19

- Added guided setup with profession templates, preferred skills, automatic naming and a final review. The quick /add workflow remains available.
- Grouped search settings and separated administration from the personal menu. Added salary, digest time, weekday, time zone and quiet hour controls.
- Added job cards with company labels, navigation, explicit application marks and per-user history. /new lists unopened matches. /day and /week filter by first discovery.

## 3.0.18

- Switched the bot interface, alerts, AI instructions and diagnostics to English.
- Added confirmation for deleting searches and sources, undo for saved jobs and application marks, and a warning before saving a search without keywords or a profession.
- Made regions and work setups editable as multiple choices. Preview requests now run only on demand. Changing alert frequency preserves a pause.

## 2.1.0

- Поиск, сохранённые вакансии и отклики открываются из главного меню. Мастер показывает примеры из каталога перед сохранением.
- Профиль QA ищет профессию в названии. Желательные навыки влияют на порядок выдачи. Карточка показывает причину совпадения.
- Для объявлений с неизвестным форматом или регионом есть отдельная выдача. Сохранение и отметка об отклике действуют независимо.
- Добавлены подключение карьерных досок по ссылке, SmartRecruiters, настройка глубины поиска Adzuna и статистика обходов за неделю.
- DEV.BG извлекает формат из меток и уточняет данные подходящих объявлений с ограничением запросов и кэшем.

## 2.0.0

- Добавлены Ashby и опциональный поиск Adzuna по стране и ключевой фразе.
- Команда `/find` ищет по всему каталогу с пагинацией и полнотекстовым ранжированием по запросу. Существующая база индексируется при первом запуске.
- Добавлены фильтры для ЕС/ЕЭЗ, страны удалённой работы, визовой поддержки и релокации. Для зарплаты можно включить сопоставление годового и месячного периода в одной валюте.
- Публикации учитываются по источникам. Точные ссылки на вакансию или отклик помогают объединить дубликаты. Полный успешный обход Ashby, Greenhouse и Lever обновляет актуальность их публикаций.
- В Telegram появились ежедневная подборка, сохранённые вакансии и отметки об откликах. Команды `/version` и `/status` показывают версию бота.
- Сбор и доставка выполняются независимо. Сбор проверяет до трёх групп источников параллельно, сохраняя последовательность внутри каждой группы.

## 1.0.0

- Персональный монитор вакансий с Telegram, SQLite, Greenhouse, Lever, IMAP, HTML-источниками и опциональной оценкой через Ollama.
