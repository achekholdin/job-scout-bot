// Synthetic pilot workload. No .env file, external calls or production data.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { Store } from '../src/db.js';
import { Commands } from '../src/commands.js';
import { Engine } from '../src/engine.js';
import { UpdateProcessor } from '../src/services/updates.js';
import { normalizeJob } from '../src/core.js';

const store = new Store(':memory:',{owner:'42'});
const ids = Array.from({length:10},(_,i)=>42+i);
const timings = {};
const time = work=>{
  const start = performance.now();
  work();
  return Math.round((performance.now()-start)*10)/10;
};
const median = work=>Array.from({length:5},()=>time(work)).sort((a,b)=>a-b)[2];

try {
  store.put('sources',1,{...store.get('sources',1),enabled:true,initialized:true});
  for (const id of ids) {
    if (id!==42) store.allow(String(id));
    const user = store.forUser(String(id));
    const search = user.all('searches')[0];
    const keywords = Array.from({length:5},(_,i)=>'Absent'+id+'-'+i);
    user.put('searches',search.id,{...search,scope:'all',keywords});
    user.configureDelivery({quiet:'off'});
  }
  const jobs = Array.from({length:1000},(_,i)=>normalizeJob({
    url:'https://example.org/'+i, title:'QA Engineer '+i,
    description:'x'.repeat(1001)+' SQL'+(i%2?' API':'')+(i%3?' Python':''),
  }));
  const ingest = ()=>store.ingest(jobs,store.get('sources',1),store.all('searches'),true);
  timings.firstImportMs = time(ingest);
  timings.repeatImportMedianMs = median(ingest);
  assert.equal(store.stats().pending,0);
  const skills = ['SQL','Python','API'];
  const filter = {...store.all('searches')[0],keywords:['Engineer'],skills};
  timings.rankedPageMedianMs = median(()=>assert.equal(store.catalog(filter).jobs.length,5));
  for (const id of ids) {
    const user = store.forUser(String(id));
    const search = user.all('searches')[0];
    user.put('searches',search.id,{...search,keywords:['Engineer'],skills});
  }
  const received = new Map();
  const tg = {async send(to,text) {
    assert.match(text,/QA Engineer/);
    received.set(to,performance.now()-start);
    return {message_id:1};
  }};
  const engine = new Engine(store,tg);
  const worker = new UpdateProcessor(store,new Commands(store,tg,engine),tg,123);
  let start;
  async function findBatch(offset) {
    received.clear();
    start = performance.now();
    worker.receive(ids.map((id,i)=>({update_id:offset+i+1,message:{
      text:'/find',chat:{id,type:'private'},from:{id},
    }})));
    // Pump immediately to measure local processing without the polling interval.
    for (let round=0; round<10 && received.size<ids.length; round++) {
      worker.pump();
      await Promise.all(worker.running.values());
      await setImmediate();
    }
    assert.equal(received.size,ids.length);
    const times = [...received.values()].sort((a,b)=>a-b);
    return {findP50Ms:Math.round(times[4]),findP95Ms:Math.round(times[9])};
  }
  Object.assign(timings,await findBatch(0));
  const metrics = store.metrics.snapshot();
  const queues = store.queueSnapshot('123');
  assert.equal(metrics.commands.count,ids.length);
  assert.equal(metrics.commandErrors,0);
  assert.equal(queues.commands.length,0);

  // Use the real delivery rate limits. Only the source and Telegram are local doubles.
  const arrivals = Array.from({length:10},(_,i)=>normalizeJob({
    url:'https://example.org/new/'+i,title:'QA Engineer Pilot '+i,description:'SQL',
  }));
  const sent = new Map(ids.map(id=>[String(id),[]]));
  const delivery = new Engine(store,{async send(to,text) {
    sent.get(String(to)).push(text.match(/QA Engineer Pilot \d+/)?.[0]);
    return {message_id:sent.get(String(to)).length};
  }},async()=>({jobs:[...jobs,...arrivals],complete:true}));
  function snapshot() {
    const {notices,bytes} = store.queueSnapshot('123');
    const {rss,cpuPercent,lastScan} = store.metrics.snapshot();
    return {pending:notices.reduce((sum,row)=>sum+row.n,0),
      oldestMs:notices.length?Date.now()-notices[0].oldest:null,
      rssMiB:Math.round(rss/1048576),sqliteMiB:Math.round(bytes/1048576*10)/10,
      meanCpuPercent:Math.round(cpuPercent),scanMs:Math.round(lastScan)};
  }
  const hour = new Date().getUTCHours();
  const utc = delta=>String((hour+delta+24)%24).padStart(2,'0')+':00';
  for (const user of store.recipients())
    user.configureDelivery({timezone:'UTC',quiet:utc(-1)+'-'+utc(2)});
  store.metrics.start();
  await delivery.scan();
  await delivery.deliver();
  const quiet = snapshot();
  assert.equal(quiet.pending,100);
  for (const messages of sent.values()) assert.equal(messages.length,0);
  for (const user of store.recipients()) user.configureDelivery({quiet:'off'});
  const release = performance.now();
  const draining = delivery.deliver();
  const duringDelivery = await findBatch(ids.length);
  await draining;
  const drainMs = Math.round(performance.now()-release);
  await worker.stop();
  await delivery.scan();
  await delivery.deliver();
  store.metrics.stop();
  const after = snapshot();
  const result = store.metrics.snapshot();
  const expected = arrivals.map(job=>job.title).sort();
  for (const messages of sent.values()) assert.deepEqual(messages.sort(),expected);
  assert.equal(after.pending,0);
  assert.equal(result.instant.count,100);
  assert.equal(result.commands.count,20);
  assert.equal(result.scans.count,2);
  assert.equal(result.source.errors+result.commandErrors+result.deliveryErrors,0);
  const finalQueues = store.queueSnapshot('123');
  assert.equal(finalQueues.commands.length,0);
  assert.equal(finalQueues.audience.both,ids.length);
  console.log(JSON.stringify({node:process.version,chats:ids.length,jobs:jobs.length,...timings,
    quiet,duringDelivery,after,audience:finalQueues.audience,drainMs,noticeMs:result.instant,loopMs:result.loop,
    writeWaitMs:result.writeWait,writeDurationMs:result.writeDuration,writeStartErrors:result.writeStartErrors,
    confirmedReplies:result.commands.count,commandErrors:result.commandErrors,deliveryErrors:result.deliveryErrors,
    rssMiB:Math.round(metrics.rss/1048576),sqliteMiB:Math.round(queues.bytes/1048576*10)/10}));
} finally { store.close(); }
