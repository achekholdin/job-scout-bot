import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/db.js';
import {Engine} from '../src/engine.js';
import {Commands} from '../src/commands.js';
import {normalizeJob} from '../src/core.js';
import {collect} from '../src/sources.js';
import {HostLimits} from '../src/services/request-policy.js';

const workday={type:'workday',url:'https://demo.example.org/Careers',name:'Demo'};
const search=(...keywords)=>({enabled:true,keywords});
const vacancy=n=>normalizeJob({title:'QA Engineer '+n,url:'https://example.org/jobs/'+n});
const setup=(t,path=':memory:')=>{
  const store=new Store(path,{owner:'42'});
  t.after(()=>store.close());
  return store;
};
const command=(bot,text)=>bot.handle({message:{chat:{id:42,type:'private'},from:{id:42},text}});

function workdayFixture(calls) {
  return async (url,bytes,hosts,{offset,searchText})=>{
    calls.push({offset,searchText});
    const total=searchText ? 1 : 1200;
    return JSON.stringify({total,jobPostings:Array.from({length:Math.min(20,total-offset)},(_,i)=>({
      externalPath:'/job/'+(searchText||offset+i),title:'Engineer '+(searchText||offset+i),
    }))});
  };
}

test('12 and 13 distinct phrases keep targeted queries, and overlapping filters share one query',async()=>{
  for(const n of [12,13]) {
    const calls=[];
    const terms=Array.from({length:n},(_,i)=>'Role'+i);
    const result=await collect(workday,workdayFixture(calls),undefined,[search(...terms),search('role0',' Role1 ')]);
    assert.deepEqual(calls.map(x=>x.searchText),terms);
    assert.equal(result.jobs.length,n);
    assert.equal(result.complete,false);
    assert.doesNotMatch(JSON.stringify(result.cursor),/Role/);
  }
});

test('a broad search does not crowd out a narrow one, even across a 1200-job board',async()=>{
  const calls=[];
  const searches=[search(),search('Rare')];
  const first=await collect(workday,workdayFixture(calls),undefined,searches);
  assert.equal(calls.length,50);
  assert.equal(first.jobs.length,981);
  assert.ok(first.jobs.some(j=>j.title==='Engineer Rare'));
  assert.equal(first.complete,false);
  assert.match(first.warning,/limit/);
  const next=await collect({...workday,cursor:first.cursor},workdayFixture(calls),undefined,searches);
  assert.equal(calls[50].offset,980);
  assert.equal(new Set([...first.jobs,...next.jobs].map(job=>job.id)).size,1201);
  assert.equal(next.complete,false);
  assert.equal(next.warning,undefined);
});

test('a 100-term plan rotates after 50 requests and drops obsolete cursor entries',async()=>{
  const calls=[];
  const terms=Array.from({length:100},(_,i)=>'Role'+i);
  const read=workdayFixture(calls);
  const a=await collect(workday,read,undefined,[search(...terms)]);
  assert.equal(calls.length,50);
  const b=await collect({...workday,cursor:a.cursor},read,undefined,[search(...terms)]);
  assert.deepEqual(calls.map(x=>x.searchText),terms);
  const c=await collect({...workday,cursor:b.cursor},read,undefined,[search('New')]);
  assert.equal(Object.keys(c.cursor.queries).length,1);
  assert.equal(calls.at(-1).searchText,'New');
});

test('a truncated, repeating or changing Workday snapshot never retires old jobs',async t=>{
  const store=setup(t);
  const id=store.add('sources',{...workday,enabled:true});
  const old=vacancy('old');
  store.ingest([old],store.get('sources',id),[],true);
  for (const kind of ['short','repeat','change']) {
    const read=async (url,size,hosts,params)=>{
      const offset=kind==='repeat' ? 0 : params.offset;
      const total=kind==='change' && offset ? 39 : 40;
      return JSON.stringify({total,jobPostings:Array.from({length:kind==='short'?2:Math.min(20,total-offset)},
        (_,i)=>({externalPath:'/job/'+(offset+i),title:'Engineer'}))});
    };
    const result=await collect(workday,read);
    assert.equal(result.complete,false);
    assert.match(result.warning,/Partial/);
    store.ingest(result.jobs,store.get('sources',id),[],result.complete);
    assert.equal(store.getJob(old.id).active,true);
  }
  const full=await collect(workday,async()=>JSON.stringify({total:0,jobPostings:[]}));
  assert.equal(full.complete,true);
  store.ingest([],store.get('sources',id),[],full.complete);
  assert.equal(store.getJob(old.id).active,false);
});

test('manual boards and built-in boards share identity, but EU Lever is distinct',async t=>{
  const store=setup(t);
  const board={type:'ashby',board:'clickhouse'};
  store.installCompanySources([{source:board,name:'ClickHouse'},{source:{...board,region:'global'},name:'Duplicate'}]);
  let requests=0;
  const messages=[];
  const bot=new Commands(store,{send:async (_,text)=>messages.push(text)},
    {collector:async()=>{requests++;return {jobs:[]};}});
  await command(bot,'/source https://jobs.ashbyhq.com/ClickHouse');
  assert.match(messages.at(-1),/already added/);
  assert.equal(requests,0);
  assert.equal(store.all('sources').length,2);
  assert.throws(()=>store.add('sources',{...board,region:'global'}),/already added/);
  await command(bot,'/source lever demo');
  await command(bot,'/source lever demo eu');
  assert.equal(store.all('sources').length,4);
});

test('legacy aliases share a single collection and retain separate publication histories',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'scout-aliases-'));
  const path=join(dir,'jobs.sqlite');
  const store=setup(t,path);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const id=store.add('sources',{type:'ashby',name:'First',board:'demo',enabled:true});
  const db=new DatabaseSync(path);
  try {
    db.prepare('INSERT INTO sources(id,data) VALUES(?,?)').run(8,
      JSON.stringify({type:'ashby',name:'Second',board:'Demo',region:'global'}));
    db.exec("INSERT INTO source_subscriptions VALUES('42',8,1)");
  } finally {db.close();}
  let calls=0;
  const engine=new Engine(store,{},async()=>{calls++;return {jobs:[vacancy(1)],complete:true};});
  await engine.scan();
  assert.equal(calls,1);
  assert.equal(store.week(id).received,1);
  assert.equal(store.week(8).received,1);
  assert.equal(store.stats().pending,1);
  store.remove('sources',id);
  assert.equal(store.getJob(vacancy(1).id).sourceId,8);
});

test('URL validation imports once and rolls back both board and jobs if import fails',async t=>{
  const store=setup(t);
  let calls=0;
  const engine=new Engine(store,{},async()=>{calls++;return {jobs:[vacancy(2)],complete:true};});
  const bot=new Commands(store,{send:async()=>{}},engine);
  await command(bot,'/source https://jobs.ashbyhq.com/First');
  assert.equal(store.stats().jobs,1);
  assert.equal(store.stats().pending,1);
  assert.equal(store.week(2).received,1);
  await engine.scan();
  assert.equal(calls,1);
  assert.throws(()=>store.importBoard({type:'ashby',board:'Bad',enabled:true},
    {jobs:[vacancy(3),{...vacancy(4),email:true}]}),/private source/);
  assert.equal(store.all('sources').length,2);
  assert.equal(store.stats().jobs,1);
});

test('changing Adzuna pages in flight discards old cursors, results and failure backoff',async t=>{
  const store=setup(t);
  const id=store.add('sources',{type:'adzuna',market:'gb',query:'QA',enabled:true,pages:1,cursor:{page:1}});
  for(const fail of [false,true]) {
    const gate=Promise.withResolvers();
    const engine=new Engine(store,{},()=>gate.promise);
    const bot=new Commands(store,{send:async()=>{}},engine);
    const scan=engine.scan();
    await command(bot,'/source pages '+id+(fail?' 3':' 2'));
    if(fail) gate.reject(Error('old source failed'));
    else gate.resolve({jobs:[vacancy(5)],cursor:{page:8}});
    await scan;
    assert.equal(store.get('sources',id).cursor,null);
    assert.equal(store.week(id).scans,0);
    assert.equal(store.stats().jobs,0);
  }
});

test('coalescing respects POST bodies, request lifetime and private sources',async()=>{
  const calls=[];
  const reader=workdayFixture(calls);
  const run=(term,source=workday)=>collect(source,reader,undefined,[search(term)]);
  await Promise.all([run('QA'),run('QA'),run('Other')]);
  assert.equal(calls.length,2);
  await run('QA');
  assert.equal(calls.length,3);
  await Promise.all([run('QA',{...workday,private:true}),run('QA',{...workday,private:true})]);
  assert.equal(calls.length,5);
});

test('host pacing and retry-after dates do not slow unrelated hosts',async t=>{
  let now=Date.UTC(2026,1,1);
  t.mock.method(Date,'now',()=>now);
  const waits=[];
  const limits=new HostLimits(async ms=>{waits.push(ms);now+=ms;});
  await limits.take('a');
  await limits.take('b');
  await limits.take('a');
  assert.deepEqual(waits,[250]);
  const until=limits.defer('a','120');
  assert.equal(until,now+120000);
  await assert.rejects(limits.take('a'),e=>e.retryAt===until);
  await limits.take('b');
  now=until;
  await limits.take('a');
  const date=new Date(now+300000).toUTCString();
  assert.equal(limits.defer('a',date),Date.parse(date));
});

test('a changing total on a resumed SmartRecruiters board starts the next scan from zero',async()=>{
  const source={type:'smartrecruiters',board:'Demo'};
  const offsets=[];
  let total=101;
  const read=async raw=>{
    const offset=Number(new URL(raw).searchParams.get('offset'));
    offsets.push(offset);
    return JSON.stringify({totalFound:total,content:offset<total?[{id:String(offset+1),name:'QA Engineer'}]:[]});
  };
  const first=await collect(source,read);
  assert.equal(first.complete,false);
  assert.equal(offsets.length,100);
  total=1;
  const resumed=await collect({...source,cursor:first.cursor},read);
  assert.equal(resumed.complete,false);
  assert.match(resumed.warning,/Partial/);
  const fresh=await collect({...source,cursor:resumed.cursor},read);
  assert.equal(fresh.complete,true);
  assert.deepEqual(offsets.slice(-2),[100,0]);
});

test('a manual scan observes the cooldown, saves coverage, and resumes the pending Workday page',async t=>{
  const store=setup(t);
  const calls=[];
  const id=store.add('sources',{...workday,enabled:true});
  store.put('searches',1,{...store.get('searches',1),keywords:['Rare']});
  store.add('searches',{...store.get('searches',1),keywords:[]});
  const engine=new Engine(store,{},(source,plan)=>collect(source,workdayFixture(calls),undefined,plan));
  await engine.scan({manual:true});
  const after=store.botConfig().manualAfter;
  assert.match(await engine.scan({manual:true}),/minute/);
  assert.equal(calls.length,50);
  const messages=[];
  const bot=new Commands(store,{send:async (_,text)=>messages.push(text)},engine);
  await command(bot,'/coverage');
  assert.match(messages[0],/scan: 1\/2/);
  assert.doesNotMatch(messages[0],/Rare/);
  t.mock.method(Date,'now',()=>after);
  await engine.scan({manual:true});
  assert.equal(calls[50].offset,980);
  assert.equal(store.week(id).scans,2);
  assert.equal(store.stats().jobs,1201);
});

test('a disable and re-enable while loading invalidates the response even if the final settings match',async t=>{
  const store=setup(t);
  const id=store.add('sources',{type:'ashby',board:'test',enabled:true});
  const gate=Promise.withResolvers();
  const engine=new Engine(store,{},()=>gate.promise);
  const scan=engine.scan();
  for (const enabled of [false,true]) store.put('sources',id,{...store.get('sources',id),enabled});
  gate.resolve({jobs:[vacancy(6)],complete:true});
  await scan;
  assert.equal(store.stats().jobs,0);
  assert.equal(store.week(id).scans,0);
});
