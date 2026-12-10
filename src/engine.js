import { collect } from './sources.js';
import { matches,quietNow,sleep } from './core.js';
import { assess } from './ai.js';
import { jobMessage } from './telegram.js';
export class Engine {
  constructor(store,tg,owner,collector=collect) {Object.assign(this,{store,tg,owner,collector});this.busy=false;this.sending=false;}
  hasActiveSearches() {
    return this.store.all('searches').some(search=>search.enabled);
  }
  async scan() {
    if(this.busy) return 'Проверка уже идёт.';
    if(!this.hasActiveSearches()) return 'Нет активных фильтров. Добавьте или включите поиск.';
    this.busy=true;let total=0, errors=0;
    try {
      for(const s of this.store.all('sources').filter(s=>s.enabled)) {
        if(!this.hasActiveSearches()) break;
        if((s.nextTry||0)>Date.now()) continue;
        try {
          const result=await this.collector(s);
          const searches=this.store.all('searches');
          if(!searches.some(search=>search.enabled)) break;
          const current=this.store.get('sources',s.id);
          if(!current?.enabled) continue;
          const record={...current,...('cursor' in result?{cursor:result.cursor}:{}),failures:0,nextTry:0,lastSuccess:Date.now(),lastCount:result.jobs.length,error:'',warning:result.warning||''};
          total+=this.store.ingest(result.jobs,record,searches).queued;
        }catch(e) {
          if(!this.hasActiveSearches()) break;
          errors++;const current=this.store.get('sources',s.id);if(!current) continue;
          const failures=(current.failures||0)+1;
          this.store.put('sources',s.id,{...current,failures,error:safeError(e),nextTry:Date.now()+Math.min(1440,30*2**Math.min(failures-1,6))*60000});
        }
      }
      this.store.patch({nextScan:Date.now()+this.store.config().interval*60000});
      return `Проверка завершена. Новых совпадений в очереди: ${total}. Ошибок источников: ${errors}. Подробности: /status`;
    }finally{this.busy=false;}
  }
  async deliver() {
    const config=this.store.config();
    if(this.sending||config.paused||quietNow(config)||Date.now()<config.nextDelivery) return;
    this.sending=true;
    try {
      // Source errors are announced at most once a day and respect quiet hours.
      const failed=this.store.all('sources').find(s=>s.enabled&&s.error&&Date.now()-(s.lastAlert||0)>86400000);
      if(failed) {
        try {
          await this.tg.send(this.owner,`⚠️ Источник ${failed.name}: ${failed.error}\nЭто ошибка проверки, а не отсутствие вакансий. Подробности: /status`);
          const current=this.store.get('sources',failed.id);
          if(current)this.store.put('sources',failed.id,{...current,lastAlert:Date.now()});
          await sleep(1100);
        } catch(e) {this.store.patch({nextDelivery:Date.now()+Math.max(60,e.retryAfter||0)*1000});return;}
      }
      for(const j of this.store.pending()) {
        let c=this.store.config(); if(c.paused||quietNow(c)) break;
        const source=this.store.get('sources',j.sourceId);
        const hits=this.store.all('searches').filter(s=>matches(j,s)).map(s=>s.name);
        if(!source?.enabled||!hits.length) {this.store.suppress(j.id);continue;}
        const ai=await assess(j,c);
        // Settings can change while the optional model is running.
        c=this.store.config();if(c.paused||quietNow(c)) break;
        const currentHits=this.store.all('searches').filter(s=>matches(j,s)).map(s=>s.name);
        if(!this.store.get('sources',j.sourceId)?.enabled||!currentHits.length){this.store.suppress(j.id);continue;}
        try {
          await this.tg.send(this.owner,jobMessage(j,currentHits,c.ai?ai:''));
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
    if(!c.paused&&Date.now()>=c.nextScan&&this.hasActiveSearches()) await this.scan();
    await this.deliver();
  }
}
export function safeError(e) {
  // Never log raw network errors, URLs containing credentials, or email contents.
  const msg=String(e?.message||'');
  if(/^(HTTP \d|robots\.txt|Не удалось проверить|0 распознанных|IMAP_\w+ не задан|Неожиданный формат|Слишком много|Письмо более|Ответ источника|Хост не разрешён|Непубличный)/.test(msg)) return msg.slice(0,180);
  return 'Ошибка подключения, авторизации или формата. Проверьте настройки источника.';
}
