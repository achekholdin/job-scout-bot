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
  const start = performance.now();
  worker.receive(ids.map((id,i)=>({update_id:i+1,message:{
    text:'/find',chat:{id,type:'private'},from:{id},
  }})));
  // Pump immediately to measure local processing without the polling interval.
  for (let round=0; round<10 && received.size<ids.length; round++) {
    worker.pump();
    await Promise.all(worker.running.values());
    await setImmediate();
  }
  await worker.stop();
  assert.equal(received.size,ids.length);
  const times = [...received.values()].sort((a,b)=>a-b);
  timings.findP50Ms = Math.round(times[4]);
  timings.findP95Ms = Math.round(times[9]);
  console.log(JSON.stringify({node:process.version,chats:ids.length,jobs:jobs.length,...timings}));
} finally { store.close(); }
