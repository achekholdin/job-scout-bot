import { collect } from './sources.js';
import { matches,evaluate,quietNow,sleep } from './core.js';
import { assess } from './ai.js';
import { jobMessage,jobActions } from './telegram.js';
import { sourceHost } from './boards.js';

export class Engine {
  constructor(store,tg,collector=(source,searches)=>collect(source,undefined,undefined,searches,store.userId)) {
    this.store=store;
    this.tg=tg;
    this.collector=async (source,searches)=>{
      if (source.type==='email' && !store.canReadMailbox(source.id)) {
        throw Error('IMAP доступен только владельцу в личном режиме');
      }
      return collector(source,searches);
    };
    this.busy=false;
    this.sending=false;
  }
  hasActiveSearches() {
    return this.store.all('searches').some(search=>search.enabled);
  }
  async scan() {
    if(this.busy) return 'Проверка уже идёт.';
    if(!this.hasActiveSearches()) return 'Нет активных фильтров. Добавьте или включите поиск.';
    this.busy=true;let total=0, errors=0, mailboxPaused=false;
    const paused = source => {
      if (source.type!=='email' || this.store.canReadMailbox(source.id)) return false;
      mailboxPaused=true;
      return true;
    };
    try {
      const byHost=new Map();
      for (const source of this.store.all('sources').filter(s=>s.enabled&&(s.nextTry||0)<=Date.now())) {
        let host;
        try {host=sourceHost(source);} catch {host='invalid';}
        if(!byHost.has(host)) byHost.set(host,[]);
        byHost.get(host).push(source);
      }
      const hosts=byHost.values();
      const scanSource=async s=>{
        if(!this.hasActiveSearches()||!this.store.get('sources',s.id)?.enabled||paused(s)) return;
        try {
          const result=await this.collector(s,this.store.all('searches').filter(search=>search.enabled));
          const searches=this.store.all('searches');
          if(!searches.some(search=>search.enabled)) return;
          const current=this.store.get('sources',s.id);
          if(!current?.enabled||paused(current)) return;
          const record={...current,...('cursor' in result?{cursor:result.cursor}:{}),failures:0,nextTry:0,lastSuccess:Date.now(),lastCount:result.jobs.length,error:'',warning:result.warning||''};
          total+=this.store.ingest(result.jobs,record,searches,result.complete).queued;
        }catch(e) {
          if(!this.hasActiveSearches()) return;
          const current=this.store.get('sources',s.id);if(!current?.enabled||paused(current)) return;
          errors++;
          const failures=(current.failures||0)+1;
          this.store.recordScanFailure({
            ...current, failures, error:safeError(e),
            nextTry:Date.now()+Math.min(1440,30*2**Math.min(failures-1,6))*60000
          });
        }
      };
      await Promise.all(Array.from({length:Math.min(3,byHost.size)},async()=>{
        for(const sources of hosts) for(const source of sources) await scanSource(source);
      }));
      this.store.patchBot({nextScan:Date.now()+this.store.botConfig().interval*60000});
      const note=mailboxPaused?' Сбор почты IMAP приостановлен на время доступа участников.':'';
      return `Проверка завершена. Новых совпадений в очереди: ${total}. Ошибок источников: ${errors}. Подробности: /status${note}`;
    }finally{this.busy=false;}
  }
  eligible(job) {
    if(job.active===false||job.action==='hidden'||job.action==='applied'||!this.store.get('sources',job.sourceId)?.enabled) return [];
    return this.store.all('searches').filter(search=>matches(job,search)).map(search=>search.name);
  }
  async deliverDigest(config, now=new Date()) {
    const day=new Intl.DateTimeFormat('sv-SE',{timeZone:config.timezone,dateStyle:'short'}).format(now);
    const hour=new Intl.DateTimeFormat('en-GB',{timeZone:config.timezone,hour:'2-digit',hourCycle:'h23'}).format(now);
    if(config.lastDigest===day||Number(hour)<9) return;
    const jobs=[];
    let text='Ежедневная подборка';
    for(const job of this.store.pending()) {
      if(!this.eligible(job).length) {
        this.store.suppress(job.id);
        continue;
      }
      const item=`\n\n${job.title.slice(0,125)}${job.source?.startsWith('Adzuna ')?' · Adzuna':''}\n${job.applyUrl||job.url}`;
      if(text.length+item.length>3900&&jobs.length) break;
      text+=item;
      jobs.push(job);
    }
    if(!jobs.length) return;
    await this.tg.send(this.store.userId,text);
    this.store.deliveredDigest(jobs.map(job=>job.id),day);
  }
  async deliver() {
    const config=this.store.config();
    if(this.sending||config.paused||quietNow(config)||Date.now()<config.nextDelivery) return;
    this.sending=true;
    try {
      // Source errors are announced at most once a day and respect quiet hours.
      const failures=this.store.all('sources').filter(s=>s.enabled&&s.error);
      const failed=failures.find(s=>!s.catalog&&Date.now()-(s.lastAlert||0)>86400000);
      const companies=failures.filter(s=>s.catalog);
      if(failed || companies.length && Date.now()-(config.lastCompanyAlert||0)>86400000) {
        try {
          if(failed) {
            await this.tg.send(this.store.userId,`⚠️ Источник ${failed.name}: ${failed.error}\nЭто ошибка проверки, а не отсутствие вакансий. Подробности: /status`);
            const current=this.store.get('sources',failed.id);
            if(current)this.store.put('sources',failed.id,{...current,lastAlert:Date.now()});
          } else {
            await this.tg.send(this.store.userId,`Ошибки при проверке компаний ID Agent: ${companies.length}. Подробности по источникам в /status.`);
            this.store.patch({lastCompanyAlert:Date.now()});
          }
          await sleep(1100);
        } catch(e) {this.store.patch({nextDelivery:Date.now()+Math.max(60,e.retryAfter||0)*1000});return;}
      }
      if(this.store.config().deliveryMode==='daily') {
        const c=this.store.config();
        if(c.paused||quietNow(c)) return;
        try {await this.deliverDigest(c);}
        catch(e) {this.store.patch({nextDelivery:Date.now()+Math.max(60,e.retryAfter||0)*1000});}
        return;
      }
      for(const j of this.store.pending()) {
        let c=this.store.config(); if(c.paused||quietNow(c)) break;
        const profile=c.profile;
        if(!this.eligible(j).length) {this.store.suppress(j.id);continue;}
        const ai=await assess(j,c,this.store.userId);
        // Settings can change while the optional model is running.
        c=this.store.config();if(c.paused||quietNow(c)) break;
        const current=this.store.pending().find(job=>job.id===j.id);
        if(!current) continue;
        const currentHits=this.eligible(current);
        if(!currentHits.length){this.store.suppress(j.id);continue;}
        try {
          const first=this.store.all('searches').find(search=>matches(current,search));
          const reasons=first?evaluate(current,first).reasons.join(' · '):'';
          const assessment=c.ai&&c.profile===profile&&j.description===current.description?ai:'';
          await this.tg.send(this.store.userId,jobMessage(current,currentHits,[reasons,assessment].filter(Boolean).join('\n')),jobActions(current));
          this.store.delivered(j.id);
        }catch(e) {
          this.store.patch({nextDelivery:Date.now()+Math.max(60,e.retryAfter||0)*1000});
          console.error('Не удалось доставить уведомление; повтор позже.');break;
        }
        await sleep(1100);
      }
    }finally{this.sending=false;}
  }
  async tick() {
    const c=this.store.config();
    if(!c.paused&&Date.now()>=this.store.botConfig().nextScan&&this.hasActiveSearches()) await this.scan();
    await this.deliver();
  }
}
export function safeError(e) {
  // Never log raw network errors, URLs containing credentials, or email contents.
  const msg=String(e?.message||'');
  if(msg==='IMAP доступен только владельцу в личном режиме') return msg;
  if(/^(HTTP \d|robots\.txt|Не удалось проверить|0 распознанных|IMAP_\w+ не задан|Неожиданный формат|Слишком много|Письмо более|Ответ источника|Хост не разрешён|Непубличный)/.test(msg)) return msg.slice(0,180);
  return 'Ошибка подключения, авторизации или формата. Проверьте настройки источника.';
}
