import { mkdirSync,openSync,writeFileSync,readFileSync,unlinkSync,closeSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { hostname } from 'node:os';
import { Store } from './db.js';
import { Telegram } from './telegram.js';
import { Engine } from './engine.js';
import { Commands } from './commands.js';
import { sleep } from './core.js';
const token=process.env.TELEGRAM_BOT_TOKEN,owner=process.env.TELEGRAM_OWNER_ID;
if(!/^\d+:[\w-]+$/.test(token||'')||!/^\d+$/.test(owner||'')) {console.error('Заполните TELEGRAM_BOT_TOKEN и TELEGRAM_OWNER_ID в .env. Выполните npm run setup.');process.exit(1);}
const dir=resolve(process.env.DATA_DIR||'./data');mkdirSync(dir,{recursive:true,mode:0o700});
const lock=join(dir,'bot.lock');
try {
  if((()=>{try {return !!readFileSync(lock);}catch{return false;}})()) {
    const old=JSON.parse(readFileSync(lock,'utf8'));
    if(old.host!==hostname()) throw Error('Lock from another host');
    let alive=true;try{process.kill(old.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
    if(alive)throw Error('Already running');unlinkSync(lock);
  }
  const fd=openSync(lock,'wx',0o600);writeFileSync(fd,JSON.stringify({pid:process.pid,host:hostname()}));closeSync(fd);
}catch {console.error('В data уже есть bot.lock. Остановите другую копию бота. Если она точно не работает, удалите устаревший bot.lock.');process.exit(1);}
process.on('exit',()=>{try{unlinkSync(lock);}catch{}});
const store=new Store(join(dir,'jobs.sqlite'),process.env.TIMEZONE||'Europe/Sofia');
const tg=new Telegram(token), engine=new Engine(store,tg,owner), commands=new Commands(store,tg,owner,engine);
let stopped=false,ticking=false;
const stop=()=>{stopped=true;tg.abortPolling();};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
try {
  if((await tg.call('getWebhookInfo')).url) throw Error('WEBHOOK_EXISTS');
  await tg.call('getMe');
  await tg.call('setMyCommands',{commands:[{command:'menu',description:'Настройки и поиски'},{command:'status',description:'Состояние источников'},{command:'scan',description:'Проверить вакансии'},{command:'help',description:'Все команды'}]});
  await tg.send(owner,'Бот запущен. Настройки: /menu. Диагностика: /status');
  console.log('Job Scout запущен. Для остановки Ctrl+C.');
  const timer=setInterval(async()=>{
    if(ticking||stopped)return;ticking=true;
    try{await engine.tick();}catch{console.error('Ошибка цикла; повтор на следующем тике.');}finally{ticking=false;}
  },15000);
  while(!stopped) {
    try {
      const updates=await tg.call('getUpdates',{offset:store.config().offset,timeout:25,allowed_updates:['message','callback_query']});
      for(const update of updates) {
        if(stopped)break;
        await commands.handle(update);
        store.patch({offset:update.update_id+1});
      }
    } catch(e) {if(stopped)break;console.error(e.message.startsWith('Telegram')?e.message:'Ошибка обработки команды');await sleep(Math.max(3000,(e.retryAfter||0)*1000));}
  }
  clearInterval(timer);
  // Exit promptly after stopping polling; SQLite commits are synchronous and atomic.
  store.close();process.exit(0);
}catch(e){console.error(e.message==='WEBHOOK_EXISTS'?'У бота установлен webhook. Используйте отдельного бота через BotFather.':e.message.startsWith('Telegram')?e.message:'Не удалось запустить бота: проверьте настройки.');store.close();process.exit(1);}
