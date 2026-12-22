import { collect } from './sources.js';
import { Delivery } from './services/delivery.js';
import { sourceHost, sourceKey } from './boards.js';
import { isPrivateSource } from './services/visibility.js';

// A database created before source normalization can contain multiple IDs for
// one board. Retain all publication histories, but collect compatible feeds once.
function collectionKey(source) {
  const key=sourceKey(source);
  if (!key || isPrivateSource(source)) return null;
  const {boardTitles,embedded,maxBytes,titleSelector,locationSelector,descriptionSelector,emptySelector,cursor}=source;
  return JSON.stringify([key,boardTitles,embedded,maxBytes,titleSelector,locationSelector,descriptionSelector,
    emptySelector,cursor,source.type==='smartrecruiters' && Boolean(source.catalog)]);
}


export class Engine {
  constructor(store,tg,collector=(source,searches)=>collect(source,undefined,undefined,searches,store.userId),wait) {
    this.store=store;
    this.tg=tg;
    this.collector=async (source,searches=[])=>{
      if (source.type==='email' && !store.canReadMailbox(source.id)) {
        throw Error('IMAP доступен только владельцу в личном режиме');
      }
      try { return await collector(source,searches); }
      catch(error) {
        if (error.status===429) store.metrics.source.limited++;
        throw error;
      }
    };
    this.busy=false;
    this.delivery=new Delivery(store,tg,wait);
    this.running=new Set();
    this.stopped=false;
  }
  // The collector only needs role and keywords. Keep each profile, search
  // name and other personal preferences out of the shared network request.
  plan(source, {manual=false}={}) {
    const users=source?.private ? [this.store] : this.store.recipients();
    const searches=[];
    for (const user of users) {
      if (user.config().paused && !(manual && user===this.store)) continue;
      for (const {enabled, keywords, role} of user.all('searches')) {
        if (enabled) searches.push({enabled,keywords,role});
      }
    }
    return searches;
  }
  hasActiveSearches(options) {
    return !this.stopped && this.plan(undefined,options).length>0;
  }
  async scan(options={}) {
    if(this.busy) return 'Проверка уже идёт.';
    if(!this.hasActiveSearches(options)) return 'Нет активных фильтров. Добавьте или включите поиск.';
    if(options.manual) {
      if(this.store.botConfig().manualAfter>Date.now()) return 'Повторная ручная проверка доступна через минуту после запуска предыдущей.';
      this.store.patchBot({manualAfter:Date.now()+60000});
    }
    this.busy=true;let total=0, errors=0, mailboxPaused=false, completed=false;
    const metrics=this.store.metrics;
    metrics.beginScan();
    const paused = source => {
      if (source.type!=='email' || this.store.canReadMailbox(source.id)) return false;
      mailboxPaused=true;
      return true;
    };
    try {
      const byHost=new Map();
      for (const source of this.store.all('sources')) {
        if (!source.enabled || source.nextTry>Date.now() || (!options.manual && source.refreshAfter>Date.now())) continue;
        let host;
        try {host=sourceHost(source);} catch {host='invalid';}
        if(!byHost.has(host)) byHost.set(host,new Map());
        const groups=byHost.get(host);
        const key=collectionKey(source) ?? source.id;
        if(!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(source);
      }
      const hosts=byHost.values();
      const currentSource=s=>{
        if(this.stopped) return;
        const current=this.store.get('sources',s.id);
        if(!current?.enabled || (current.revision||0)!==(s.revision||0) || paused(current)) return;
        return current;
      };
      const scanGroup=async group=>{
        const source=group.find(currentSource);
        if(!source) return;
        const plan=this.plan(source,options);
        if(!plan.length) return;
        let result, failure;
        try { result=await this.collector(source,plan); }
        catch(error) { failure=error; }
        if(this.stopped || !this.plan(source,options).length) return;
        const searches=this.store.config().paused && !options.manual ? [] : this.store.all('searches');
        for(const entry of group) {
          const current=currentSource(entry);
          if(!current) continue; // Removed, disabled or reconfigured during the request.
          try {
            if(failure) throw failure;
            const record={...current,...('cursor' in result?{cursor:result.cursor}:{}),failures:0,nextTry:0,
              refreshAfter:0,lastSuccess:Date.now(),lastCount:result.jobs.length,error:'',warning:result.warning||''};
            const jobs=entry.id===source.id ? result.jobs : result.jobs.map(job=>({...job,
              source:current.name,sourceId:current.id,...(current.catalog ? {company:current.name} : {})}));
            total+=this.store.ingest(jobs,record,searches,result.complete).queued;
            metrics.source.success++;
            if (!result.complete) metrics.source.partial++;
            if (result.warning) metrics.source.warnings++;
          } catch(e) {
            errors++;
            metrics.source.errors++;
            const failures=(current.failures||0)+1;
            const backoff=Math.min(1440,30*2**Math.min(failures-1,6))*60000;
            this.store.recordScanFailure({
              ...current, failures, error:safeError(e),
              nextTry:Math.max(Date.now()+backoff,e.retryAt||0)
            });
          }
        }
      };
      await Promise.all(Array.from({length:Math.min(3,byHost.size)},async()=>{
        for(const groups of hosts) for(const group of groups.values()) await scanGroup(group);
      }));
      if(this.stopped) return 'Проверка остановлена.';
      this.store.patchBot({nextScan:Date.now()+this.store.botConfig().interval*60000});
      const note=mailboxPaused?' Сбор почты IMAP приостановлен на время доступа участников.':'';
      completed=true;
      return `Проверка завершена. Новых совпадений в очереди: ${total}. Ошибок источников: ${errors}. Подробности: /status${note}`;
    }finally{this.busy=false;metrics.endScan(completed);}
  }
  async deliverDigest(config, now=new Date()) {
    if(config.deliveryMode==='daily') await this.delivery.run(this.store,()=>now);
  }
  async deliver(clock) {
    if(this.stopped) return;
    const tasks=this.store.recipients().map(async user=>{
      try {
        await this.delivery.run(user,clock);
      } catch {
        this.store.metrics.deliveryErrors++;
        console.error('Ошибка обработки персональной очереди.');
      }
    });
    const batch=Promise.all(tasks);
    this.running.add(batch);
    try { await batch; } finally { this.running.delete(batch); }
  }
  async stop() {
    this.stopped=true;
    this.delivery.stopped=true;
    this.delivery.ai.stop();
    await Promise.allSettled([...this.running]);
  }
  async tick() {
    if(Date.now()>=this.store.botConfig().nextScan&&this.hasActiveSearches()) await this.scan();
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
