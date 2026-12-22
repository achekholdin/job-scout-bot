// Local, file-backed stress test. Never load .env or contact external services.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../src/db.js';
import {Engine} from '../src/engine.js';
import {Commands} from '../src/commands.js';
import {UpdateProcessor} from '../src/services/updates.js';
import {AssessmentService} from '../src/ai.js';
import {normalizeJob} from '../src/core.js';

const ids = Array.from({length:100},(_,i)=>String(42+i));
const owner = ids[0], blocked = ids.at(-1);
const makeJob = (title,i)=>normalizeJob({
  title:title+' '+i,url:'https://example.org/'+i,description:'SQL API Python',
});
const distinct = process.argv.includes('--distinct');
const perChat = 3;
const arrivals = Array.from({length:distinct ? perChat*ids.length : perChat},(_,i)=>{
  const team = distinct ? ' Team'+ids[Math.floor(i/perChat)] : '';
  return makeJob('QA Engineer'+team,1000+i);
});
const catalog = Array.from({length:1003-arrivals.length},(_,i)=>makeJob('Architect',i));
const expected = new Map(ids.map((id,i)=>[id,(distinct
  ? arrivals.slice(i*perChat,(i+1)*perChat)
  : arrivals).map(job=>job.title).sort()]));
const dir = mkdtempSync(join(tmpdir(),'job-scout-load-'));
process.env.OLLAMA_URL = 'http://127.0.0.1:11434';

async function exercise(store) {
  const hour = new Date().getUTCHours();
  const utc = delta=>String((hour+delta+24)%24).padStart(2,'0')+':00';
  store.put('sources',1,{...store.get('sources',1),enabled:true,initialized:true});
  for (const id of ids) {
    if (id!==owner) store.allow(id);
    const user = store.forUser(id);
    const search = user.all('searches')[0];
    user.put('searches',search.id,{...search,scope:'all',keywords:[distinct?'Team'+id:'Engineer']});
    user.configureDelivery({timezone:'UTC',quiet:utc(-1)+'-'+utc(2)});
  }
  store.patch({ai:true,profile:'Synthetic QA profile'});
  const notices = new Map(ids.map(id=>[id,[]]));
  const replies = new Set();
  let blockedAttempts = 0, scans = 0;
  const engine = new Engine(store,{async send(id,text) {
    if (id===blocked) {
      blockedAttempts++;
      throw Object.assign(Error('blocked'),{status:403});
    }
    if (id===owner) assert.match(text,/ИИ временно/);
    notices.get(id).push(text.match(/QA Engineer(?: Team\d+)? \d+/)?.[0]);
  }},async()=>{
    if (++scans===2) await delay(1500);
    return {jobs:[...catalog,...arrivals],complete:true};
  });
  engine.delivery.ai = new AssessmentService({
    timeoutMs:1000,fetcher:()=>new Promise(()=>{}),
  });
  const telegram = {async send(id,text) {
    assert.deepEqual(text.match(/QA Engineer(?: Team\d+)? \d+/g)?.sort(),expected.get(id));
    assert.ok(!replies.has(id));
    replies.add(id);
    return {message_id:1};
  }};
  const worker = new UpdateProcessor(store,new Commands(store,telegram,engine),telegram,123);
  store.metrics.start();
  await engine.scan();
  await engine.deliver();
  const quiet = store.queueSnapshot('123');
  assert.equal(quiet.notices.length,ids.length);
  assert.ok(quiet.notices.every(row=>row.n===perChat));
  assert.equal(blockedAttempts,0);
  for (const user of store.recipients()) user.configureDelivery({quiet:'off'});
  const started = performance.now();
  const slowScan = engine.scan();
  const delivery = engine.deliver().then(()=>performance.now()-started);
  worker.receive(ids.map((id,i)=>({update_id:i+1,message:{
    text:'/find',chat:{id:Number(id),type:'private'},from:{id:Number(id)},
  }})));
  // Match main.js, including the fallback interval when no new updates arrive.
  worker.start(engine.delivery.slots);
  const timer = setInterval(()=>worker.pump(),250);
  let drainMs;
  try {
    [drainMs] = await Promise.all([delivery,slowScan]);
    while (replies.size<ids.length && performance.now()-started<30000) await delay(100);
  } finally {
    clearInterval(timer);
    await worker.stop();
    await engine.stop();
  }
  const after = store.queueSnapshot('123');
  const data = store.metrics.snapshot();
  assert.equal(scans,2);
  assert.equal(data.source.errors+data.commandErrors+data.writeStartErrors,0);
  assert.equal(data.aiErrors,1);
  assert.equal(data.ai.count,1);
  assert.equal(data.deliveryErrors,1);
  assert.equal(blockedAttempts,1);
  assert.equal(after.paused,perChat);
  assert.deepEqual(after.audience,{registered:100,subscribed:100,unpaused:99,answered:100,notified:99,both:99});
  assert.equal(after.notices.length,1);
  assert.equal(store.forUser(blocked).config().deliveryError,'blocked');
  assert.equal(after.commands.length,0);
  assert.equal(data.commands.count,ids.length);
  assert.equal(data.instant.count,(ids.length-1)*perChat);
  for (const id of ids) {
    assert.ok(replies.has(id));
    assert.deepEqual(notices.get(id).sort(),id===blocked?[]:expected.get(id));
  }
  console.log(JSON.stringify({
    node:process.version,chats:ids.length,jobs:catalog.length+arrivals.length,
    distinct,audience:after.audience,pendingBefore:quiet.notices.length*perChat,pausedAfter:after.paused,
    commandsMs:data.commands,notificationsMs:data.instant,drainMs:Math.round(drainMs),
    scansMs:data.scans,loopMs:data.loop,writeWaitMs:data.writeWait,writeDurationMs:data.writeDuration,
    aiTimeouts:data.aiErrors,blockedAttempts,rssMiB:Math.round(data.rss/1048576),
    sqliteBytes:after.bytes,walBytes:after.wal,
  }));
}

try {
  const store = new Store(join(dir,'pilot.sqlite'),{owner});
  try { await exercise(store); }
  finally { store.close(); }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
