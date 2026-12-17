import { collect } from './sources.js';
import { Delivery } from './services/delivery.js';
import { sourceHost } from './boards.js';

export class Engine {
  constructor(store,tg,collector=(source,searches)=>collect(source,undefined,undefined,searches,store.userId),wait) {
    this.store=store;
    this.tg=tg;
    this.collector=async (source,searches)=>{
      if (source.type==='email' && !store.canReadMailbox(source.id)) {
        throw Error('IMAP доступен только владельцу в личном режиме');
      }
      return collector(source,searches);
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
        if(this.stopped || !this.store.get('sources',s.id)?.enabled || paused(s)) return;
        const plan=this.plan(s,options);
        if(!plan.length) return;
        try {
          const result=await this.collector(s,plan);
          if(this.stopped || !this.plan(s,options).length) return;
          const searches=this.store.config().paused && !options.manual ? [] : this.store.all('searches');
          const current=this.store.get('sources',s.id);
          if(!current?.enabled||paused(current)) return;
          const record={...current,...('cursor' in result?{cursor:result.cursor}:{}),failures:0,nextTry:0,lastSuccess:Date.now(),lastCount:result.jobs.length,error:'',warning:result.warning||''};
          total+=this.store.ingest(result.jobs,record,searches,result.complete).queued;
        }catch(e) {
          if(this.stopped || !this.plan(s,options).length) return;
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
      if(this.stopped) return 'Проверка остановлена.';
      this.store.patchBot({nextScan:Date.now()+this.store.botConfig().interval*60000});
      const note=mailboxPaused?' Сбор почты IMAP приостановлен на время доступа участников.':'';
      return `Проверка завершена. Новых совпадений в очереди: ${total}. Ошибок источников: ${errors}. Подробности: /status${note}`;
    }finally{this.busy=false;}
  }
  async deliverDigest(config, now=new Date()) {
    if(config.deliveryMode==='daily') await this.delivery.run(this.store,()=>now);
  }
  async deliver() {
    if(this.stopped) return;
    const tasks=this.store.recipients().map(async user=>{
      try {
        await this.delivery.run(user);
      } catch {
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
