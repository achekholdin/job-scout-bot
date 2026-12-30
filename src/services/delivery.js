import {localMarkup,localText,tr} from './i18n.js';
import {accessLabel,pay,countries,fitLabel,mode,linkFor,words,reasonText} from './listing.js';
import {score,fits} from './score.js';
import { matches, evaluate, quietNow, sleep, norm } from '../core.js';
import { AssessmentService } from '../ai.js';
import { SendSlots } from './send-slots.js';
import { jobActions, jobMessage } from '../telegram.js';

function ready(user, now, daily) {
  if (!user.active || !user.deliveryEnabled) return false;
  const config = user.config();
  if (config.weekdaysOnly) {
    const day = new Intl.DateTimeFormat('en-US',{timeZone:config.timezone,weekday:'short'}).format(now);
    if (day==='Sat'||day==='Sun') return false;
  }
  return !config.paused && !quietNow(config, now) && !(config.nextDelivery > now.getTime())
    && (config.deliveryMode === 'daily') === daily;
}

function localDay(config, now) {
  const options = {timeZone:config.timezone};
  const day = new Intl.DateTimeFormat('sv-SE', {...options,dateStyle:'short'}).format(now);
  const time = new Intl.DateTimeFormat('en-GB', {...options,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
  return time >= (config.digestTime||'09:00') && config.lastDigest !== day ? day : null;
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
    this.slots = new SendSlots(wait);
    this.stopped = false;
  }

  matching(user, job) {
    if (job.active === false || job.expiresAt<=Date.now() || ['hidden','applied'].includes(job.action)) return [];
    if (job.company && user.blockedCompanies().has(norm(job.company))) return [];
    const config=user.config();
    if(!fits(score(job,config.career),config.rank?.alert)) return [];
    const source = this.store.get('sources', job.sourceId);
    if (!source?.enabled || (source.private && user.role !== 'owner')) return [];
    return user.all('searches').filter(search => matches(job, search));
  }

  async send(user, lease, jobs, text, markup, changes = {}) {
    const ids=jobs.map(job=>job.id);
    if (this.stopped || !lease.begin(ids)) return false;
    try {
      const lang=user.config().language;
      await this.tg.send(user.userId, changes.digestBatch?text:localText(lang,text), localMarkup(lang,markup));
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
    this.store.metrics.confirmDelivery(user,jobs,changes.digestBatch);
    return true;
  }

  async instant(user, lease, clock) {
    let sent = false;
    for (const job of user.pending()) {
      if (this.stopped || !ready(user, clock(), false)) return;
      if (!this.matching(user, job).length) { user.suppress(job.id); continue; }
      if (sent) await this.wait(1100);
      if (this.stopped || !ready(user, clock(), false) || !lease.renew()) return;
      const before = user.config();
      const model = before.ai && this.ai.identity;
      const ai = await this.ai.assess(job,before,user);
      if (this.stopped) return;
      await this.slots.take(user.userId);
      if (this.stopped || !ready(user, clock(), false) || !lease.renew()) return;
      const current = user.pendingJob(job.id);
      if (!current) continue;
      const hits = this.matching(user, current);
      if (!hits.length) { user.suppress(job.id); continue; }
      const config = user.config();
      const sameInput = config.ai && model === this.ai.identity && config.profile === before.profile &&
        ['title','location','description'].every(key => job[key] === current[key]);
      const reasons = reasonText(evaluate(current,hits[0]).reasons,config.language);
      const text = jobMessage(current,hits.map(search => search.name),
        [accessLabel(current,config.career?.country||hits[0].remoteFrom,config.language),fitLabel(score(current,config.career),config.language),reasons, sameInput && ai].filter(Boolean).join('\n'),false,config.language);
      const actions=jobActions(current,user.marks(current.id));
      // The short original URL is already present in the message.
      actions.inline_keyboard=actions.inline_keyboard.filter(row=>!row[0].url);
      actions.inline_keyboard.unshift([{text:'View job',callback_data:'job show '+current.id}]);
      if (!await this.send(user,lease,[current],text,actions)) return;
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
      await this.slots.take(user.userId);
      if (this.stopped || !ready(user,clock(),true) || !lease.renew() || localDay(user.config(),clock()) !== day) return;
      const jobs = [];
      const config=user.config();
      const counts=user.applicationCounts();
      let text = tr(config.language,'Daily digest')+' · '+day+'\n'+tr(config.language,'Applications sent')+': '+(counts.sent||0)+' · '+tr(config.language,'Interviews')+': '+(counts.interview||0);
      const upcoming=user.meetings()[0];
      if(upcoming) text+='\n📅 '+new Intl.DateTimeFormat(config.language||'en-GB',{timeZone:config.timezone,dateStyle:'short',timeStyle:'short'}).format(upcoming.start)+' · '+upcoming.title.slice(0,60);
      const pending=user.pending(batch.through);
      if(config.career) pending.sort((a,b)=>score(b,config.career).value-score(a,config.career).value);
      for (const job of pending) {
        const hits = this.matching(user,job);
        if (!hits.length) { user.suppress(job.id); continue; }
        const label = job.credit?' · '+job.credit:job.source?.startsWith('Adzuna ') ? ' · Adzuna' : '';
        const names = hits.map(s=>s.name).join(', ').slice(0,160);
        const link=linkFor(job,160)||words(config.language,'See card','См. карточку','Виж обявата');
        const fit=score(job,config.career);
        const info=[accessLabel(job,config.career?.country,config.language),job.company?.slice(0,40),pay(job.salary,config.language),countries(job,config.language),fitLabel(fit,config.language),job.location,mode(job,config.language)].filter(Boolean).join(' · ');
        const item = `\n\n${jobs.length+1}. ${job.title.slice(0,100)}${label}\n${info.slice(0,320)}\n${names.slice(0,80)}\n${link}`;
        if (text.length + item.length > 3900 && jobs.length) break;
        text += item;
        jobs.push(job);
      }
      if (jobs.length) {
        batch = {...batch, sent:true};
        const inline_keyboard=[];
        for(let i=0;i<jobs.length;i+=5){
          inline_keyboard.push(jobs.slice(i,i+5).map((j,n)=>({text:String(i+n+1),callback_data:'job show '+j.id})));
        }
        inline_keyboard.push([{text:'New jobs',callback_data:'new'},{text:'Applications',callback_data:'track'},{text:'Calendar',callback_data:'calendar'}]);
        if (!await this.send(user,lease,jobs,text,{inline_keyboard},{digestBatch:batch})) return;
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

  async alerts(user, lease, {failed,companies}, clock) {
    await this.slots.take(user.userId);
    if (this.stopped || !lease.renew() || user.config().paused || quietNow(user.config(),clock())) return false;
    const text = failed
      ? `⚠️ Source ${failed.name}: ${failed.error}\nThe scan failed. Check: /status`
      : `Company scan errors ID Agent: ${companies.length}. Source details in /status.`;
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

  async remind(user,lease,clock,daily,row) {
    await this.slots.take(user.userId);
    if(row.kind?.startsWith('meeting')&&!user.meetings().some(m=>m.id===row.id)){
      if(lease.renew()&&user.claimReminder(row)) user.finishReminder(row,'suppressed');
      return;
    }
    if(row.kind==='change'&&(!user.config().watchChanges||!user.marks(row.id).includes('saved')||user.blockedCompanies().has(norm(user.getJob(row.id)?.company)))){
      if(lease.renew()&&user.claimReminder(row)) user.finishReminder(row,'suppressed');
      return;
    }
    if(this.stopped || !ready(user,clock(),daily) || !lease.renew() || !user.claimReminder(row)) return;
    try {
      const lang=user.config().language;
      await this.tg.send(user.userId,tr(lang,row.label||'Application follow-up')+' · '+row.title,
        localMarkup(lang,
        {inline_keyboard:[[{text:'Open job',callback_data:'job show '+row.id},{text:'Applications',callback_data:'applied'}]]}));
    } catch(error) {
      this.store.metrics.deliveryErrors++;
      if(!lease.renew() || error.uncertain) return;
      user.finishReminder(row,error.status===400?'failed':'pending');
      if(error.status!==400) user.patch(error.status===403?{paused:true,deliveryError:'blocked'}:retry(error));
      return;
    }
    if(lease.renew()) user.finishReminder(row,'sent');
  }

  async run(user, clock = () => new Date()) {
    if (this.stopped || !user.active) return;
    const daily = user.config().deliveryMode === 'daily';
    if (!ready(user,clock(),daily)) return;
    const alert = user.role === 'owner' && this.sourceAlert(user);
    const reminder = user.dueReminder();
    if (!alert && !reminder && !user.hasDeliveryWork() && !(daily && user.config().digestBatch)) return;
    await user.withDelivery(async lease => {
      if (reminder) await this.remind(user,lease,clock,daily,reminder);
      if (!ready(user,clock(),daily)) return;
      if (alert && !await this.alerts(user,lease,alert,clock)) return;
      if (!ready(user,clock(),daily) || !lease.renew()) return;
      if (daily) await this.digest(user,lease,clock);
      else await this.instant(user,lease,clock);
    });
  }
}
