import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/db.js';
import {Engine} from '../src/engine.js';
import {Commands} from '../src/commands.js';
import {AssessmentService} from '../src/ai.js';
import {defaultSearch, evaluate, normalizeJob, phrase} from '../src/core.js';
import {catalog} from '../src/services/catalog.js';

function setup(t,options={}) {
  const store=new Store(':memory:',{owner:'42',...options});
  t.after(()=>store.close());
  store.put('sources',1,{...store.get('sources',1),enabled:true,initialized:true});
  store.patch({quiet:'off',profile:'test profile',ai:true});
  const sent=[];
  const engine=new Engine(store,{async send(to,text){sent.push({to,text});}},undefined,async()=>{});
  return {store,engine,sent,ingest:jobs=>store.ingest(jobs,store.get('sources',1),store.all('searches'),true)};
}
function env(t,name,value) {
  const previous=process.env[name];
  process.env[name]=value;
  t.after(()=>{if(previous===undefined) delete process.env[name]; else process.env[name]=previous;});
}
const job=i=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/'+i,description:'SQL'});
const ok=()=>({ok:true,json:async()=>({message:{content:JSON.stringify({score:85,reason:'Test reason'})}})});

test('ten independent queues keep moving when Ollama never responds, even if fetch ignores abort',async t=>{
  const {store,engine,sent,ingest}=setup(t);
  for(let id=43;id<=51;id++) {
    store.allow(String(id));
    store.forUser(String(id)).configureDelivery({quiet:'off'});
  }
  ingest(Array.from({length:10},(_,i)=>job(i)));
  const signals=[];
  engine.delivery.ai=new AssessmentService({timeoutMs:15,fetcher:async(url,{signal})=>{
    signals.push(signal);
    return new Promise(()=>{});
  }});
  await engine.deliver();
  assert.equal(signals.length,1);
  assert.equal(signals[0].aborted,true);
  assert.equal(sent.length,100);
  assert.equal(store.usage().used,1);
  for(const user of store.recipients()) {
    const messages=sent.filter(m=>m.to===user.userId);
    assert.equal(messages.length,10);
    assert.equal(user.stats().pending,0);
    assert.ok(messages.every(m=>m.text.includes('AI temporarily')===(user.role==='owner')));
  }
});

test('an outstanding AI request can be cancelled on shutdown without consuming the notice',async t=>{
  const {engine,store,sent,ingest}=setup(t);
  ingest([job(1)]);
  const started=Promise.withResolvers();
  engine.delivery.ai=new AssessmentService({fetcher:async (url,{signal})=>{
    started.resolve(signal);
    return new Promise(()=>{});
  }});
  const run=engine.deliver();
  const signal=await started.promise;
  await engine.stop();
  await run;
  assert.ok(signal.aborted);
  assert.equal(sent.length,0);
  assert.equal(store.stats().pending,1);
});

test('one AI call per identical input, successful cache hits cost nothing and retries respect the budget',async t=>{
  const {store}=setup(t,{aiLimit:2});
  const calls=[];
  const ai=new AssessmentService({fetcher:async (url,options)=>{calls.push(options);return ok();}});
  const config=store.config();
  const assess=(item,settings=config)=>ai.assess(item,settings,store);
  const responses=await Promise.all([assess(job(1)),assess(job(1))]);
  assert.equal(responses[0],responses[1]);
  assert.match(responses[0],/85\/100/);
  assert.equal(await assess(job(1)),responses[0]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].redirect,'error');
  await assess(job(1),{...config,profile:'changed'});
  assert.equal(calls.length,2);
  assert.match(await assess(job(2)),/limit/);
  assert.equal(await assess(job(1)),responses[0]);
  assert.deepEqual(store.usage(),{used:2,limit:2});
  store.allow('77');
  assert.equal(await ai.assess(job(1),config,store.forUser('77')),'');
});

test('malformed model responses start a cooldown and a healthy model recovers after five minutes',async t=>{
  const {store}=setup(t);
  let now=Date.now(), calls=0;
  t.mock.method(Date,'now',()=>now);
  const ai=new AssessmentService({fetcher:async()=>++calls===1 ?
    {ok:true,json:async()=>({message:{content:'{"score":101,"reason":"invalid"}'}})} : ok()});
  const assess=()=>ai.assess(job(1),store.config(),store);
  assert.match(await assess(),/unavailable/);
  now+=299999;
  assert.match(await assess(),/unavailable/);
  assert.equal(calls,1);
  now++;
  assert.match(await assess(),/85\/100/);
  assert.equal(ai.retryAt,0);
  assert.equal(calls,2);
});

for (const change of ['profile','job','model','hidden']) {
  test('delivery discards a late assessment after changing '+change,async t=>{
    const {store,engine,sent,ingest}=setup(t);
    const item=job(1);
    ingest([item]);
    const gate=Promise.withResolvers(),started=Promise.withResolvers();
    engine.delivery.ai=new AssessmentService({fetcher:async()=>{started.resolve();return gate.promise;}});
    const delivery=engine.deliver();
    await started.promise;
    if(change==='profile') store.patch({profile:'new profile'});
    if(change==='job') ingest([{...item,description:'Updated'}]);
    if(change==='model') env(t,'OLLAMA_MODEL','other:4b');
    if(change==='hidden') store.setJobAction(item.id,'hidden');
    gate.resolve(ok());
    await delivery;
    if(change==='hidden') assert.equal(sent.length,0);
    else {
      assert.equal(sent.length,1);
      assert.doesNotMatch(sent[0].text,/Test reason|85\/100/);
    }
    assert.equal(store.stats().pending,0);
  });
}

test('remote or credential-bearing model URLs never receive a profile',async t=>{
  const {store}=setup(t);
  let calls=0;
  const ai=new AssessmentService({fetcher:async()=>{calls++;return ok();}});
  env(t,'OLLAMA_URL','https://example.org');
  for(const url of ['https://example.org','http://localhost.example.org','http://secret@localhost','invalid']) {
    process.env.OLLAMA_URL=url;
    assert.match(await ai.assess(job(1),store.config(),store),/OLLAMA_URL/);
  }
  assert.equal(calls,0);
  assert.equal(store.usage().used,0);
  process.env.OLLAMA_URL='http://host.docker.internal:11434';
  assert.match(await ai.assess(job(1),store.config(),store),/85\/100/);
});

test('catalog and AI budgets survive restarts, reactivation and timezone changes and renew at midnight UTC',t=>{
  const dir=mkdtempSync(join(tmpdir(),'pilot-limits-'));
  const open=()=>new Store(join(dir,'jobs.sqlite'),{owner:'42',catalogLimit:2,aiLimit:1});
  let store=open();
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  let now=Date.UTC(2026,11,18,23,59,59);
  t.mock.method(Date,'now',()=>now);
  store.allow('77');
  store.allow('88');
  const read=id=>store.forUser(id).catalog(defaultSearch);
  read('77');read('77');
  assert.equal(store.reserveAssessment(),true);
  store.revoke('77');
  store.allow('77');
  store.close();
  store=open();
  store.forUser('77').patch({timezone:'Asia/Tokyo'});
  assert.throws(()=>read('77'),/00:00 UTC/);
  read('88');read('42');
  assert.equal(store.reserveAssessment(),false);
  assert.deepEqual(store.forUser('88').usage(),{used:1,limit:2});
  now+=1000;
  read('77');
  assert.deepEqual(store.forUser('77').usage(),{used:1,limit:2});
  assert.equal(store.reserveAssessment(),true);
});

test('limits are shown to their owners and zero limits leave ordinary delivery enabled',async t=>{
  const {store,engine,sent,ingest}=setup(t,{catalogLimit:0,aiLimit:0});
  store.allow('77');
  store.forUser('77').configureDelivery({quiet:'off'});
  const commands=new Commands(store,engine.tg,engine);
  const send=(id,text)=>commands.handle({message:{chat:{id,type:'private'},from:{id},text}});
  await send(77,'/find');
  assert.match(sent.at(-1).text,/Daily catalog limit/);
  await send(77,'/notifications');
  assert.match(sent.at(-1).text,/Daily catalog requests: 0\/0/);
  assert.doesNotMatch(sent.at(-1).text,/Daily AI/);
  await send(42,'/status');
  assert.match(sent.at(-1).text,/Daily AI requests: 0\/0/);
  sent.length=0;
  const request=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network call');});
  ingest([job(1)]);
  await engine.deliver();
  assert.equal(request.mock.callCount(),0);
  assert.equal(sent.length,2);
  assert.match(sent.find(m=>m.to==='42').text,/AI limit/);
  assert.doesNotMatch(sent.find(m=>m.to==='77').text,/AI limit/);
});

test('environment settings keep timeouts bounded and reject invalid daily limits',t=>{
  env(t,'AI_TIMEOUT_MS','15000');
  assert.equal(new AssessmentService().timeoutMs,15000);
  process.env.AI_TIMEOUT_MS='3600000';
  assert.equal(new AssessmentService().timeoutMs,5000);
  assert.throws(()=>new Store(':memory:',{owner:'42',aiLimit:-1}),/AI_DAILY_LIMIT/);
  assert.throws(()=>new Store(':memory:',{owner:'42',catalogLimit:2.5}),/CATALOG_DAILY_LIMIT/);
});

test('ranked pagination agrees with a stable full sort for ties and incomplete final pages',()=>{
  const skills=['SQL','Python','API'];
  const search={...defaultSearch,skills};
  const items=Array.from({length:41},(_,i)=>({...job(i),description:skills.slice(0,(i*7)%4).join(' ')}));
  const jobs={*visible(){yield* items;}};
  const ranked=items.map(item=>({...item,evaluation:evaluate(item,search)}))
    .sort((a,b)=>b.evaluation.skills.length-a.evaluation.skills.length);
  for(let page=1;page<=10;page++) {
    const result=catalog(jobs,search,page);
    assert.deepEqual(result.jobs,ranked.slice((page-1)*5,page*5));
    assert.equal(result.hasMore,page*5<ranked.length);
  }
  assert.ok(phrase('C++ | API','c++'));
  assert.ok(!phrase('apiKey','API'));
  assert.ok(phrase('Привет  МИР','привет мир'));
});

test('repeat import skips unchanged jobs but respects salary, location, remote eligibility and reactivation',t=>{
  const {store,ingest}=setup(t);
  const search={...defaultSearch,salaryMin:2000,locations:['Sofia'],remoteFrom:'BG',unknown:'reject'};
  store.put('searches',1,search);
  const good={...job(1),mode:'remote',location:'Sofia',remoteCountries:['BG'],
    salary:{max:2500,currency:'EUR',period:'month',kind:'net'}};
  const originals=[{...good,salary:{...good.salary,max:1000}},
    {...good,id:job(2).id,url:job(2).url,location:'London'},
    {...good,id:job(3).id,url:job(3).url,remoteCountries:['US']},
    {...good,id:job(4).id,url:job(4).url}];
  ingest(originals.slice(0,3));
  assert.equal(ingest(originals.slice(0,3)).queued,0);
  const changed=originals.slice(0,3).map(({id,url})=>({...good,id,url}));
  assert.equal(ingest(changed).queued,3);
  assert.equal(ingest(changed).queued,0);
  store.put('searches',1,{...search,enabled:false});
  ingest(originals.slice(3));
  ingest([]);
  store.put('searches',1,search);
  assert.equal(ingest(originals.slice(3)).queued,1);
});
