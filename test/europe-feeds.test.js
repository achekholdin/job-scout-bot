import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collect} from '../src/sources.js';
import {europeSource} from '../src/services/europe-feeds.js';
import {Store} from '../src/db.js';
import {defaultSearch} from '../src/core.js';

const feed=item=>async()=>'<rss><channel><item><link>https://example.org/1</link>'+item+'</item></channel></rss>';
test('DOU keeps the employer and does not close missing positions',async()=>{
  const result=await collect(europeSource('dou',[]),undefined,feed('<title>QA Engineer в Пример, за кордоном, віддалено</title>'));
  const [j]=result.jobs;
  assert.equal(j.company,'Пример');
  assert.equal(j.mode,'remote');
  assert.equal(j.title,'QA Engineer');
  assert.equal(result.complete,false);
});
test('Teamtailor uses a fixed host suffix and preserves office locations separately',async()=>{
  assert.throws(()=>europeSource('teamtailor',['example.org/']));
  const result=await collect(europeSource('teamtailor',['utorg']),undefined,feed(
    '<title>Mobile SDET</title><remoteStatus>fully</remoteStatus><tt:locations><tt:location><tt:name>Sofia</tt:name><tt:country>Bulgaria</tt:country></tt:location></tt:locations>'));
  assert.equal(result.jobs[0].mode,'remote');
  assert.equal(result.jobs[0].location,'Sofia');
  assert.deepEqual(result.jobs[0].countries,['Bulgaria']);
  assert.equal(result.jobs[0].remoteCountries,undefined);
});
test('Himalayas refreshes newest page and advances history without retiring other pages',async t=>{
  const source=europeSource('himalayas',['BG','QA']),calls=[];
  const fetch=async url=>{
    const params=new URL(url).searchParams;
    assert.equal(params.get('country'),'BG');
    const page=params.get('page');calls.push(page);
    const guid='https://himalayas.app/jobs/'+page;
    const job={title:'QA Engineer',guid,applicationLink:guid+'?utm_source=api',pubDate:1700000000,
      expiryDate:Date.now()/1000+3600,companyName:'Example',locationRestrictions:['Bulgaria']};
    return JSON.stringify({limit:20,totalCount:58,jobs:[job,{...job,expiryDate:1}]});
  };
  const result=await collect(source,fetch);
  assert.equal(result.complete,false);
  assert.equal(result.jobs.length,2);
  assert.equal(result.jobs[0].applyUrl,'https://himalayas.app/jobs/1?utm_source=api');
  assert.deepEqual(result.jobs[0].remoteCountries,['Bulgaria']);
  await collect({...source,cursor:result.cursor},fetch);
  assert.deepEqual(calls,['1','2','1','3']);
  const db=new Store(':memory:',{owner:'42'});t.after(()=>db.close());
  const id=db.add('sources',{...source,enabled:true});
  db.ingest([{...result.jobs[0],expiresAt:1}],db.get('sources',id),[]);
  assert.equal(db.catalog(defaultSearch).jobs.length,0);
});

import {europeCompanies} from '../src/europe-companies.js';
test('EU additions install once after the old directory and preserve opt-outs',t=>{
  const db=new Store(':memory:',{owner:'42'});t.after(()=>db.close());
  db.installCompanySources([{name:'Original',source:{type:'lever',board:'original'}}]);
  const original=db.all('sources').find(s=>s.catalog);
  db.remove('sources',original.id);
  const old=db.add('sources',{type:'greenhouse',board:'xebiacee',enabled:false});
  db.installCompanySources(europeCompanies,'europe');
  const eu=db.all('sources').filter(s=>s.catalog==='europe');
  assert.equal(eu.length,7);
  assert.ok(eu.every(s=>!s.private&&s.enabled));
  db.remove('sources',eu[0].id);
  db.installCompanySources(europeCompanies,'europe');
  assert.equal(db.get('sources',old).enabled,false);
  assert.equal(db.all('sources').filter(s=>s.catalog).length,6);
});
