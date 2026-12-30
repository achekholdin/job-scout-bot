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
import {europeCompanies} from "./europe-companies.js";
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
    "Set TELEGRAM_BOT_TOKEN and TELEGRAM_OWNER_ID in .env. Run npm run setup.",
  );
  process.exit(1);
}
const dir = resolve(process.env.DATA_DIR || "./data");
const database = join(dir, "jobs.sqlite");
const [action, confirmOwner] = process.argv.slice(2);
if (action !== undefined && (action !== "--bind-owner" || process.argv.length !== 4 || confirmOwner !== owner)) {
  console.error("To bind the database, provide the previous owner ID via --bind-owner ID. ID must match TELEGRAM_OWNER_ID.");
  process.exit(1);
}
if (action && !existsSync(database)) {
  console.error("None jobs.sqlite for binding. Check DATA_DIR.");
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
    "In data already contains bot.lock. Stop the other bot instance. Only if it has stopped, remove the stale bot.lock.",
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
    "Could not open, back up or update database. Check DATA_DIR, permissions and free space.");
  process.exit(1);
}
if (action === "--bind-owner") {
  store.close();
  console.log("Owner linked. Verified backup:", store.backupPath);
  process.exit(0);
}
if (store.backupPath) console.log("Private sources isolated. Backup:", store.backupPath);
store.installCompanySources(companies);
store.installCompanySources(europeCompanies, 'europe');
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
    { command: "menu", description: "Settings and searches" },
    { command: "find", description: "Find jobs" },
    { command: "track", description: "Application tracker" },
    { command: "weekly", description: "Personal weekly stats" },
    { command: "companies", description: "Manage excluded employers" },
    { command: "new", description: "Unviewed jobs" },
    { command: "saved", description: "Saved jobs" },
    { command: "applied", description: "Applications" },
    { command: "filters", description: "Edit searches" },
    { command: "notifications", description: "My notifications" },
    { command: "help", description: "All commands" },
  ];
  await tg.call("setMyCommands", { commands: commonCommands });
  await tg.call("setMyCommands", {
    scope: { type: "chat", chat_id: Number(store.userId) },
    commands: [
      ...commonCommands,
      { command: "status", description: "Source health" },
      { command: "metrics", description: "Queues, latency and errors" },
      { command: "scan", description: "Scan for jobs" },
      { command: "users", description: "Members and access" },
      { command: "allow", description: "Grant access by Telegram ID" },
      { command: "revoke", description: "Revoke access by Telegram ID" },
    ],
  });
  await tg.send(store.userId, `JOB SCOUT BOT ${build.version} STARTED! 🚀`);
  console.log(`Job Scout Bot ${build.version} started. Stop with Ctrl+C.`);
  const timer = setInterval(() => {
    if (stopped) return;
    if (
      !engine.busy &&
      Date.now() >= store.botConfig().nextScan &&
      engine.hasActiveSearches()
    ) {
      engine.scan().catch(() => console.error("Source scan failed."));
    }
    engine.deliver().catch(() => console.error("Job delivery failed."));
  }, 15000);
  const runCommands = () => {
    if (stopped) return;
    try { processor.pump(); }
    catch { console.error("Could not read command log."); }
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
          : "Command processing failed",
      );
      await sleep(Math.max(3000, (e.retryAfter || 0) * 1000));
    }
  }
  clearInterval(timer);
  clearInterval(commandTimer);
  await processor.stop();
  await engine.stop();
  store.close();
  await tg.send(store.userId, "BOT STOPPED 😒").catch(console.error);
  process.exit(0);
} catch (e) {
  console.error(
    e.message === "WEBHOOK_EXISTS"
      ? "This bot uses a webhook. Use a separate bot via BotFather."
      : e.message.startsWith("Telegram")
        ? e.message
        : "Bot startup failed. Check settings.",
  );
  store.close();
  process.exit(1);
}
