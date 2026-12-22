import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../src/db.js';
import {Commands} from '../src/commands.js';
import {Engine} from '../src/engine.js';
import {Telegram} from '../src/telegram.js';
import {normalizeJob} from '../src/core.js';

const noWait = async () => {};
const job = n => normalizeJob({title:'QA Engineer '+n,url:'https://example.org/jobs/'+n});
const jobs = count => Array.from({length:count}, (_,i)=>job(i));

function setup(t) {
  const store = new Store(':memory:',{owner:'42'});
  t.after(()=>store.close());
  for (const source of store.all('sources')) {
    store.put('sources',source.id,{...source,enabled:source.id===1,initialized:true});
  }
  store.patch({quiet:'off'});
  store.allow('77');
  const member = store.forUser('77');
  member.patch({quiet:'off'});
  const messages = [];
  const tg = {async send(to,text) {messages.push({to,text});}};
  const engine = new Engine(store,tg,undefined,noWait);
  const commands = new Commands(store,tg,engine);
  return {
    store,member,messages,tg,engine,
    command:text=>commands.handle({message:{chat:{id:77,type:'private'},from:{id:77},text}}),
    ingest:items=>store.ingest(items,store.get('sources',1),store.all('searches')),
  };
}

test('existing members opt in once and get at most ten public matches, then new jobs',async t=>{
  const {store,member,command,messages,ingest,engine}=setup(t);
  ingest(jobs(15));
  const privateId=store.add('sources',{type:'html',enabled:true});
  store.ingest([job('secret')],store.get('sources',privateId),[]);
  store.patch({paused:true});
  await engine.deliver();
  assert.equal(messages.length,0);
  assert.equal(member.stats().pending,0);
  const first=member.catalog(member.all('searches')[0]).jobs[0];
  member.setJobAction(first.id,'applied');
  await command('/notifications');
  assert.match(messages.at(-1).text,/off/);
  await command('/resume');
  assert.equal(member.stats().pending,10);
  assert.ok(member.pending().every(item=>item.id!==first.id));
  await command('/delivery instant');
  assert.equal(member.stats().pending,10);
  messages.length=0;
  await engine.deliver();
  ingest(jobs(16));
  await engine.deliver();
  assert.equal(messages.length,11);
  assert.ok(messages.every(m=>m.to==='77' && !m.text.includes('secret')));
  assert.match(messages.at(-1).text,/jobs\/15/);
});

test('one public collection feeds personal filters and private sources see only owner queries',async t=>{
  const {store,member,tg,messages}=setup(t);
  const ownerSearch=store.all('searches')[0];
  for (const name of ['MyFilter1','MyFilter2']) store.add('searches',{...ownerSearch,name});
  const search=member.all('searches')[0];
  member.put('searches',search.id,{...search,name:'Personal',keywords:['Engineer']});
  member.configureDelivery({});
  const privateId=store.add('sources',{type:'html',url:'https://example.org/private',enabled:true});
  const calls=[];
  const engine=new Engine(store,tg,async (source,plan)=>{
    calls.push({source,plan});
    return {jobs:[source.private ? {...job(1),title:'QA Engineer secret'} : job(1)]};
  },noWait);
  await engine.scan();
  assert.equal(calls.length,2);
  const publicPlan=calls.find(c=>c.source.id===1).plan;
  assert.ok(publicPlan.some(s=>s.keywords[0]==='Engineer'));
  assert.ok(publicPlan.every(s=>!('name' in s || 'profile' in s || 'userId' in s)));
  assert.ok(!calls.find(c=>c.source.id===privateId).plan.some(s=>s.keywords[0]==='Engineer'));
  assert.deepEqual(member.pending()[0].searchIds,[search.id]);
  assert.equal(store.pending().find(j=>j.id===job(1).id).searchIds.length,3);
  await engine.deliver();
  assert.equal(messages.filter(m=>m.to==='42').length,2);
  assert.equal(messages.filter(m=>m.to==='77').length,1);
  assert.match(messages.find(m=>m.to==='42').text,/QA, MyFilter1, MyFilter2/);
  const personal=messages.find(m=>m.to==='77').text;
  assert.match(personal,/Personal/);
  assert.doesNotMatch(personal,/secret|MyFilter/);
});

test('shared filters keep local order and labels when a second job changes matching criteria',t=>{
  const {store,member,ingest}=setup(t);
  member.configureDelivery({});
  const common = store.all('searches')[0];
  const personal = member.all('searches')[0];
  member.put('searches',personal.id,{...personal,name:'Member only'});
  const narrow = member.add('searches',{...personal,name:'Automation',keywords:['Automation']});
  const duplicate = member.add('searches',{...personal,name:'My QA'});
  const second = {...job(2),title:'Automation'};
  assert.equal(ingest([job(1),second]).queued,3);
  assert.deepEqual(store.pending().map(item=>item.searchIds),[[common.id]]);
  const first = member.pendingJob(job(1).id);
  assert.ok(first);
  assert.deepEqual(member.pending().find(j=>j.id===first.id).searchIds,[personal.id,duplicate]);
  assert.deepEqual(member.pending().find(j=>j.id===first.id).searches,['Member only','My QA']);
  assert.deepEqual(member.pending().find(j=>j.id===second.id).searchIds,[narrow]);
  assert.equal(ingest([job(1),job(2)]).queued,1);
  assert.equal(store.stats().pending,2);
  assert.equal(member.stats().pending,2);
});

test('a paused owner does not stop public collection for members',async t=>{
  const {store,member,tg,messages}=setup(t);
  store.patch({paused:true});
  member.configureDelivery({});
  const engine=new Engine(store,tg,async()=>({jobs:[job(1)]}),noWait);
  await engine.scan();
  await engine.deliver();
  assert.equal(store.stats().pending,0);
  assert.deepEqual(messages.map(m=>m.to),['77']);
});

test('a manual scan still collects for a paused owner and queues until resume',async t=>{
  const {store,tg,messages}=setup(t);
  store.patch({paused:true});
  const engine=new Engine(store,tg,async()=>({jobs:[job(1)]}),noWait);
  assert.equal(engine.hasActiveSearches(),false);
  await engine.scan({manual:true});
  await engine.deliver();
  assert.equal(messages.length,0);
  assert.equal(store.stats().pending,1);
  store.configureDelivery({});
  await engine.deliver();
  assert.deepEqual(messages.map(m=>m.to),['42']);
});

test('marks, pause and filters are checked separately at send time',async t=>{
  const {store,member,ingest,engine,messages}=setup(t);
  member.configureDelivery({});
  ingest(jobs(3));
  member.setJobAction(job(0).id,'hidden');
  member.setJobAction(job(1).id,'applied');
  store.patch({paused:true});
  await engine.deliver();
  assert.equal(messages.length,1);
  assert.match(messages[0].text,/jobs\/2/);
  assert.equal(store.stats().pending,3);
  store.patch({paused:false});
  ingest([job(4)]);
  const filter=member.all('searches')[0];
  member.put('searches',filter.id,{...filter,enabled:false});
  await engine.deliver();
  assert.equal(messages.filter(m=>m.to==='42').length,4);
  assert.equal(member.stats().pending,0);
  assert.equal(messages.length,5);
});

test('daily pages respect local quiet hours, preserve the cutoff and resume after failure',async t=>{
  const {member,ingest,engine,tg}=setup(t);
  member.configureDelivery({deliveryMode:'daily',timezone:'Europe/Sofia',quiet:'22:00-10:00'});
  ingest(jobs(25));
  const pages=[];
  let fail=true;
  tg.send=async (to,text)=>{
    assert.equal(to,'77');
    if (!pages.length) ingest([job('later')]);
    if (pages.length===1 && fail) {fail=false;throw Error('retry');}
    pages.push(text);
  };
  const run=time=>engine.delivery.run(member,()=>new Date(time));
  await run('2026-01-15T07:15Z');
  assert.equal(pages.length,0);
  member.patch({quiet:'off',timezone:'UTC'});
  await run('2026-01-15T07:15Z');
  assert.equal(pages.length,0);
  member.patch({timezone:'Europe/Sofia'});
  await run('2026-01-15T07:15Z');
  assert.equal(pages.length,1);
  assert.equal(member.stats().pending,16);
  member.patch({nextDelivery:0});
  await run('2026-01-15T07:30Z');
  await run('2026-01-15T08:00Z');
  assert.equal(pages.length,3);
  assert.equal(new Set(pages.join('\n').match(/jobs\/\d+/g)).size,25);
  assert.equal(member.config().lastDigest,'2026-01-15');
  assert.equal(member.stats().pending,1);
  await run('2026-01-16T08:00Z');
  assert.match(pages[3],/jobs\/later/);
});

test('instant delivery rechecks local quiet hours after waiting and resumes exactly at opening',async t=>{
  const {store,member,ingest,engine,messages}=setup(t);
  store.patch({timezone:'UTC',quiet:'22:00-08:00'});
  member.configureDelivery({timezone:'Europe/Sofia',quiet:'22:00-08:00'});
  ingest([job(1)]);
  let time='2026-12-21T19:59:59Z';
  const clock=()=>new Date(time);
  t.mock.method(engine.delivery.slots,'take',async()=>{time='2026-12-21T20:00:00Z';},{times:1});
  await engine.deliver(clock);
  assert.deepEqual(messages.map(m=>m.to),['42']);
  assert.equal(member.stats().pending,1);
  time='2026-12-22T05:59:59Z';
  await engine.deliver(clock);
  assert.equal(messages.length,1);
  time='2026-12-22T06:00:00Z';
  await engine.deliver(clock);
  assert.deepEqual(messages.map(m=>m.to),['42','77']);
  assert.equal(member.stats().pending,0);
});

test('Telegram backoff and blocking affect only the failing recipient',async t=>{
  const {store,member,ingest,engine,tg}=setup(t);
  member.configureDelivery({});
  ingest(jobs(1));
  let attempts=0;
  tg.send=async to=>{
    if (to==='77') throw Object.assign(Error(),{status:++attempts===1?429:403,retryAfter:120});
  };
  const before=Date.now();
  await engine.deliver();
  assert.equal(store.stats().pending,0);
  assert.equal(member.stats().pending,1);
  assert.ok(member.config().nextDelivery>=before+120000);
  member.configureDelivery({deliveryMode:'instant'});
  await engine.deliver();
  assert.equal(attempts,1);
  member.patch({nextDelivery:0});
  await engine.deliver();
  assert.equal(member.config().paused,true);
  assert.equal(store.config().paused,false);
});

test('unconfirmed Telegram sends and interrupted reservations never auto-replay',async t=>{
  const {store,member,ingest,command,messages}=setup(t);
  member.configureDelivery({});
  store.patch({paused:true});
  ingest(jobs(2));
  await member.withDelivery(lease=>lease.begin([job(0).id]));
  let attempts=0;
  const tg=new Telegram('fake',async()=>{attempts++;throw Error('timeout');});
  const engine=new Engine(store,tg,undefined,noWait);
  await engine.deliver();
  await engine.deliver();
  assert.equal(attempts,1);
  assert.equal(member.uncertainCount(),2);
  await command('/notifications');
  assert.match(messages.at(-1).text,/Unconfirmed deliveries: 2/);
});

test('restart respects an unexpired lease and recovers after expiry without replaying in-flight work',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'job-scout-delivery-'));
  const path=join(dir,'jobs.sqlite');
  const open=()=>new Store(path,{owner:'42'});
  let store=open();
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.patch({paused:true});
  store.put('sources',1,{...store.get('sources',1),enabled:true});
  store.allow('77');
  store.forUser('77').configureDelivery({quiet:'off'});
  store.ingest(jobs(2),store.get('sources',1),[]);
  store.close();
  // Persist the state of a process that died after reserving the first job.
  const raw=new DatabaseSync(path);
  try {
    raw.prepare("INSERT INTO delivery_leases VALUES('77','old',?)").run(Date.now()+90000);
    raw.prepare("UPDATE notices SET state='sending' WHERE user_id='77' AND job_id=?").run(job(0).id);
  } finally {raw.close();}
  store=open();
  const sent=[];
  const engine=new Engine(store,{async send(to,text){sent.push({to,text});}},undefined,noWait);
  await engine.deliver();
  assert.equal(sent.length,0);
  const later=Date.now()+100000;
  t.mock.method(Date,'now',()=>later);
  await engine.deliver();
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,'77');
  assert.match(sent[0].text,/jobs\/1/);
  assert.equal(store.forUser('77').uncertainCount(),1);
  assert.equal(store.forUser('77').stats().pending,0);
});

test('competing workers cannot duplicate a send and revocation cancels the rest',async t=>{
  const {store,member,ingest,engine,tg}=setup(t);
  member.configureDelivery({});
  store.patch({paused:true});
  ingest(jobs(2));
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  let attempts=0;
  tg.send=async ()=>{attempts++;started.resolve();await finish.promise;};
  const first=engine.deliver();
  await started.promise;
  await new Engine(store,tg,undefined,noWait).deliver();
  assert.equal(attempts,1);
  store.revoke('77');
  store.allow('77');
  finish.resolve();
  await first;
  const restored=store.forUser('77');
  assert.equal(restored.deliveryEnabled,false);
  assert.equal(restored.stats().pending,0);
  assert.equal(restored.uncertainCount(),1);
  assert.equal(restored.configureDelivery({}),0);
  await engine.deliver();
  assert.equal(attempts,1);
});

test('weekday schedule uses local minutes and sends only once after the chosen time',async t=>{
  const {store,member,ingest,engine,messages}=setup(t);
  store.patch({paused:true});
  member.configureDelivery({quiet:'off',timezone:'Europe/Sofia',deliveryMode:'daily',digestTime:'12:30',weekdaysOnly:true});
  ingest(jobs(1));
  for (const time of ['2026-12-19T13:00Z','2026-12-21T10:29Z'])
    await engine.deliver(()=>new Date(time));
  assert.equal(messages.length,0);
  await engine.deliver(()=>new Date('2026-12-21T10:30Z'));
  ingest(jobs(2));
  await engine.deliver(()=>new Date('2026-12-21T11:00Z'));
  assert.equal(messages.length,1);
  assert.equal(member.stats().pending,1);
});

test('application reminder survives restart, respects pause and cannot be sent twice',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'job-scout-reminder-'));
  const path=join(dir,'jobs.sqlite');
  let store=new Store(path,{owner:'42'});
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.patch({paused:true,quiet:'off'});
  store.allow('77');
  const user=store.forUser('77');
  user.configureDelivery({quiet:'off'});
  const item=job(9);
  store.ingest([item],store.get('sources',1),[]);
  user.setJobAction(item.id,'applied');
  user.updateApplication(item.id,{due:Date.now()-1,note:'do not send'});
  user.patch({paused:true});
  store.close();
  store=new Store(path,{owner:'42'});
  const sent=[];
  const engine=new Engine(store,{async send(to,text){sent.push({to,text});}},undefined,noWait);
  await engine.deliver();
  assert.equal(sent.length,0);
  const reopened=store.forUser('77');
  assert.equal(reopened.application(item.id).note,'do not send');
  reopened.patch({paused:false});
  await Promise.all([engine.deliver(),engine.deliver()]);
  await engine.deliver();
  assert.deepEqual(sent,[{to:'77',text:'Application follow-up · '+item.title}]);
  assert.equal(reopened.application(item.id).reminder,'sent');
});

test('unknown outcome for a reminder prevents resending and removing the mark cancels a pending reminder',async t=>{
  const {store,member,engine,tg,ingest}=setup(t);
  member.configureDelivery({});
  store.patch({paused:true});
  const item=job(8);
  ingest([item]);
  member.setJobAction(item.id,'applied');
  member.updateApplication(item.id,{due:Date.now()-1000});
  let attempts=0;
  tg.send=async()=>{attempts++;throw Object.assign(Error(),{uncertain:true});};
  await engine.deliver();
  await engine.deliver();
  assert.equal(attempts,1);
  assert.equal(member.application(item.id).reminder,'unconfirmed');
  member.updateApplication(item.id,{due:Date.now()-5});
  const reminder=member.dueReminder();
  member.setJobAction(item.id,'unapply');
  assert.equal(member.claimReminder(reminder),false);
  assert.equal(member.dueReminder(),undefined);
});

test('a company excluded after collection cannot reach instant delivery or a new digest',async t=>{
  const {store,member,ingest,engine,messages}=setup(t);
  member.configureDelivery({quiet:'off',deliveryMode:'daily',timezone:'UTC'});
  const items=jobs(2).map(j=>({...j,company:'Example  Company'}));
  ingest(items);
  store.patch({blockedCompanies:['EXAMPLE COMPANY']});
  member.patch({blockedCompanies:['Example company']});
  await engine.deliver(()=>new Date('2026-12-21T11:00Z'));
  assert.equal(messages.length,0);
  assert.equal(store.stats().pending,0);
  assert.equal(member.stats().pending,0);
});

test('weekly statistics scope the top search and interview events to the participant',async t=>{
  const {store,member,ingest,engine}=setup(t);
  member.configureDelivery({});
  const filter=member.all('searches')[0];
  member.put('searches',filter.id,{...filter,name:'Personal QA'});
  ingest(jobs(2));
  await engine.deliver();
  member.setJobAction(job(1).id,'applied');
  member.updateApplication(job(1).id,{stage:'interview'});
  member.updateApplication(job(1).id,{stage:'offer'});
  const data=member.weeklyStats();
  assert.equal(data.top.name,'Personal QA');
  assert.equal(data.top.n,2);
  assert.equal(data.interviews,1);
  assert.equal(data.notices,2);
  assert.equal(store.weeklyStats().interviews,0);
  assert.equal(store.weeklyStats().top.name,'QA');
});
