import { matches, evaluate, quietNow, sleep } from '../core.js';
import { AssessmentService } from '../ai.js';
import { jobActions, jobMessage } from '../telegram.js';

function ready(user, now, daily) {
  if (!user.active || !user.deliveryEnabled) return false;
  const config = user.config();
  return !config.paused && !quietNow(config, now) && !(config.nextDelivery > now.getTime())
    && (config.deliveryMode === 'daily') === daily;
}

function localDay(config, now) {
  const options = {timeZone:config.timezone};
  const day = new Intl.DateTimeFormat('sv-SE', {...options,dateStyle:'short'}).format(now);
  const hour = new Intl.DateTimeFormat('en-GB', {...options,hour:'2-digit',hourCycle:'h23'}).format(now);
  return Number(hour) >= 9 && config.lastDigest !== day ? day : null;
}

function retry(error) {
  const delay = Math.max(60, error.retryAfter || 0) * 1000;
  return {nextDelivery:Date.now() + delay, deliveryError:'retry'};
}

export class Delivery {
  constructor(store, tg, wait = sleep) {
    this.store = store;
    this.tg = tg;
    this.wait = wait;
    this.ai = new AssessmentService();
    this.nextSlot = 0;
    this.stopped = false;
  }

  // Stagger starts across chats, without waiting for another chat's network response.
  async slot() {
    const now = Date.now();
    const start = Math.max(now, this.nextSlot);
    this.nextSlot = start + 50;
    if (start > now) await this.wait(start - now);
  }

  matching(user, job) {
    if (job.active === false || ['hidden','applied'].includes(job.action)) return [];
    const source = this.store.get('sources', job.sourceId);
    if (!source?.enabled || (source.private && user.role !== 'owner')) return [];
    return user.all('searches').filter(search => matches(job, search));
  }

  async send(user, lease, jobs, text, markup, changes = {}) {
    const ids=jobs.map(job=>job.id);
    if (this.stopped || !lease.begin(ids)) return false;
    try {
      await this.tg.send(user.userId, text, markup);
    } catch (error) {
      this.store.metrics.deliveryErrors++;
      // A timeout does not tell us whether Telegram accepted the message.
      if (error.uncertain) {
        lease.finish(ids, 'uncertain', {deliveryError:'uncertain'});
      } else if (error.status === 403) {
        lease.finish(ids, 'pending', {paused:true, deliveryError:'blocked'});
      } else if (error.status === 400) {
        lease.finish(ids, 'failed', {deliveryError:'rejected'});
      } else {
        lease.finish(ids, 'pending', retry(error));
      }
      return false;
    }
    if (!lease.finish(ids, 'sent', {deliveryError:null, ...changes})) return false;
    const timing=changes.digestBatch ? this.store.metrics.daily : this.store.metrics.instant;
    const now=Date.now();
    for (const job of jobs) timing.record(now-job.queuedAt);
    return true;
  }

  async instant(user, lease) {
    let sent = false;
    for (const job of user.pending()) {
      if (this.stopped || !ready(user, new Date(), false)) return;
      if (!this.matching(user, job).length) { user.suppress(job.id); continue; }
      if (sent) await this.wait(1100);
      if (this.stopped || !ready(user, new Date(), false) || !lease.renew()) return;
      const before = user.config();
      const model = before.ai && this.ai.identity;
      const ai = await this.ai.assess(job,before,user);
      if (this.stopped) return;
      await this.slot();
      if (this.stopped || !ready(user, new Date(), false) || !lease.renew()) return;
      const current = user.pendingJob(job.id);
      if (!current) continue;
      const hits = this.matching(user, current);
      if (!hits.length) { user.suppress(job.id); continue; }
      const config = user.config();
      const sameInput = config.ai && model === this.ai.identity && config.profile === before.profile &&
        ['title','location','description'].every(key => job[key] === current[key]);
      const reasons = evaluate(current,hits[0]).reasons.join(' · ');
      const text = jobMessage(current,hits.map(search => search.name),
        [reasons, sameInput && ai].filter(Boolean).join('\n'));
      if (!await this.send(user,lease,[current],text,jobActions(current))) return;
      sent = true;
    }
  }

  async digest(user, lease, clock) {
    const day = localDay(user.config(), clock());
    if (!day) return;
    let batch = user.config().digestBatch;
    if (batch?.day !== day) {
      const through = user.lastNotice();
      if (!through) return;
      batch = {day, through};
      user.patch({digestBatch:batch});
    }
    // A snapshot keeps arrivals during delivery for tomorrow. Unsent pages
    // survive a restart and continue on the next tick.
    for (let page = 0; page < 3; page++) {
      if (page) await this.wait(1100);
      await this.slot();
      if (this.stopped || !ready(user,clock(),true) || !lease.renew() || localDay(user.config(),clock()) !== day) return;
      const jobs = [];
      let text = 'Ежедневная подборка';
      for (const job of user.pending(batch.through)) {
        const hits = this.matching(user,job);
        if (!hits.length) { user.suppress(job.id); continue; }
        const label = job.source?.startsWith('Adzuna ') ? ' · Adzuna' : '';
        const names = hits.map(s=>s.name).join(', ').slice(0,160);
        const link = [job.applyUrl,job.url].find(url => url && url.length <= 3500) || '/find';
        const item = `\n\n${job.title.slice(0,125)}${label}\n${names}\n${link}`;
        if (text.length + item.length > 3900 && jobs.length) break;
        text += item;
        jobs.push(job);
      }
      if (jobs.length) {
        batch = {...batch, sent:true};
        if (!await this.send(user,lease,jobs,text,undefined,{digestBatch:batch})) return;
        if (!lease.renew()) return;
      }
      if (!user.pending(batch.through).length) {
        user.patch(batch.sent ? {lastDigest:day,digestBatch:null} : {digestBatch:null});
        return;
      }
    }
  }

  sourceAlert(user) {
    const failures = user.all('sources').filter(s=>s.enabled && s.error);
    const failed = failures.find(s=>!s.catalog && Date.now()-(s.lastAlert||0)>86400000);
    const companies = failures.filter(s=>s.catalog);
    if (!failed && (!companies.length || Date.now()-(user.config().lastCompanyAlert||0)<=86400000)) return null;
    return {failed,companies};
  }

  async alerts(user, lease, {failed,companies}) {
    await this.slot();
    if (this.stopped || !lease.renew() || user.config().paused || quietNow(user.config())) return false;
    const text = failed
      ? `⚠️ Источник ${failed.name}: ${failed.error}\nЭто ошибка проверки, а не отсутствие вакансий. Подробности: /status`
      : `Ошибки при проверке компаний ID Agent: ${companies.length}. Подробности по источникам в /status.`;
    try {
      await this.tg.send(user.userId,text);
    } catch (error) {
      if (lease.renew()) user.patch(error.status===403 ? {paused:true,deliveryError:'blocked'} : retry(error));
      return false;
    }
    if (!lease.renew()) return false;
    if (failed) {
      const current = user.get('sources',failed.id);
      if (current) user.put('sources',failed.id,{...current,lastAlert:Date.now()});
    } else user.patch({lastCompanyAlert:Date.now()});
    await this.wait(1100);
    return true;
  }

  async run(user, clock = () => new Date()) {
    if (this.stopped || !user.active) return;
    const daily = user.config().deliveryMode === 'daily';
    if (!ready(user,clock(),daily)) return;
    const alert = user.role === 'owner' && this.sourceAlert(user);
    if (!alert && !user.hasDeliveryWork() && !(daily && user.config().digestBatch)) return;
    await user.withDelivery(async lease => {
      if (alert && !await this.alerts(user,lease,alert)) return;
      if (!ready(user,clock(),daily) || !lease.renew()) return;
      if (daily) await this.digest(user,lease,clock);
      else await this.instant(user,lease);
    });
  }
}
