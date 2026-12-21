import {
  mkdirSync,
  existsSync,
  openSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  closeSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { hostname } from "node:os";
import { Store } from "./db.js";
import { OwnershipError } from "./storage.js";
import { LimitError } from "./repositories/sqlite/usage.js";
import companies from "./idagent-companies.json" with { type: "json" };
import { Telegram } from "./telegram.js";
import { Engine } from "./engine.js";
import { Commands } from "./commands.js";
import { UpdateProcessor } from "./services/updates.js";
import { sleep } from "./core.js";
import build from "../package.json" with { type: "json" };
const token = process.env.TELEGRAM_BOT_TOKEN,
  owner = process.env.TELEGRAM_OWNER_ID;
if (!/^\d+:[\w-]+$/.test(token || "") || !/^\d+$/.test(owner || "")) {
  console.error(
    "Заполните TELEGRAM_BOT_TOKEN и TELEGRAM_OWNER_ID в .env. Выполните npm run setup.",
  );
  process.exit(1);
}
const dir = resolve(process.env.DATA_DIR || "./data");
const database = join(dir, "jobs.sqlite");
const [action, confirmOwner] = process.argv.slice(2);
if (action !== undefined && (action !== "--bind-owner" || process.argv.length !== 4 || confirmOwner !== owner)) {
  console.error("Для привязки укажите --bind-owner ID прежнего владельца. ID должен совпадать с TELEGRAM_OWNER_ID.");
  process.exit(1);
}
if (action && !existsSync(database)) {
  console.error("Нет jobs.sqlite для привязки. Проверьте DATA_DIR.");
  process.exit(1);
}
mkdirSync(dir, { recursive: true, mode: 0o700 });
const lock = join(dir, "bot.lock");
try {
  if (
    (() => {
      try {
        return !!readFileSync(lock);
      } catch {
        return false;
      }
    })()
  ) {
    const old = JSON.parse(readFileSync(lock, "utf8"));
    if (old.host !== hostname()) throw Error("Lock from another host");
    let alive = true;
    try {
      process.kill(old.pid, 0);
    } catch (e) {
      if (e.code === "ESRCH") alive = false;
      else throw e;
    }
    if (alive) throw Error("Already running");
    unlinkSync(lock);
  }
  const fd = openSync(lock, "wx", 0o600);
  writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname() }));
  closeSync(fd);
} catch {
  console.error(
    "В data уже есть bot.lock. Остановите другую копию бота. Если она точно не работает, удалите устаревший bot.lock.",
  );
  process.exit(1);
}
process.on("exit", () => {
  try {
    unlinkSync(lock);
  } catch {}
});
let store;
try {
  store = new Store(database, {
    owner,
    confirmOwner,
    timezone: process.env.TIMEZONE || "Europe/Sofia",
    catalogLimit: process.env.CATALOG_DAILY_LIMIT,
    aiLimit: process.env.AI_DAILY_LIMIT,
  });
} catch (error) {
  console.error(error instanceof OwnershipError || error instanceof LimitError ? error.message :
    "Не удалось открыть, скопировать или обновить базу. Проверьте DATA_DIR, права доступа и свободное место.");
  process.exit(1);
}
if (action === "--bind-owner") {
  store.close();
  console.log("Привязка завершена. Проверенная копия до переноса:", store.backupPath);
  process.exit(0);
}
if (store.backupPath) console.log("Личные источники изолированы. Копия до переноса:", store.backupPath);
store.installCompanySources(companies);
store.metrics.start();
const tg = new Telegram(token,fetch,store.metrics),
  engine = new Engine(store, tg),
  commands = new Commands(store, tg, engine);
let stopped = false;
const stop = () => {
  stopped = true;
  tg.abortPolling();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  if ((await tg.call("getWebhookInfo")).url) throw Error("WEBHOOK_EXISTS");
  const bot = await tg.call("getMe");
  const processor = new UpdateProcessor(store, commands, tg, bot.id);
  const commonCommands = [
    { command: "menu", description: "Настройки и поиски" },
    { command: "find", description: "Найти вакансии" },
    { command: "saved", description: "Сохранённые" },
    { command: "applied", description: "Мои отклики" },
    { command: "filters", description: "Настроить фильтры" },
    { command: "notifications", description: "Мои уведомления" },
    { command: "help", description: "Все команды" },
  ];
  await tg.call("setMyCommands", { commands: commonCommands });
  await tg.call("setMyCommands", {
    scope: { type: "chat", chat_id: Number(store.userId) },
    commands: [
      ...commonCommands,
      { command: "status", description: "Состояние источников" },
      { command: "metrics", description: "Очереди, задержки и ошибки" },
      { command: "scan", description: "Проверить вакансии" },
      { command: "users", description: "Участники и доступ" },
      { command: "allow", description: "Выдать доступ по Telegram ID" },
      { command: "revoke", description: "Отозвать доступ по Telegram ID" },
    ],
  });
  await tg.send(store.userId, `JOB SCOUT BOT ${build.version} ЗАПУЩЕН! 🚀`);
  console.log(`Job Scout Bot ${build.version} запущен. Для остановки Ctrl+C.`);
  const timer = setInterval(() => {
    if (stopped) return;
    if (
      !engine.busy &&
      Date.now() >= store.botConfig().nextScan &&
      engine.hasActiveSearches()
    ) {
      engine.scan().catch(() => console.error("Ошибка проверки источников."));
    }
    engine.deliver().catch(() => console.error("Ошибка доставки вакансий."));
  }, 15000);
  const runCommands = () => {
    if (stopped) return;
    try { processor.pump(); }
    catch { console.error("Ошибка чтения журнала команд."); }
  };
  const commandTimer = setInterval(runCommands, 250);
  processor.start(engine.delivery.slots);
  while (!stopped) {
    try {
      const updates = await tg.call("getUpdates", {
        offset: processor.offset,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      });
      processor.receive(updates);
      runCommands();
    } catch (e) {
      if (stopped) break;
      console.error(
        e.message.startsWith("Telegram")
          ? e.message
          : "Ошибка обработки команды",
      );
      await sleep(Math.max(3000, (e.retryAfter || 0) * 1000));
    }
  }
  clearInterval(timer);
  clearInterval(commandTimer);
  await processor.stop();
  await engine.stop();
  store.close();
  await tg.send(store.userId, "БОТ ВЫКЛЮЧЕН 😒").catch(console.error);
  process.exit(0);
} catch (e) {
  console.error(
    e.message === "WEBHOOK_EXISTS"
      ? "У бота установлен webhook. Используйте отдельного бота через BotFather."
      : e.message.startsWith("Telegram")
        ? e.message
        : "Не удалось запустить бота: проверьте настройки.",
  );
  store.close();
  process.exit(1);
}
