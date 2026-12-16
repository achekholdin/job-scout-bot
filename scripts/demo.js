// Offline demonstration. No tokens, external services or persistent files.
import { Store } from '../src/db.js';
import { Engine } from '../src/engine.js';
import { normalizeJob } from '../src/core.js';
const db=new Store(':memory:',{owner:'42'});db.patch({quiet:'off'});
db.put('sources',1,{id:1,name:'DEMO — синтетические данные',type:'devbg',enabled:true});
const jobs=[normalizeJob({title:'Senior QA Engineer — DEMO',url:'https://example.com/jobs/qa-1',company:'Example Company (вымышленная)',location:'Sofia',mode:'hybrid',description:'Синтетическая вакансия для проверки.',source:'DEMO',sourceId:1})];
const engine=new Engine(db,{send:async(_,text)=>console.log('\n'+text)},async()=>({jobs}));
console.log(await engine.scan());await engine.deliver();
console.log('\nПовторная проверка:');console.log(await engine.scan());
console.log('Осталось уведомлений:',db.stats().pending,'(ожидается 0)');db.close();
