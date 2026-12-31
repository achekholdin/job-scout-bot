import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalUrl,normalizeJob,matches,phrase,defaultSearch,quietNow } from '../src/core.js';
import { setField,Commands } from '../src/commands.js';
import { Store } from '../src/db.js';
import { parseHtml,parseEmail,collect } from '../src/sources.js';
import { DatabaseSync } from 'node:sqlite';
import { Engine } from '../src/engine.js';
import { Telegram,jobMessage } from '../src/telegram.js';
import { checkUrl } from '../src/net.js';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const job=(n=1,extra={})=>normalizeJob({title:'Senior QA Engineer',url:`https://dev.bg/company/jobads/test-${n}/`,source:'Test',sourceId:1,...extra});
const setup=()=>{const store=new Store(':memory:',{owner:'42'});store.patch({quiet:'off'});store.put('sources',1,{id:1,type:'devbg',name:'Test',enabled:true});return store;};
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
 const s={...defaultSearch,locations:['Sofia'],unknown:'reject'};assert.ok(!matches(job(),s));assert.ok(matches(job(1,{location:'Sofia, Bulgaria'}),s));assert.ok(!matches(job(),{...s,unknown:'allow'}));assert.ok(matches(job(),{...s,missing:{location:'allow'}}));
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
test('Greenhouse decodes escaped Word HTML before clipping and preserves list boundaries', async()=>{
 const content='&lt;p class=&quot;x_x_MsoNormal&quot;&gt;Xebia&lt;span lang=&quot;EN-US&quot;&gt;&amp;nbsp;CEE&lt;/span&gt;&lt;/p&gt;'+
   '&lt;p&gt;Requirements&lt;/p&gt;&lt;ul&gt;&lt;li&gt;C++ &amp;amp; SQL&lt;/li&gt;&lt;li&gt;QA&lt;/li&gt;&lt;/ul&gt;';
 const data={jobs:[{title:'QA Engineer',absolute_url:'https://example.org/1',content}]};
 const {jobs}=await collect({type:'greenhouse',board:'xebiacee',name:'Xebia CEE'},async()=>JSON.stringify(data));
 assert.equal(jobs[0].description,'Xebia CEE\nRequirements\n• C++ & SQL\n• QA');
 assert.equal(normalizeJob(jobs[0]).description,jobs[0].description);
 const plain='List<T> and C#\n2 < 5 && 7 > 3';
 assert.equal(job(1,{description:plain}).description,plain);
 assert.equal(job(1,{description:'<style>hidden</style><p>Lead<br>QA</p><script>hidden</script>'}).description,'Lead\nQA');
 assert.equal(job(1,{description:'\\<ul>\\<li>\\<p>QA\\&nbsp;Engineer\\</p>\\</li>\\</ul>'}).description,'• QA Engineer');
 assert.equal(job(1,{description:'<p class="'+'x'.repeat(15000)+'">QA</p>'}).description,'QA');
});
test('email extracts only recognized job URLs, skips unsubscribe and generic labels',()=>{
 const html='<a href="https://www.linkedin.com/jobs/view/123?trk=alert">Senior QA Engineer</a><a href="https://www.linkedin.com/jobs/view/123">View job</a><a href="https://evil.example/">QA Engineer</a><a href="https://www.jobs.bg/job.php?job_sid=44">Manual QA</a>';
 const jobs=parseEmail(html,'',{id:1,name:'Email'});assert.equal(jobs.length,2);assert.equal(jobs[0].url,'https://www.linkedin.com/jobs/view/123');assert.equal(jobs[0].location,'');
});
test('SQLite dedupe survives restart and preserves pending delivery',()=>{
 const dir=mkdtempSync(join(tmpdir(),'jobs-test-')),path=join(dir,'db');let db=new Store(path,{owner:'42'});
 db.ingest([job()],db.get('sources',1),db.all('searches'));db.close();db=new Store(path,{owner:'42'});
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
 await new Engine(db,{send:async()=>{throw Error('offline');}}).deliver();assert.equal(db.pending().length,1);assert.ok(db.config().nextDelivery>Date.now());db.close();
});
test('successful delivery marked only after success',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));let sent=0;
 await new Engine(db,{send:async()=>{sent++;}}).deliver();assert.equal(sent,1);assert.equal(db.pending().length,0);db.close();
});
test('paused and quiet delivery do not lose items',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));db.patch({paused:true});
 await new Engine(db,{send:async()=>assert.fail('should not send')}).deliver();assert.equal(db.pending().length,1);db.close();
});
test('changed filters suppress stale queued match',async()=>{
 const db=setup();db.ingest([job()],db.get('sources',1),db.all('searches'));db.put('searches',1,{...defaultSearch,keywords:['DevOps']});
 await new Engine(db,{send:async()=>assert.fail('should not send')}).deliver();assert.equal(db.pending().length,0);db.close();
});
test('failing source does not prevent other sources; cursor stored atomically',async()=>{
 const db=setup();db.add('sources',{type:'email',name:'Email',enabled:true});
 const engine=new Engine(db,{},async s=>{if(s.id===1)throw Error('HTTP 403: source unavailable');return {jobs:[job(20,{sourceId:2})],cursor:{uid:42,validity:'1'}};});
 await engine.scan();assert.equal(db.get('sources',1).failures,1);assert.equal(db.get('sources',2).cursor.uid,42);assert.equal(db.stats().pending,1);db.close();
});
test('source backoff respected by manual scan',async()=>{
 const db=setup();db.put('sources',1,{...db.get('sources',1),nextTry:Date.now()+100000});
 await new Engine(db,{},async()=>assert.fail('should not fetch')).scan();db.close();
});
test('unauthorized Telegram user and group cannot edit settings',async()=>{
 const db=setup(), c=new Commands(db,{send:async()=>assert.fail('no response')},{});
 await c.handle({message:{from:{id:99},chat:{id:99,type:'private'},text:'/pause'}});
 await c.handle({message:{from:{id:42},chat:{id:-1,type:'group'},text:'/pause'}});
 const message={from:{id:42},chat:{id:42,type:'private'}};
 await c.handle({callback_query:{data:'pause',message,from:{id:99}}});
 await c.handle({callback_query:{data:'pause',message}});
 await c.handle({callback_query:{data:'pause',message:{chat:{id:99,type:'private'}},from:{id:42}}});
 assert.equal(db.config().paused,false);db.close();
});
test('authorized user can create and configure searches through Telegram',async()=>{
 const db=setup(),messages=[],c=new Commands(db,{send:async(_,t)=>messages.push(t)},{});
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
 const commands=new Commands(db,tg,{});
 const from={id:42}, chat={id:42,type:'private'};
 const send=(text,messageId)=>commands.handle({message:{from,chat,text,reply_to_message:{message_id:messageId}}});
 const click=label=>{
   const item=messages.at(-1).markup.inline_keyboard.flat().find(b=>b.text===label);
   assert.ok(item,`Missing button: ${label}`);
   return commands.handle({callback_query:{id:'click',from,message:{chat,message_id:messages.length},data:item.callback_data}});
 };
 try {
   await send('/menu');
   await click('Searches');
   await click('1. QA');
   await click('Location and setup');
   await click('Work setup');
   await click('Remote');
   await click('Save changes');
   assert.equal(db.get('searches',1).mode,'remote');

   await click('Minimum salary');
   await click('Other or advanced');
   const promptId=messages.length;
   assert.equal(messages.at(-1).markup.force_reply,true);
   await send('2800 EUR month net',promptId-1);
   assert.equal(db.get('searches',1).salaryMin,0);
   await send('2800',promptId);
   assert.equal(db.get('searches',1).salaryMin,0);
   await send('2800 EUR month net',promptId);
   assert.equal(db.get('searches',1).salaryMin,2800);

   await click('Name');
   const cancelledPromptId=messages.length;
   await send('/cancel');
   await send('Other search',cancelledPromptId);
   assert.equal(db.get('searches',1).name,'QA');
   await send('/filter 1');
   await click('Delete search');
   assert.equal(db.all('searches').length,1);
   await click('Confirm deletion');
   assert.equal(db.all('searches').length,0);
 } finally {db.close();}
});
test('manual button bypasses the timer and stopping the last filter discards in-flight results',async()=>{
 const db=setup(),messages=[];
 db.patchBot({nextScan:Date.now()+60000});
 let finish;
 const sourceResult=new Promise(resolve=>{finish=resolve;});
 let calls=0;
 const tg={call:async()=>{},send:async(_,text)=>{messages.push(text);}};
 const engine=new Engine(db,tg,async()=>{calls++;return sourceResult;});
 const commands=new Commands(db,tg,engine);
 const click=()=>commands.handle({callback_query:{
   id:'click',data:'scan',from:{id:42},message:{chat:{id:42,type:'private'}}
 }});
 try {
   await engine.tick();
   assert.equal(calls,0);
   await click();
   assert.equal(calls,1);
   await click();
   assert.equal(messages.at(-1),'Scan already in progress. Please wait');
   db.remove('searches',1);
   finish({jobs:[job()]});
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(db.stats().jobs,0);
   db.patchBot({nextScan:0});
   await engine.tick();
   await click();
   assert.equal(calls,1);
   assert.match(messages.at(-1),/No active searches/);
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
 const commands=new Commands(db,tg,{});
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
   assert.equal(messages.get(latest).text,'Name your search.');
   await send('Old name');
   const oldStep=latest;
   await click('Back');
   await click('Cancel',oldStep);
   await send('European QA');
   await send('QA Engineer, Tester');
   await click('Next');
   await click('Europe');
   await click('Bulgaria');
   await click('Next');
   await click('Remote');
   await click('Hybrid');
   await click('✓ Remote');
   await click('Save search');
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
   await click('Skip');
   assert.match(messages.get(latest).text,/Skipped/);
   await click('Next');
   assert.match(messages.get(latest).text,/worldwide/);
   await click('Save search');
   assert.match(messages.get(latest).text,/Broad search/);
   await click('Save anyway');
   assert.match(messages.get(latest).text,/Remote, Hybrid, On-site/);
   assert.equal(matches(job(6,{title:'Developer',location:'Tokyo'}),db.get('searches',3)),true);

   await send('/add');
   await click('Cancel');
   assert.match(messages.get(latest).text,/Search cancelled/);
   assert.equal(db.all('searches').length,3);
 } finally {db.close();}
});
test('Ashby uses public board API and maps listed jobs and compensation',async()=>{
 const source={id:2,type:'ashby',board:'example',name:'Ashby Example'};
 const request=async url=>{
   assert.equal(url,'https://api.ashbyhq.com/posting-api/job-board/example?includeCompensation=true');
   return JSON.stringify({jobs:[
     {isListed:false,title:'Hidden role'},
     {title:'QA Engineer',jobUrl:'https://jobs.ashbyhq.com/example/1',applyUrl:'https://jobs.ashbyhq.com/example/1/application',
      workplaceType:'Remote',location:'Berlin',publishedAt:'2026-01-02T00:00:00Z',
      address:{postalAddress:{addressCountry:'DE'}},secondaryLocations:[{location:'Sofia',address:{addressCountry:'BG'}}],
      descriptionPlain:'API testing',compensation:{summaryComponents:[{compensationType:'Salary',currencyCode:'EUR',interval:'1 YEAR',minValue:50000,maxValue:60000}]}}
   ]});
 };
 const result=await collect(source,request);
 assert.equal(result.complete,true);
 assert.equal(result.jobs.length,1);
 const [vacancy]=result.jobs;
 assert.equal(vacancy.sourceId,2);
 assert.equal(vacancy.mode,'remote');
 assert.deepEqual(vacancy.countries,['DE','BG']);
 assert.deepEqual(vacancy.salary,{min:50000,max:60000,currency:'EUR',period:'year',kind:'unknown'});
 await assert.rejects(collect(source,async()=>JSON.stringify({jobs:[{}]})),/Unexpected format/);
});
test('Telegram registers Ashby boards and finds vacancies already in the catalog',async()=>{
 const db=setup();
 try {
   const messages=[];
   const commands=new Commands(db,{send:async (_owner,text,markup)=>messages.push({text,markup})},{});
   const send=text=>commands.handle({message:{chat:{id:42,type:'private'},from:{id:42},text}});
   await send('/source ashby DemoBoard');
   const source=db.all('sources').find(entry=>entry.type==='ashby');
   assert.equal(source.board,'DemoBoard');
   const vacancy=job(1,{sourceId:source.id,description:'Playwright'});
   db.ingest([vacancy],source,[]);
   await send('/add browser tests | QA Engineer');
   await send('/find 2 1 playwright');
   assert.match(messages.at(-1).text,/Senior QA Engineer/);
   assert.match(messages.at(-1).markup.inline_keyboard[0][0].callback_data,/^dialog /);
   await send('/version');
   assert.match(messages.at(-1).text,/^Job Scout \d+\.\d+\.\d+$/);
 } finally {db.close();}
});
test('Adzuna searches a single market and preserves the redirect attribution',async()=>{
 const previousId=process.env.ADZUNA_APP_ID;
 const previousKey=process.env.ADZUNA_APP_KEY;
 process.env.ADZUNA_APP_ID='fixture-id';
 process.env.ADZUNA_APP_KEY='fixture-key';
 try {
   const source={id:2,type:'adzuna',market:'gb',query:'QA Engineer',name:'Adzuna GB'};
   const result=await collect(source,async raw=>{
     const url=new URL(raw);
     assert.equal(url.pathname,'/v1/api/jobs/gb/search/1');
     assert.equal(url.searchParams.get('what'),'QA Engineer');
     assert.equal(url.searchParams.get('app_key'),'fixture-key');
     return JSON.stringify({results:[{
       title:'QA Engineer',redirect_url:'http://adzuna.co.uk/jobs/land/ad/123?utm_source=fixture',
       description:'Browser testing',salary_is_predicted:1,salary_max:40000
     }]});
   });
   assert.equal(result.complete,false);
   assert.equal(result.jobs[0].applyUrl,'https://adzuna.co.uk/jobs/land/ad/123?utm_source=fixture');
   assert.equal(result.jobs[0].salary,null);
   assert.deepEqual(result.jobs[0].countries,['GB']);
 } finally {
   if(previousId===undefined) delete process.env.ADZUNA_APP_ID;
   else process.env.ADZUNA_APP_ID=previousId;
   if(previousKey===undefined) delete process.env.ADZUNA_APP_KEY;
   else process.env.ADZUNA_APP_KEY=previousKey;
 }
});
test('remote eligibility distinguishes office location, restrictions and missing data',()=>{
 const search={...defaultSearch,remoteFrom:'BG',unknown:'reject'};
 assert.equal(matches(job(1,{mode:'remote',countries:['BG']}),search),false);
 assert.equal(matches(job(2,{mode:'remote',description:'US only'}),{...search,unknown:'allow'}),false);
 assert.equal(matches(job(3,{mode:'remote',description:'EU only'}),search),true);
 assert.equal(matches(job(4,{mode:'remote',remoteCountries:['Bulgaria']}),search),true);
 assert.equal(matches(job(5,{mode:'onsite',remoteCountries:['BG']}),search),false);
 assert.equal(matches(job(6,{location:'London',countries:['GB']}),{...defaultSearch,regions:['eea']}),false);
 assert.equal(matches(job(7,{location:'Remote, US only'}),{...search,unknown:'allow'}),false);
 assert.equal(matches(job(8,{description:'We provide relocation support.'}),{...defaultSearch,mobility:'relocation',unknown:'reject'}),true);
});
test('salary equivalence is opt-in and keeps the declared currency and salary kind',()=>{
 const vacancy=job(1,{salary:{max:60000,currency:'EUR',period:'year',kind:'gross'}});
 const search=setField({...defaultSearch,unknown:'reject'},'salary','5000 EUR month gross equivalent');
 assert.equal(matches(vacancy,search),true);
 assert.equal(matches(vacancy,{...search,salaryCurrency:'GBP'}),false);
 assert.equal(matches(vacancy,{...search,salaryEquivalent:false}),false);
});
test('catalog migration indexes old vacancies and preserves actions and open publications',()=>{
 const dir=mkdtempSync(join(tmpdir(),'job-scout-catalog-')), path=join(dir,'jobs.sqlite');
 let db;
 try {
   const legacy=new DatabaseSync(path);
   legacy.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL,first_seen INTEGER NOT NULL);
     CREATE TABLE sources(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
     INSERT INTO sources VALUES(1,'{"enabled":true,"type":"ashby"}'),(2,'{"enabled":true,"type":"lever"}');`);
   const vacancy=job(1,{description:'Playwright regression testing',applyUrl:'https://example.com/role/1'});
   legacy.prepare('INSERT INTO jobs VALUES(?,?,?)').run(vacancy.id,JSON.stringify(vacancy),1);
   legacy.close();
   db=new Store(path,{owner:'42',confirmOwner:'42'});
   assert.equal(db.catalog({...defaultSearch,enabled:false},1,5,'playwright').jobs[0].id,vacancy.id);
   db.ingest([vacancy],db.get('sources',1),[],true);
   db.ingest([job(2,{sourceId:2,applyUrl:vacancy.applyUrl})],db.get('sources',2),[]);
   assert.equal(db.stats().jobs,1);
   assert.equal(db.getJob(vacancy.id).description,'Playwright regression testing');
   db.setJobAction(vacancy.id,'saved');
   db.ingest([],db.get('sources',1),[],true);
   assert.equal(db.getJob(vacancy.id).active,true);
   assert.equal(db.catalog(defaultSearch,1,5,'playwright').jobs.length,0);
   db.remove('sources',2);
   assert.equal(db.catalog(defaultSearch).jobs.length,0);
   assert.equal(db.trackedJobs('saved')[0].active,false);
 } finally {db?.close();rmSync(dir,{recursive:true});}
});
test('catalog paginates old matches and enrichment can enqueue a previously ineligible vacancy',()=>{
 const db=setup();
 try {
   const search={...defaultSearch,remoteFrom:'BG',unknown:'reject'};
   const vacancy=job(1,{mode:'remote'});
   db.ingest([vacancy,job(2),job(3)],db.get('sources',1),[search]);
   assert.equal(db.pending().length,0);
   const page=db.catalog(defaultSearch,1,2);
   assert.equal(page.jobs.length,2);
   assert.equal(page.hasMore,true);
   assert.equal(db.catalog(defaultSearch,2,2).jobs.length,1);
   db.ingest([{...vacancy,remoteCountries:['BG']}],db.get('sources',1),[search]);
   assert.equal(db.pending()[0].id,vacancy.id);
   db.setJobAction(vacancy.id,'hidden');
   assert.equal(db.catalog(search).jobs.length,0);
 } finally {db.close();}
});
test('daily digest observes local time and marks one delivery per day',async()=>{
 const db=setup();
 try {
   db.patch({timezone:'Europe/Sofia',deliveryMode:'daily'});
   db.ingest([job(1)],db.get('sources',1),db.all('searches'));
   const messages=[];
   const engine=new Engine(db,{send:async (_owner,text)=>messages.push(text)});
   await engine.deliverDigest(db.config(),new Date('2026-01-02T06:59:00Z'));
   assert.equal(messages.length,0);
   await engine.deliverDigest(db.config(),new Date('2026-01-02T07:00:00Z'));
   assert.match(messages[0],/Daily digest/);
   assert.equal(db.pending().length,0);
   db.ingest([job(2)],db.get('sources',1),db.all('searches'));
   await engine.deliverDigest(db.config(),new Date('2026-01-02T12:00:00Z'));
   assert.equal(messages.length,1);
   assert.equal(db.pending().length,1);
   await engine.deliverDigest(db.config(),new Date('2026-01-03T07:00:00Z'));
   assert.equal(messages.length,2);
 } finally {db.close();}
});
test('vacancy message omits missing fields and displays a known salary',()=>{
 const missing=jobMessage(job(1,{salary:{max:null}}),['QA']);
 assert.doesNotMatch(missing,/Company:|Location:|Format:|Salary:/);
 const known=jobMessage(job(2,{company:'Example',location:'Sofia',mode:'hybrid',salary:{max:3000,currency:'EUR',period:'month',kind:'net'}}),['QA']);
 assert.match(known,/Company: Example\nLocation: Sofia\nFormat: Hybrid\nSalary: up to 3,000 EUR \/ month \(net\)/);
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
 const db=setup();const e=new Engine(db,{},async()=>{db.put('sources',1,{...db.get('sources',1),enabled:false});return {jobs:[job()]};});
 await e.scan();assert.equal(db.stats().jobs,0);db.close();
});
test('scan mutex prevents overlapping source requests',async()=>{
 const db=setup();let unblock;const gate=new Promise(r=>{unblock=r;});let calls=0;
 const e=new Engine(db,{},async()=>{calls++;await gate;return {jobs:[]};});
 const run=e.scan();assert.equal(await e.scan(),'Scan already running.');unblock();await run;assert.equal(calls,1);db.close();
});
test('Telegram long polling aborts promptly for Docker SIGTERM shutdown',async()=>{
 const tg=new Telegram('123:SECRET',(_,options)=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')))));
 const pending=tg.call('getUpdates');tg.abortPolling();
 await assert.rejects(pending,/network error or timeout/);
});

test('pronouns do not block worldwide roles and explicit country limits apply with unknown mode',async()=>{
  const {score}=await import('../src/services/score.js');
  const profile={country:'BG'};
  assert.equal(score(job(1,{mode:'remote',description:'Remote worldwide. Contact us only by email.'}),profile).blocked,false);
  assert.equal(score(job(2,{mode:'unknown',remoteCountries:['DE']}),profile).blocked,true);
});

test('starter and QA profession recognise automation and avoid adjacent industries',()=>{
 for(const search of [defaultSearch,{...defaultSearch,role:'qa',keywords:[]}]){
   for(const title of ['QA Manual','QA Automation Engineer','Mobile SDET','AQA Lead','Software Developer in Test'])
     assert.ok(matches(job(1,{title}),search),title);
   for(const title of ['Audiobook QA Specialist','Electrical Engineering QA Reviewer','Accountant'])
     assert.ok(!matches(job(1,{title}),search),title);
 }
 assert.equal(matches(job(1,{title:'Mobile SDET'}),{...defaultSearch,keywords:['Manual QA']}),false);
});

test('QA title regression matrix covers 70 relevant and 30 unrelated synthetic titles',()=>{
  const testing=['QA Manual','Automation QA Engineer','QA Automation Engineer','Mobile SDET','AQA Lead',
    'Software Developer in Test','Quality Assurance Analyst','Manual Tester','Software Test Engineer',
    'Software Development Engineer in Test','Automation Tester','Software Tester','Software Engineer in Test','Test Automation Engineer'];
  const unrelated=['Accountant','Audiobook QA Specialist','Electrical Engineering QA Reviewer','Manufacturing QA Specialist',
    'Java Developer','QACloud Developer','Customer Support Manager','Software Engineer','Manual Writer','Test Technician'];
  for(const name of testing) for(const prefix of ['Junior','Middle','Senior','Lead','Remote'])
    assert.ok(matches(job(1,{title:prefix+' '+name}),defaultSearch),name);
  for(const name of unrelated) for(const prefix of ['Junior','Senior','Remote'])
    assert.equal(matches(job(1,{title:prefix+' '+name}),defaultSearch),false,name);
});

test('incremental imports keep different listings that reuse a single apply form',t=>{
 const db=setup();t.after(()=>db.close());
 const source=db.get('sources',1),applyUrl='https://example.org/careers';
 for(const id of [1,2]) db.ingest([job(id,{applyUrl,title:'QA Engineer '+id})],source,[]);
 assert.equal(db.catalog(defaultSearch).jobs.length,2);
 assert.ok(matches(job(3,{title:'Data Quality Analyst / Data Tester'}),defaultSearch));
});
