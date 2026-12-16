import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {boardFromUrl} from '../src/boards.js';
import {Store} from '../src/db.js';
import {defaultSearch,evaluate,matches,normalizeJob} from '../src/core.js';
import {collect} from '../src/sources.js';
import {Commands} from '../src/commands.js';

const qa={...defaultSearch,role:'qa',keywords:[],scope:'all',regions:['eu'],modes:['remote'],skills:['SQL']};
const vacancy=(n,fields={})=>normalizeJob({title:'SDET',location:'Sofia',mode:'remote',url:`https://example.com/jobs/${n}`,...fields});

test('old and wizard modes agree, and unknown format can be reviewed without notifying',()=>{
  const jobs=[vacancy(1),vacancy(2,{mode:''}),vacancy(3,{mode:'hybrid'})];
  const legacy={...qa,modes:undefined,mode:'remote'};
  for(const [index,kind] of ['match','incomplete','excluded'].entries()) {
    assert.equal(evaluate(jobs[index],qa).kind,kind);
    assert.equal(evaluate(jobs[index],legacy).kind,kind);
    assert.equal(matches(jobs[index],legacy),kind==='match');
  }
  assert.equal(evaluate(jobs[1],{...qa,unknown:'reject'}).kind,'excluded');
  assert.equal(matches(vacancy(4,{title:'Product Manager',description:'Work with QA'}),qa),false);
});

test('catalog ranks skills, separates partial matches and queues only confirmed ones',()=>{
  const db=new Store(':memory:',{owner:'42'});
  try {
    const jobs=[vacancy(1),vacancy(2,{mode:''}),vacancy(3,{description:'SQL testing'})];
    const source=db.get('sources',1);
    db.ingest(jobs,source,[qa]);
    assert.equal(db.pending().length,2);
    assert.equal(db.catalog(qa,1,1).jobs[0].id,jobs[2].id);
    assert.equal(db.catalog(qa,2,1).jobs[0].id,jobs[0].id);
    assert.equal(db.catalog(qa,1,5,'','incomplete').jobs[0].id,jobs[1].id);
    db.ingest([vacancy(2)],db.get('sources',1),[qa]);
    assert.equal(db.pending().length,3);
    assert.equal(db.week(1).missing,1);
  } finally {db.close();}
});

test('legacy saved marks survive migration, hide/undo and independent application status',()=>{
  const dir=mkdtempSync(join(tmpdir(),'job-scout-marks-')),path=join(dir,'copy.sqlite');
  const job=vacancy(1);
  let db;
  try {
    const old=new DatabaseSync(path);
    old.exec('CREATE TABLE job_actions(job_id TEXT PRIMARY KEY,state TEXT NOT NULL,updated INTEGER NOT NULL)');
    old.prepare('INSERT INTO job_actions VALUES(?,?,?)').run(job.id,'saved',1);
    old.close();
    db=new Store(path,{owner:'42',confirmOwner:'42'});
    db.ingest([job],db.get('sources',1),[qa]);
    for (const action of ['applied','saved','hidden']) assert.ok(db.setJobAction(job.id,action));
    assert.ok(db.hideReason(job.id,'role'));
    assert.deepEqual(db.catalog(qa).jobs,[]);
    db.setJobAction(job.id,'unhide');
    db.close();db=new Store(path,{owner:'42'});
    assert.equal(db.catalog(qa).jobs.length,1);
    for(const state of ['saved','applied']) assert.equal(db.trackedJobs(state)[0].id,job.id);
    assert.equal(db.pending()[0].action,'applied');
  } finally {db?.close();rmSync(dir,{recursive:true});}
});

test('career board URLs accept dotted slugs, select the Lever region and reject unrecognised hosts',()=>{
  assert.equal(boardFromUrl('https://jobs.ashbyhq.com/kraken.com/some-role').board,'kraken.com');
  assert.equal(boardFromUrl('https://jobs.eu.lever.co/mycompany').region,'eu');
  assert.throws(()=>boardFromUrl('https://jobs.ashbyhq.com.example.org/test'));
  assert.throws(()=>boardFromUrl('https://jobs.ashbyhq.com/%2Ftest'));
});

test('DEV.BG detail data enriches the correct card, survives one failed page and reuses the cache',async()=>{
  const listing='<article><h2>SDET</h2><a href="/company/jobads/regression-123/">View</a></article><article><h2>QA Engineer</h2><a href="/company/jobads/regression-456/">View</a></article>';
  let requests=0;
  const fetchHtml=async url=>{
    if(url.endsWith('quality-assurance/')) return listing;
    requests++;
    if(url.includes('456')) throw Error('HTTP 503');
    return '<script type="application/ld+json">'+JSON.stringify({'@type':'JobPosting',title:'SDET',jobLocationType:'TELECOMMUTE',description:'SQL'})+'</script>';
  };
  const source={type:'devbg',id:1,name:'DEV.BG'};
  const first=await collect(source,undefined,fetchHtml);
  assert.equal(first.jobs.length,2);
  assert.equal(first.jobs[0].mode,'remote');
  assert.equal(first.jobs[0].description,'SQL');
  assert.equal(first.jobs[1].mode,'');
  await collect(source,undefined,fetchHtml);
  assert.equal(requests,2);
});

test('SmartRecruiters paginates summaries and rejects a truncated snapshot',async()=>{
  const source={type:'smartrecruiters',board:'demo',id:2,name:'Demo'};
  const load=async url=>{
    const offset=Number(new URL(url).searchParams.get('offset'));
    return JSON.stringify({totalFound:2,content:[{id:String(offset+1),name:'SDET',location:{city:'Sofia',country:'BG',remote:true}}]});
  };
  const result=await collect(source,load);
  assert.equal(result.jobs.length,2);
  assert.ok(result.complete);
  await assert.rejects(collect(source,async()=>JSON.stringify({totalFound:1,content:[]})));
});

test('Telegram opens the active search, reviews incomplete jobs and connects a company by reply',async()=>{
  const db=new Store(':memory:',{owner:'42'}),messages=[];
  try {
    const tg={send:async(owner,text,markup)=>{
      messages.push({text,markup});return {message_id:messages.length};
    },call:async()=>{}};
    const job=vacancy(1,{mode:''});
    db.put('searches',1,qa);
    db.ingest([job],db.get('sources',1),[qa]);
    const bot=new Commands(db,tg,{collector:async()=>({jobs:[job]})});
    const chat={type:'private',id:42},from={id:42};
    const send=(text,reply)=>bot.handle({message:{chat,from,text,reply_to_message:{message_id:reply}}});
    const click=data=>bot.handle({callback_query:{data,id:'cb',from,message:{chat,message_id:messages.length}}});
    await click('find');
    assert.match(messages.at(-1).text,/Совпадений.*нет/);
    await click('incomplete 1');
    assert.match(messages.at(-1).text,/формат работы не указан/);
    await click(`job show ${job.id} 1`);
    assert.match(messages.at(-1).text,/формат работы не указан/);
    await click('addcompany');
    await send('https://jobs.ashbyhq.com/demo.company',messages.length);
    assert.equal(db.all('sources')[1].board,'demo.company');
    await send('/source https://jobs.ashbyhq.com/demo.company');
    assert.equal(db.all('sources').length,2);
  } finally {db.close();}
});

test('Adzuna defaults to one request and respects an explicit page budget and overlap',async()=>{
  const oldId=process.env.ADZUNA_APP_ID,oldKey=process.env.ADZUNA_APP_KEY;
  process.env.ADZUNA_APP_ID='fixture';process.env.ADZUNA_APP_KEY='fixture';
  try {
    const calls=[];
    const load=async raw=>{
      const page=Number(new URL(raw).pathname.split('/').pop());
      calls.push(page);
      return JSON.stringify({results:Array.from({length:50},(_,i)=>({id:page*100+i,title:'QA Engineer',
        created:i===0?'2026-03-03':'2026-03-02',redirect_url:`https://example.com/${page}/${i}`}))});
    };
    const source={type:'adzuna',market:'gb',query:'QA'};
    const {cursor}=await collect(source,load);
    await collect({...source,pages:2},load);
    await collect({...source,pages:3,cursor},load);
    assert.deepEqual(calls,[1,1,2,1]);
  } finally {
    if(oldId===undefined) delete process.env.ADZUNA_APP_ID;else process.env.ADZUNA_APP_ID=oldId;
    if(oldKey===undefined) delete process.env.ADZUNA_APP_KEY;else process.env.ADZUNA_APP_KEY=oldKey;
  }
});
