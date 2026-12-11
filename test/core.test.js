import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalUrl,normalizeJob,matches,phrase,defaultSearch,quietNow } from '../src/core.js';
import { setField,Commands } from '../src/commands.js';
import { Store } from '../src/db.js';
import { parseHtml,parseEmail } from '../src/sources.js';
import { Engine } from '../src/engine.js';
import { Telegram,jobMessage } from '../src/telegram.js';
import { checkUrl } from '../src/net.js';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const job=(n=1,extra={})=>normalizeJob({title:'Senior QA Engineer',url:`https://dev.bg/company/jobads/test-${n}/`,source:'Test',sourceId:1,...extra});
const setup=()=>{const store=new Store(':memory:');store.patch({quiet:'off'});store.put('sources',1,{id:1,type:'devbg',name:'Test',enabled:true});return store;};
test('URL tracking removed, meaningful query preserved',()=>{
 assert.equal(canonicalUrl('https://www.jobs.bg/job.php?job_sid=42&utm_source=test#x'),'https://www.jobs.bg/job.php?job_sid=42');
 assert.equal(canonicalUrl('https://www.linkedin.com/jobs/view/senior-qa-123456?trackingId=a'),'https://www.linkedin.com/jobs/view/123456');
});
test('unsafe link schemes rejected',()=>{assert.throws(()=>canonicalUrl('javascript:alert(1)'));assert.throws(()=>canonicalUrl('https://user:pass@example.com'));});
test('phrase word boundaries and punctuation',()=>{assert.equal(phrase('Aquarium Engineer','QA'),false);assert.equal(phrase('Senior QA Engineer','qa'),true);assert.equal(phrase('C++ QA','C++'),true);});
test('OR keywords, title scope excludes automation titles but not description',()=>{
 assert.ok(matches(job(),defaultSearch));assert.ok(!matches(job(1,{title:'Senior Automation QA Engineer'}),{...defaultSearch,exclude:['Automation']}));
 assert.ok(matches(job(1,{description:'Automation is a plus'}),{...defaultSearch,exclude:['Automation']}));
 assert.ok(!matches(job(1,{description:'Automation is a plus'}),{...defaultSearch,scope:'all',exclude:['Automation']}));
});
test('location unknown policy and word matching',()=>{
 const s={...defaultSearch,locations:['Sofia'],unknown:'reject'};assert.ok(!matches(job(),s));assert.ok(matches(job(1,{location:'Sofia, Bulgaria'}),s));assert.ok(matches(job(),{...s,unknown:'allow'}));
});
test('salary must have matching currency, period and gross/net',()=>{
 const s={...defaultSearch,salaryMin:2800,unknown:'reject'};
 assert.ok(!matches(job(1,{salary:{max:4000,currency:'EUR',period:'month',kind:'gross'}}),s));
 assert.ok(matches(job(1,{salary:{max:3000,currency:'EUR',period:'month',kind:'net'}}),s));
 assert.ok(!matches(job(1,{salary:{max:2500,currency:'EUR',period:'month',kind:'net'}}),s));
 assert.ok(!matches(job(1,{salary:{max:50000,currency:'EUR',period:'year',kind:'net'}}),s));
});
test('mode and level filters',()=>{
 assert.ok(!matches(job(1,{mode:'onsite'}),{...defaultSearch,mode:'remote'}));
 assert.ok(matches(job(),{...defaultSearch,levels:['senior'],unknown:'reject'}));
 assert.ok(!matches(job(),{...defaultSearch,levels:['junior'],unknown:'reject'}));
});
test('quiet hours wrap midnight and use Sofia DST',()=>{
 const c={quiet:'22:00-08:00',timezone:'Europe/Sofia'};
 assert.ok(quietNow(c,new Date('2026-07-01T19:00:00Z')));
 assert.ok(!quietNow(c,new Date('2026-07-01T05:00:00Z')));
 assert.ok(!quietNow(c,new Date('2026-01-01T19:00:00Z')));
 assert.ok(quietNow(c,new Date('2026-01-01T20:00:00Z')));
 assert.ok(!quietNow({...c,quiet:'off'}));
});
test('set validates values and clears list explicitly',()=>{
 assert.throws(()=>setField({...defaultSearch},'salary','2800 EUR month'));
 assert.throws(()=>setField({...defaultSearch},'scope','everything'));
 assert.deepEqual(setField({...defaultSearch},'locations','-').locations,[]);
 assert.equal(setField({...defaultSearch},'salary','2800 EUR month net').salaryMin,2800);
});
test('HTML card parser extracts a fixture, removes duplicate link',()=>{
 const html='<article class="job-list-item"><h2 class="job-title">Senior QA Engineer</h2><a href="/company/jobads/test/">View</a><a href="/company/jobads/test/">View</a></article>';
 const jobs=parseHtml(html,{type:'devbg',url:'https://dev.bg/company/jobs/quality-assurance/',name:'DEV',id:1});
 assert.equal(jobs.length,1);assert.equal(jobs[0].title,'Senior QA Engineer');
});
test('JSON-LD JobPosting and script text parsed without execution',()=>{
 const jobs=parseHtml(`<script type="application/ld+json">${JSON.stringify({'@type':'JobPosting',title:'QA Engineer',url:'https://example.org/jobs/1',description:'<b>API testing</b>',hiringOrganization:{name:'Example'},jobLocationType:'TELECOMMUTE'})}</script>`,{type:'html',url:'https://example.org',selector:'a.job',name:'Example',id:1});
 assert.equal(jobs[0].mode,'remote');assert.equal(jobs[0].description,'API testing');
});
test('email extracts only recognized job URLs, skips unsubscribe and generic labels',()=>{
 const html='<a href="https://www.linkedin.com/jobs/view/123?trk=alert">Senior QA Engineer</a><a href="https://www.linkedin.com/jobs/view/123">View job</a><a href="https://evil.example/">QA Engineer</a><a href="https://www.jobs.bg/job.php?job_sid=44">Manual QA</a>';
 const jobs=parseEmail(html,'',{id:1,name:'Email'});assert.equal(jobs.length,2);assert.equal(jobs[0].url,'https://www.linkedin.com/jobs/view/123');assert.equal(jobs[0].location,'');
});
test('SQLite dedupe survives restart and preserves pending delivery',()=>{
 const dir=mkdtempSync(join(tmpdir(),'jobs-test-')),path=join(dir,'db');let db=new Store(path);
 db.ingest([job()],db.get('sources',1),db.all('searches'));db.close();db=new Store(path);
 assert.equal(db.pending().length,1);db.ingest([job()],db.get('sources',1),db.all('searches'));assert.equal(db.pending().length,1);
 db.delivered(job().id);db.ingest([job()],db.get('sources',1),db.all('searches'));assert.equal(db.pending().length,0);db.close();rmSync(dir,{recursive:true});
});
test('first batch capped, later batch queued; overlaps sent once',()=>{
 const db=setup();db.add('searches',{...defaultSearch,name:'Second'});
 const source=db.get('sources',1);db.ingest(Array.from({length:15},(_,i)=>job(i)),source,db.all('searches'));
 assert.equal(db.stats().pending,10);assert.equal(db.pending()[0].searches.length,2);
 db.ingest([job(30)],db.get('sources',1),db.all('searches'));assert.equal(db.stats().pending,11);db.close();
});
test('failed delivery remains pending and backs off',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));
 await new Engine(db,{send:async()=>{throw Error('offline');}},1).deliver();assert.equal(db.pending().length,1);assert.ok(db.config().nextDelivery>Date.now());db.close();
});
test('successful delivery marked only after success',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));let sent=0;
 await new Engine(db,{send:async()=>{sent++;}},1).deliver();assert.equal(sent,1);assert.equal(db.pending().length,0);db.close();
});
test('paused and quiet delivery do not lose items',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));db.patch({paused:true});
 await new Engine(db,{send:async()=>assert.fail('should not send')},1).deliver();assert.equal(db.pending().length,1);db.close();
});
test('changed filters suppress stale queued match',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));db.put('searches',1,{...defaultSearch,keywords:['DevOps']});
 await new Engine(db,{send:async()=>assert.fail('should not send')},1).deliver();assert.equal(db.pending().length,0);db.close();
});
test('failing source does not prevent other sources; cursor stored atomically',async()=>{
 const db=setup();db.add('sources',{type:'email',name:'Email',enabled:true});
 const engine=new Engine(db,{},1,async s=>{if(s.id===1)throw Error('HTTP 403: источник недоступен');return {jobs:[job(20,{sourceId:2})],cursor:{uid:42,validity:'1'}};});
 await engine.scan();assert.equal(db.get('sources',1).failures,1);assert.equal(db.get('sources',2).cursor.uid,42);assert.equal(db.stats().pending,1);db.close();
});
test('source backoff respected by manual scan',async()=>{
 const db=setup();db.put('sources',1,{...db.get('sources',1),nextTry:Date.now()+100000});
 await new Engine(db,{},1,async()=>assert.fail('should not fetch')).scan();db.close();
});
test('unauthorized Telegram user and group cannot edit settings',async()=>{
 const db=setup(), c=new Commands(db,{send:async()=>assert.fail('no response')},'42',{});
 await c.handle({message:{from:{id:99},chat:{id:99,type:'private'},text:'/pause'}});
 await c.handle({message:{from:{id:42},chat:{id:-1,type:'group'},text:'/pause'}});
 assert.equal(db.config().paused,false);db.close();
});
test('authorized user can create and configure searches through Telegram',async()=>{
 const db=setup(),messages=[],c=new Commands(db,{send:async(_,t)=>messages.push(t)},'42',{});
 const send=text=>c.handle({message:{from:{id:42},chat:{id:42,type:'private'},text}});
 await send('/add My QA | Manual QA, QA Engineer');await send('/set 2 locations Sofia, София');await send('/set 2 salary 2800 EUR month net');
 assert.equal(db.get('searches',2).salaryMin,2800);assert.equal(db.get('searches',2).locations.length,2);assert.equal(messages.length,3);db.close();
});
test('Telegram filter editor saves button choices and replies to the active prompt',async()=>{
 const db=setup(), messages=[];
 const tg={
   call:async()=>{},
   send:async(_,text,markup)=>({message_id:messages.push({text,markup})})
 };
 const commands=new Commands(db,tg,'42',{});
 const from={id:42}, chat={id:42,type:'private'};
 const send=(text,messageId)=>commands.handle({message:{from,chat,text,reply_to_message:{message_id:messageId}}});
 const click=label=>{
   const item=messages.at(-1).markup.inline_keyboard.flat().find(b=>b.text===label);
   assert.ok(item,`Missing button: ${label}`);
   return commands.handle({callback_query:{id:'click',from,message:{chat,message_id:messages.length},data:item.callback_data}});
 };
 try {
   await send('/menu');
   await click('Фильтры');
   await click('1. QA');
   await click('Формат работы');
   await click('Удалённо');
   assert.equal(db.get('searches',1).mode,'remote');

   await click('Минимальная зарплата');
   const promptId=messages.length;
   assert.equal(messages.at(-1).markup.force_reply,true);
   await send('2800 EUR month net',promptId-1);
   assert.equal(db.get('searches',1).salaryMin,0);
   await send('2800',promptId);
   assert.equal(db.get('searches',1).salaryMin,0);
   await send('2800 EUR month net',promptId);
   assert.equal(db.get('searches',1).salaryMin,2800);

   await click('Название');
   const cancelledPromptId=messages.length;
   await send('/cancel');
   await send('Other search',cancelledPromptId);
   assert.equal(db.get('searches',1).name,'QA');
   await send('/filter 1');
   await click('Удалить фильтр');
   assert.equal(db.all('searches').length,0);
 } finally {db.close();}
});
test('manual button bypasses the timer and stopping the last filter discards in-flight results',async()=>{
 const db=setup(),messages=[];
 db.patch({nextScan:Date.now()+60000});
 let finish;
 const sourceResult=new Promise(resolve=>{finish=resolve;});
 let calls=0;
 const tg={call:async()=>{},send:async(_,text)=>{messages.push(text);}};
 const engine=new Engine(db,tg,42,async()=>{calls++;return sourceResult;});
 const commands=new Commands(db,tg,42,engine);
 const click=()=>commands.handle({callback_query:{
   id:'click',data:'scan',from:{id:42},message:{chat:{id:42,type:'private'}}
 }});
 try {
   await engine.tick();
   assert.equal(calls,0);
   await click();
   assert.equal(calls,1);
   await click();
   assert.equal(messages.at(-1),'Поиск уже в процессе, ожидайте результат');
   db.remove('searches',1);
   finish({jobs:[job()]});
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(db.stats().jobs,0);
   db.patch({nextScan:0});
   await engine.tick();
   await click();
   assert.equal(calls,1);
   assert.match(messages.at(-1),/Нет активных фильтров/);
 } finally {db.close();}
});
test('filter wizard supports back, multiselect, skip and cancellation',async()=>{
 const db=setup(),messages=new Map();
 let latest=0;
 const tg={
   send:async(_,text,markup)=>{messages.set(++latest,{text,markup});return {message_id:latest};},
   call:async(method,data)=>{
     if(method==='editMessageText') messages.set(data.message_id,{text:data.text,markup:data.reply_markup});
   }
 };
 const commands=new Commands(db,tg,42,{});
 const from={id:42},chat={id:42,type:'private'};
 const send=text=>commands.handle({message:{chat,from,text}});
 const click=(label,messageId=latest)=>{
   const button=messages.get(messageId).markup.inline_keyboard.flat().find(b=>b.text===label);
   assert.ok(button,`Missing button: ${label}`);
   return commands.handle({callback_query:{
     id:'click',from,message:{chat,message_id:messageId},data:button.callback_data
   }});
 };
 try {
   await send('/add');
   assert.equal(messages.get(latest).text,'Дайте название вашему фильтру.');
   await send('Old name');
   const oldStep=latest;
   await click('Назад');
   await click('Отмена',oldStep);
   await send('European QA');
   await send('QA Engineer, Tester');
   await click('Дальше');
   await click('EU');
   await click('Bulgaria');
   await click('Дальше');
   await click('Remote');
   await click('Hybrid');
   await click('✓ Remote');
   await click('Дальше');
   const search=db.get('searches',2);
   assert.equal(search.name,'European QA');
   assert.deepEqual(search.regions,['eu','bulgaria']);
   assert.deepEqual(search.modes,['hybrid']);
   assert.equal(matches(job(1,{title:'Tester',location:'Berlin',mode:'hybrid'}),search),true);
   assert.equal(matches(job(2,{location:'Sofia',mode:'remote'}),search),false);
   assert.equal(matches(job(3,{location:'New York',mode:'hybrid'}),search),false);
   assert.equal(matches(job(4,{title:'Developer',location:'Sofia',mode:'hybrid'}),search),false);
   assert.equal(matches(job(5,{location:'София',countries:['BG'],mode:'hybrid'}),search),true);

   await send('/add');
   await send('Worldwide jobs');
   await click('Пропустить');
   assert.match(messages.get(latest).text,/Шаг пропущен/);
   await click('Дальше');
   assert.match(messages.get(latest).text,/по всем странам мира/);
   await click('Дальше');
   assert.match(messages.get(latest).text,/Remote, Hybrid, On-site/);
   assert.equal(matches(job(6,{title:'Developer',location:'Tokyo'}),db.get('searches',3)),true);

   await send('/add');
   await click('Отмена');
   assert.match(messages.get(latest).text,/Создание фильтра отменено/);
   assert.equal(db.all('searches').length,3);
 } finally {db.close();}
});
test('vacancy message omits missing fields and displays a known salary',()=>{
 const missing=jobMessage(job(1,{salary:{max:null}}),['QA']);
 assert.doesNotMatch(missing,/Компания:|Локация:|Формат:|Зарплата:/);
 const known=jobMessage(job(2,{company:'Example',location:'Sofia',mode:'hybrid',salary:{max:3000,currency:'EUR',period:'month',kind:'net'}}),['QA']);
 assert.match(known,/Компания: Example\nЛокация: Sofia\nФормат: hybrid\nЗарплата: 3000 EUR \/ month \(net\)/);
});
test('unsafe source host rejected',()=>{assert.throws(()=>checkUrl('http://127.0.0.1'));assert.throws(()=>checkUrl('https://evil.example'));assert.throws(()=>checkUrl('https://dev.bg:8443'));assert.equal(checkUrl('https://dev.bg/').hostname,'dev.bg');});
test('Telegram API failure sanitizes token and respects retry_after',async()=>{
 const tg=new Telegram('123:SECRET',async()=>({json:async()=>({ok:false,error_code:429,description:'SECRET',parameters:{retry_after:99}})}));
 await assert.rejects(tg.send(42,'hello'),e=>e.retryAfter===99&&!e.message.includes('SECRET'));
});
test('ingest rollback prevents skipped email cursor',()=>{
 const db=setup(),s=db.get('sources',1);
 assert.throws(()=>db.ingest([job(1),{id:'broken',title:1n}],{...s,cursor:{uid:42}},db.all('searches')));
 assert.equal(db.stats().jobs,0);assert.equal(db.get('sources',1).cursor,undefined);db.close();
});
test('disabled source during in-flight scan is not ingested',async()=>{
 const db=setup();const e=new Engine(db,{},1,async()=>{db.put('sources',1,{...db.get('sources',1),enabled:false});return {jobs:[job()]};});
 await e.scan();assert.equal(db.stats().jobs,0);db.close();
});
test('scan mutex prevents overlapping source requests',async()=>{
 const db=setup();let unblock;const gate=new Promise(r=>{unblock=r;});let calls=0;
 const e=new Engine(db,{},1,async()=>{calls++;await gate;return {jobs:[]};});
 const run=e.scan();assert.equal(await e.scan(),'Проверка уже идёт.');unblock();await run;assert.equal(calls,1);db.close();
});
test('Telegram long polling aborts promptly for Docker SIGTERM shutdown',async()=>{
 const tg=new Telegram('123:SECRET',(_,options)=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')))));
 const pending=tg.call('getUpdates');tg.abortPolling();
 await assert.rejects(pending,/ошибка сети или таймаут/);
});
