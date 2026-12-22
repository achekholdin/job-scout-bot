import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/db.js';
import {openSqliteRepositories} from '../src/repositories/sqlite/index.js';
import {Engine} from '../src/engine.js';
import {Commands} from '../src/commands.js';
import {Telegram} from '../src/telegram.js';
import {normalizeJob} from '../src/core.js';
import {PilotMetrics, metricsReport} from '../src/services/metrics.js';
import {UpdateProcessor} from '../src/services/updates.js';

const vacancy = i=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/'+i});
const message = (update_id,text,id=42)=>({update_id,message:{text,chat:{id,type:'private'},from:{id}}});

function setup(t) {
  const store=new Store(':memory:',{owner:'42'});
  t.after(()=>store.close());
  store.put('sources',1,{...store.get('sources',1),enabled:true,initialized:true});
  store.patch({quiet:'off'});
  const sent=[];
  const tg={async send(to,text){sent.push({to,text});return {message_id:sent.length};},async call(){}};
  const engine=new Engine(store,tg,undefined,async()=>{});
  const commands=new Commands(store,tg,engine);
  const worker=new UpdateProcessor(store,commands,tg,123);
  const step=async()=>{
    worker.pump();
    await Promise.all(worker.running.values());
  };
  return {store,tg,engine,commands,worker,step,sent,
    ingest:jobs=>store.ingest(jobs,store.get('sources',1),store.all('searches'))};
}

test('the last 512 samples determine percentiles, the total covers the entire process',()=>{
  const metrics=new PilotMetrics();
  assert.deepEqual(metrics.snapshot().commands,{count:0,p50:null,p95:null});
  metrics.commands.record(9999999);
  for(let i=1;i<=512;i++) metrics.commands.record(i);
  metrics.commands.record(NaN);
  assert.deepEqual(metrics.snapshot().commands,{count:513,p50:256,p95:487});
  metrics.commands.record(0);
  assert.equal(metrics.snapshot().commands.p50,256);
  metrics.start();
  const timer=metrics.timer;
  metrics.start();
  assert.equal(metrics.timer,timer);
  assert.equal(timer.hasRef(),false);
  metrics.stop();
  assert.equal(metrics.timer,null);
});

test('SQLite measures outer writes once, including rolled back work and member transactions',t=>{
  const metrics = new PilotMetrics();
  const repos = openSqliteRepositories(':memory:',{owner:'42'},metrics);
  t.after(()=>repos.close());
  repos.transaction(()=>{
    repos.users.allow('43');
    repos.transaction(()=>{});
  });
  assert.throws(()=>repos.member('43').transaction(()=>{ throw Error('abort'); }),/abort/);
  const data = metrics.snapshot();
  for (const timing of [data.writeWait,data.writeDuration]) {
    assert.equal(timing.count,2);
    assert.ok(timing.p50>=0 && timing.p95>=timing.p50);
  }
  assert.equal(data.writeStartErrors,0);
});

test('metrics exclude their own request and do not expose personal data or grant members access',async t=>{
  const {store,worker,step,commands,sent,ingest}=setup(t);
  const id=710928315;
  store.allow(String(id));
  const member=store.forUser(String(id));
  member.configureDelivery({deliveryMode:'daily'});
  store.patch({profile:'confidential profile'});
  ingest([vacancy('ConfidentialJob')]);
  store.patch({paused:true});
  worker.receive([message(1,'/metrics'),message(2,'/searches confidential query',id)]);
  await step();
  await step();
  const report=sent.find(m=>m.to==='42').text;
  assert.match(report,/Мониторинг/);
  assert.match(report,/Команды и ответы — 1/);
  assert.match(report,/Вакансии — 2/);
  assert.match(report,/На паузе — 1.*подборках — 1/);
  assert.match(report,/Начало записи SQLite — .*всего/);
  assert.match(report,/Транзакции SQLite — .*всего/);
  assert.doesNotMatch(report,/confidential|710928315|example\.org/i);
  assert.ok(report.length<4000);
  assert.equal(member.queueSnapshot,undefined);
  assert.equal(member.metrics,undefined);
  await commands.handle(message(3,'/metrics',id));
  assert.match(sent.at(-1).text,/недоступна/);
  await commands.handle({callback_query:{data:'metrics',id:'x',from:{id},message:{chat:{type:'private',id}}}});
  assert.doesNotMatch(sent.at(-1).text,/Мониторинг|SQLite/);
});

test('pilot counts distinct active chats, forgets revoked access and separates paused subscriptions',async t=>{
  const {store,worker,step,ingest,engine}=setup(t);
  const audience=()=>store.queueSnapshot('123').audience;
  store.allow('77');
  store.allow('88');
  const member=store.forUser('77');
  member.configureDelivery({quiet:'off'});
  worker.receive([message(1,'/version',77),message(2,'/version',77),message(3,'/version',88)]);
  for(let i=0;i<4;i++) await step();
  ingest([vacancy(1),vacancy(2)]);
  await engine.deliver();
  member.patch({paused:true});
  assert.deepEqual(audience(),{registered:3,subscribed:2,unpaused:1,answered:2,notified:2,both:1});
  store.revoke('77');
  assert.deepEqual(audience(),{registered:2,subscribed:1,unpaused:1,answered:1,notified:1,both:0});
  store.allow('77');
  store.forUser('77').configureDelivery({quiet:'off'});
  assert.deepEqual(audience(),{registered:3,subscribed:2,unpaused:2,answered:1,notified:1,both:0});
});

test('only the final confirmed part of a command measures latency, including retry time',async t=>{
  const {store,tg,worker,step}=setup(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  let attempts=0;
  tg.send=async()=>{
    if (++attempts===2) throw Object.assign(Error(),{status:429,retryAfter:20});
    return {message_id:attempts};
  };
  const input=message(7,'/filter 1 exclude');
  worker.receive([input]);
  await step();
  now+=200;
  await step();
  await step();
  assert.equal(store.metrics.commands.count,0);
  assert.equal(store.metrics.commandErrors,1);
  assert.equal(store.queueSnapshot('123').commands[0].n,1);
  assert.deepEqual(store.queueSnapshot('456').commands,[]);
  now+=20000;
  worker.receive([input]);
  await step();
  assert.deepEqual(store.metrics.snapshot().commands,{count:1,p50:20200,p95:20200});
  assert.deepEqual(store.queueSnapshot('123').commands,[]);
});

test('queue ages are personal and instant and daily counters measure individual jobs',async t=>{
  const {store,engine,commands,ingest,sent}=setup(t);
  let now=Date.UTC(2026,0,1,10);
  t.mock.method(Date,'now',()=>now);
  store.allow('77');
  const member=store.forUser('77');
  member.configureDelivery({quiet:'off',timezone:'UTC',deliveryMode:'daily'});
  ingest([vacancy(1)]);
  now+=60000;
  ingest([vacancy(2)]);
  now+=60000;
  await commands.handle(message(1,'/notifications',77));
  assert.match(sent.at(-1).text,/ждёт 2 мин/);
  await engine.delivery.run(store);
  assert.deepEqual(store.metrics.snapshot().instant,{count:2,p50:60000,p95:120000});
  assert.equal(store.oldestPending(),null);
  assert.equal(store.queueSnapshot('123').notices.length,1);
  now+=60000;
  await engine.delivery.run(member,()=>new Date(now));
  assert.deepEqual(store.metrics.snapshot().daily,{count:2,p50:120000,p95:180000});
  assert.equal(sent.filter(m=>m.text.includes('Ежедневная подборка')).length,1);
  assert.equal(member.oldestPending(),null);
  assert.deepEqual(store.queueSnapshot('123').notices,[]);
});

test('unknown delivery outcomes are not recorded as successful confirmations',async t=>{
  const {store,tg,engine,ingest}=setup(t);
  ingest([vacancy(1)]);
  tg.send=async()=>{throw Object.assign(Error('confidential'),{uncertain:true});};
  await engine.deliver();
  assert.equal(store.metrics.deliveryErrors,1);
  assert.equal(store.metrics.instant.count,0);
  assert.equal(store.queueSnapshot('123').audience.notified,0);
  assert.deepEqual(store.queueSnapshot('123').notices,[]);
  assert.equal(store.uncertainCount(),1);
});

test('source counters distinguish incomplete results, warnings, failures and active scans',async t=>{
  const {store}=setup(t);
  store.add('sources',{type:'ashby',board:'demo',enabled:true});
  const gate=Promise.withResolvers();
  const engine=new Engine(store,{},async source=>{
    if(source.type==='ashby') throw Object.assign(Error('HTTP 429'),{status:429});
    return gate.promise;
  });
  const task=engine.scan();
  assert.ok(store.metrics.snapshot().scanning>=0);
  assert.match(await engine.scan(),/уже идёт/);
  gate.resolve({jobs:[],complete:false,warning:'incomplete'});
  await task;
  const data=store.metrics.snapshot();
  assert.equal(data.scanning,null);
  assert.equal(data.scans.count,1);
  assert.deepEqual(data.source,{success:1,partial:1,warnings:1,errors:1,limited:1});
  assert.match(metricsReport(data,store.queueSnapshot('123')),/1\/2 \(50%\)/);
});

test('Telegram counts errors and 429 once per API call, excluding normal polling shutdown',async()=>{
  const metrics=new PilotMetrics();
  const tg=new Telegram('fake',async url=>{
    if(url.endsWith('getUpdates')) return new Promise((_,reject)=>{
      tg.pollController.signal.addEventListener('abort',()=>reject(Error('aborted')));
    });
    return {json:async()=>url.endsWith('sendMessage')?{ok:false,error_code:429}:{ok:true,result:true}};
  },metrics);
  await tg.call('getMe');
  await assert.rejects(tg.send('42','test'),/429/);
  const poll=tg.call('getUpdates');
  tg.abortPolling();
  await assert.rejects(poll);
  assert.deepEqual(metrics.snapshot().telegram,{calls:2,errors:1,limited:1});
});

test('AI timing counts only model attempts, excluding cache hits and cooldown',async t=>{
  const {store,engine}=setup(t);
  const ai=engine.delivery.ai;
  ai.fetcher=async()=>({ok:true,json:async()=>({message:{content:'{"score":90,"reason":"ok"}'}})});
  const config={ai:true,profile:'private'};
  await ai.assess(vacancy(1),config,store);
  await ai.assess(vacancy(1),config,store);
  ai.fetcher=async()=>{throw Error('offline');};
  await ai.assess(vacancy(2),config,store);
  await ai.assess(vacancy(3),config,store);
  const data=store.metrics.snapshot();
  assert.equal(data.ai.count,2);
  assert.equal(data.aiErrors,1);
  assert.equal(data.aiCached,1);
  assert.doesNotMatch(JSON.stringify(data),/private|offline|example\.org/);
});

test('backlog and SQLite size survive restart, while timing samples reset',t=>{
  const dir=mkdtempSync(join(tmpdir(),'scout-metrics-'));
  const open=()=>new Store(join(dir,'jobs.sqlite'),{owner:'42'});
  let store=open();
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.ingest([vacancy(3)],store.get('sources',1),store.all('searches'));
  store.metrics.commands.record(400);
  const before=store.queueSnapshot('123');
  assert.ok(before.bytes>0);
  assert.ok(before.wal>0);
  assert.equal(before.notices[0].n,1);
  store.close();
  store=open();
  assert.equal(store.metrics.commands.count,0);
  assert.deepEqual(store.queueSnapshot('123').notices,before.notices);
});
