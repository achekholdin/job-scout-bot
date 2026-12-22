import { performance } from 'node:perf_hooks';

const capacity = 512;

// Only timings and counters live here. Never retain message, job or profile data.
class Timings {
  #values = new Float64Array(capacity);
  count = 0;

  record(ms) {
    if (!Number.isFinite(ms)) return;
    this.#values[this.count++ % capacity] = Math.max(0,ms);
  }

  summary() {
    const values = this.#values.slice(0,Math.min(capacity,this.count)).sort();
    const percentile = p=>values[Math.ceil(values.length*p)-1] ?? null;
    return {count:this.count,p50:percentile(0.5),p95:percentile(0.95)};
  }
}

export class PilotMetrics {
  // UserStore objects last until revocation. Weak sets cannot retain a
  // revoked chat or reveal its ID in the aggregate report.
  #answered = new WeakSet();
  #notified = new WeakSet();

  confirmReply(user,ms) {
    this.commands.record(ms);
    this.#answered.add(user);
  }

  confirmDelivery(user,jobs,daily) {
    const now = Date.now();
    const timing = daily ? this.daily : this.instant;
    for (const job of jobs) timing.record(now-job.queuedAt);
    this.#notified.add(user);
  }

  participation(users) {
    let answered = 0, notified = 0, both = 0;
    for (const user of users) {
      const reply = this.#answered.has(user);
      const notice = this.#notified.has(user);
      if (reply) answered++;
      if (notice) notified++;
      if (reply && notice) both++;
    }
    return {answered,notified,both};
  }

  started = performance.now();
  cpu = process.cpuUsage();
  commands = new Timings();
  instant = new Timings();
  daily = new Timings();
  scans = new Timings();
  ai = new Timings();
  loop = new Timings();
  writeWait = new Timings();
  writeDuration = new Timings();
  writeStartErrors = 0;
  scanStart = null;
  lastScan = null;
  source = {success:0,partial:0,warnings:0,errors:0,limited:0};
  telegram = {calls:0,errors:0,limited:0};
  aiErrors = 0;
  aiCached = 0;
  commandErrors = 0;
  deliveryErrors = 0;

  start() {
    if (this.timer) return;
    let previous = performance.now();
    this.timer = setInterval(()=>{
      const now = performance.now();
      this.loop.record(now-previous-1000);
      previous = now;
    },1000);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  beginScan() { this.scanStart = performance.now(); }

  endScan(completed) {
    if (completed) {
      this.lastScan = performance.now()-this.scanStart;
      this.scans.record(this.lastScan);
    }
    this.scanStart = null;
  }

  snapshot() {
    const elapsed = performance.now()-this.started;
    const {user,system} = process.cpuUsage(this.cpu);
    return {
      elapsed, rss:process.memoryUsage.rss(),
      cpuPercent:(user+system)/1000/Math.max(1,elapsed)*100,
      commands:this.commands.summary(), commandErrors:this.commandErrors,
      instant:this.instant.summary(), daily:this.daily.summary(), deliveryErrors:this.deliveryErrors,
      scans:this.scans.summary(), lastScan:this.lastScan,
      scanning:this.scanStart===null ? null : performance.now()-this.scanStart,
      source:{...this.source}, telegram:{...this.telegram},
      ai:this.ai.summary(), aiErrors:this.aiErrors, aiCached:this.aiCached,
      loop:this.loop.summary(),
      writeWait:this.writeWait.summary(), writeDuration:this.writeDuration.summary(),
      writeStartErrors:this.writeStartErrors,
    };
  }
}

export function duration(ms) {
  if (ms==null) return 'no samples';
  if (ms<1000) return Math.round(Math.max(0,ms))+' ms';
  if (ms<60000) return (ms/1000).toFixed(1)+' s';
  if (ms<3600000) return Math.floor(ms/60000)+' min';
  return Math.floor(ms/3600000)+' h '+Math.floor(ms/60000%60)+' min';
}

const size = bytes=>bytes==null?'no data':(bytes/1048576).toFixed(1)+' MiB';
const times = (data,format=duration)=>data.count ? `${format(data.p50)} / ${format(data.p95)} · total ${data.count}` : 'no samples';
const sqliteTime = ms=>ms<1 ? Math.round(ms*1000)+' µs' : duration(ms);
const fraction = (n,total)=>total ? `${n}/${total} (${Math.round(n/total*100)}%)` : 'no samples';

export function metricsReport(data,queues,now=Date.now()) {
  const {source,telegram} = data;
  const {registered,subscribed,unpaused,answered,notified,both} = queues.audience;
  const backlog = rows=>{
    const count = rows.reduce((sum,row)=>sum+row.n,0);
    const largest = rows.reduce((max,row)=>Math.max(max,row.n),0);
    return count ? `${count} · chats ${rows.length} · max per chat ${largest} · oldest ${duration(now-rows[0].oldest)}` : '0';
  };
  return [
    `Monitoring · uptime ${duration(data.elapsed)}`,
    '', 'Chats with access, including owner',
    `Total — ${registered} · subscribed — ${subscribed} · unpaused — ${unpaused}`,
    `Chats receiving replies since startup — ${answered} · jobs — ${notified} · both — ${both}`,
    '', 'Current queues',
    'Commands and replies — '+backlog(queues.commands),
    'Jobs — '+backlog(queues.notices),
    `Paused — ${queues.paused} · daily digests — ${queues.daily}`,
    '', `Latency p50 / p95 · last ${capacity} samples per category`,
    'Replies — '+times(data.commands),
    'Instant alerts — '+times(data.instant),
    'Daily digests — '+times(data.daily),
    'Scans — '+times(data.scans),
    'AI scores — '+times(data.ai),
    'Node.js event loop — '+times(data.loop),
    'Write start SQLite — '+times(data.writeWait,sqliteTime),
    'Transactions SQLite — '+times(data.writeDuration,sqliteTime),
    'Write start errors — '+data.writeStartErrors,
    '', 'Collection and errors since startup',
    data.scanning===null ? 'Last scan — '+duration(data.lastScan) : 'Scan in progress for '+duration(data.scanning),
    'Source errors — '+fraction(source.errors,source.success+source.errors),
    'Partial or filtered results — '+fraction(source.partial,source.success),
    `Warnings — ${source.warnings} · HTTP 429 sources — ${source.limited}`,
    'Telegram errors — '+fraction(telegram.errors,telegram.calls)+` · HTTP 429 — ${telegram.limited}`,
    `Command failures — ${data.commandErrors} · delivery failures — ${data.deliveryErrors}`,
    `AI failures — ${data.aiErrors} · cache hits — ${data.aiCached}`,
    '', `RSS memory — ${size(data.rss)} · CPU average — ${data.cpuPercent.toFixed(1)}%`,
    `SQLite — ${size(queues.bytes)} · WAL — ${size(queues.wal)}`,
    'Age includes quiet hours and scheduled waits.',
  ].join('\n');
}
