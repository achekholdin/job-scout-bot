# Telegram Job Scout — JavaScript

Персональный бот поиска вакансий с настройкой через Telegram, SQLite, email alerts, Greenhouse/Lever, HTML-адаптерами и опциональной локальной ИИ-оценкой Ollama.

**Начни с [подробной инструкции на русском](docs/SETUP_RU.md).**

```bash
npm ci
npm test
npm run demo
npm run setup
npm start
```

Нужен Node.js 24.x. `setup` попросит токен BotFather локально и привяжет владельца по одноразовой команде в Telegram. В архиве нет токенов или личной базы.

В Telegram: `/menu`, `/help`, `/sources`, `/status`. Для первой проверки DEV.BG: `/source enable 1`, затем `/scan`. Доступность сайта зависит от сети и ограничений сайта. По умолчанию источник выключен, чтобы сначала настроить фильтры.

LinkedIn и Jobs.bg подключаются через email-уведомления и IMAP. Это мониторинг полученных уведомлений, не полный скрейпинг этих сайтов. Произвольные Workday/SAP/JS-страницы не поддерживаются универсально. Подробная таблица возможностей и ограничений — в инструкции.

Проверенные локальные сценарии и ограничения end-to-end проверки: [VALIDATION.md](docs/VALIDATION.md).

Docker после создания `.env`:

```bash
docker compose up -d --build
```

Перед переходом на Docker останови Node-копию. Docker использует отдельную базу в volume; перенос истории описан в инструкции.

## Project Goals

Изменения по версиям описаны в [CHANGELOG.md](CHANGELOG.md). Версия запущенного бота доступна через `/version`.

- Automate job searching.
- Reduce time spent monitoring job vacancies.
- Improve job matching using AI.

## Tech Stack

- JavaScript
- Node.js
- SQLite
- Telegram Bot API
- Docker
- Ollama (optional AI integration)
