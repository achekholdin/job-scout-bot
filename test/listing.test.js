import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHtml} from '../src/sources.js';
import {pay,linkFor} from '../src/services/listing.js';
import {jobActions,jobMessage} from '../src/telegram.js';
import {score} from '../src/services/score.js';
import {collect,plain} from '../src/sources.js';
import {normalizeJob} from '../src/core.js';
import {mergePublications} from '../src/services/catalog.js';

test('preserve Lever headings, list boundaries and commitment',async()=>{
  assert.equal(plain('<h2>Requirements</h2><ul><li>Java</li><li>SQL</li></ul>'),'Requirements\n• Java\n• SQL');
  const post={text:'QA Engineer (remote)',hostedUrl:'https://example.org/1',categories:{commitment:'Full-time'},
    lists:[{text:'Your profile:',content:'<li>SQL</li>'},{text:'You will be:',content:'<li>Testing</li>'}]};
  const {jobs:[j]}=await collect({type:'lever',board:'demo'},async()=>JSON.stringify([post]));
  assert.equal(j.employmentType,'Full-time');
  assert.equal(j.mode,'remote');
  assert.deepEqual(sections(j.description,'ru').map(s=>s.body),['• SQL','• Testing']);
  const title='QA Engineer (not remote)';
  assert.equal(normalizeJob({title,url:j.url}).mode,'');
});

test('merged regional evidence keeps explicit restrictions',()=>{
  const rich={sourceId:1,description:'QA',mode:'remote'};
  const other={sourceId:2,worldwide:true,timezoneRestrictions:['+1']};
  const merge=()=>mergePublications([{job:rich,lastSeen:90},{job:other,lastSeen:70}],new Set([1,2]));
  assert.equal(merge().worldwide,true);
  assert.deepEqual(merge().timezoneRestrictions,['+1']);
  rich.remoteCountries=['FR'];
  assert.equal(merge().worldwide,undefined);
});

test('structured offers preserve lower, upper, exact and range semantics',()=>{
  for(const [fields,text] of [[{minValue:2},'from 2'],[{maxValue:4},'up to 4'],[{value:3},'3'],[{minValue:2,maxValue:4},'2–4']]){
    const data={'@type':'JobPosting',title:'QA',baseSalary:{currency:'EUR',value:fields}};
    const [j]=parseHtml('<script type="application/ld+json">'+JSON.stringify(data)+'</script>',{url:'https://example.org'});
    assert.equal(pay(j.salary),text+' EUR');
  }
});
test('remote conflict, partial salary, long links and closed jobs',()=>{
  const j={title:'QA',mode:'remote',remoteCountries:['DE'],salary:{min:2500,max:4000,currency:'EUR',period:'month',kind:'net'},
    url:'https://example.org',applyUrl:'https://example.org/'+'x'.repeat(3100)};
  assert.equal(score(j,{country:'BG'}).blocked,true);
  assert.equal(score(j,{minimum:'3500 EUR month net'}).value,50);
  assert.equal(linkFor(j),j.url);
  assert.match(jobMessage(j,[]),/Remote from: DE/);
  assert.ok(!jobActions({...j,active:false}).inline_keyboard.flat().some(b=>b.url||b.text==='Mark applied'));
});

import {countries,when,fitLabel} from '../src/services/listing.js';
test('localized offer units, country and time zone',()=>{
  const s={min:2500,max:4000,period:'month',currency:'EUR',kind:'net'};
  assert.match(pay(s,'ru'),/2.500–4.000 EUR \/ месяц \(на руки\)/);
  assert.match(pay(s,'bg'),/месец \(нето\)/);
  assert.match(countries({remoteCountries:['DE']},'ru'),/Германия/);
  assert.match(when('2026-01-01T23:00Z',{language:'ru',timezone:'Europe/Sofia'}),/2 янв/);
  assert.match(fitLabel({label:'94% match · 100% data'},'bg'),/съвпадение/);
});

import {sendReply,confirmReply} from '../src/services/replies.js';
test('rejected edits rebind controls, ambiguous edits never resend',async()=>{
  let sends=0;
  const tg={async call(){throw {status:400}},async send(){sends++;return {message_id:12}}};
  const item={id:-1,text:'Card',replace:5};
  const plan={items:[item],dialog:{controlsId:-1}};
  confirmReply(plan,await sendReply(tg,1,item));
  assert.equal(plan.dialog.controlsId,12);
  tg.call=async()=>{throw {uncertain:true}};
  await assert.rejects(sendReply(tg,1,item));
  assert.equal(sends,1);
});

import {sections,evidence,changes} from '../src/services/evidence.js';
test('heading extraction retains source evidence, handles late requirements and separates optional skills',()=>{
  const text='About the role: '+'X'.repeat(800)+'\nRequirements:\nJavaScript\nNice to have: SQL';
  assert.deepEqual(sections(text,'ru').slice(0,2).map(b=>[b.label,b.body]),[['Требования','JavaScript'],['Будет плюсом','SQL']]);
  const j={title:'QA',description:text},career={skills:['Java','SQL']};
  assert.deepEqual(evidence(j,{career},score(j,career)).found,['SQL']);
  assert.deepEqual(sections('Unstructured text'),[]);
  assert.match(changes([{field:'salary',before:{min:100},after:{min:200}}],'ru'),/от 100 → от 200/);
});

import {accessLabel} from '../src/services/listing.js';
test('regional eligibility respects EU, EEA, ambiguous regions and contradictory text',()=>{
 const j={title:'QA',mode:'remote',location:'Sofia'};
 for(const [code,country,expected] of [['EU','BG','confirmed'],['EEA','NO','confirmed'],['EU','NO','restricted'],['EMEA','BG','Check']])
   assert.ok(accessLabel({...j,remoteCountries:[code]},country).includes(expected));
 assert.match(accessLabel({...j,description:'Remote worldwide. US only'},'BG'),/Check/);
 assert.equal(score({...j,remoteCountries:['DE']},{location:'Sofia'}).criteria[0].value,null);
});

import {languageEvidence,languageFit,languageSummary} from '../src/services/languages.js';
test('compare explicit CEFR levels for each language and alternatives',()=>{
  const job={title:'QA',description:'English B2 or German C1 required.'};
  assert.equal(languageFit(job,['English A1']),false);
  assert.equal(languageFit(job,['German B2']),false);
  assert.equal(languageFit(job,['German C1']),true);
  assert.equal(languageFit({...job,description:'English C1 required'},['English B2']),false);
});
test('distinguish language requirements, alternatives, team language and mere mentions',()=>{
 const j={title:'QA Engineer',description:'Fluent Russian or Ukrainian. English B2. German preferred. Team speaks English. Russian clients.'};
 assert.equal(languageFit(j,['Russian','English']),true);
 assert.equal(languageFit(j,['Ukrainian','English']),true);
 assert.equal(languageFit(j,['Russian']),false);
 assert.match(languageSummary(j,'ru'),/Язык команды · EN/);
 assert.match(languageSummary(j,'ru'),/RU \/ UA/);
 assert.match(languageSummary(j,'ru'),/EN B2/);
 assert.match(languageSummary(j,'ru'),/Желательно · DE/);
 assert.equal(languageFit({...j,description:'Russian clients.'},['RU']),null);
 assert.deepEqual(languageEvidence({...j,description:'Russian not required.'}),[]);
 assert.equal(languageFit({...j,description:'Требуется английский B2.'},['английский']),true);
});

import {checkListing,sourceHealth} from '../src/services/freshness.js';
test('archive markers, redirects and stale sources are separate from transport failures',async()=>{
 const j={url:'https://jobs.dou.ua/companies/demo/vacancies/123/'};
 for(const text of ['Вакансія неактивна','The vacancy has been archived','Sorry, this job has expired','Вакансия в архиве'])
   assert.match(await checkListing(j,async()=>'<h1>'+text+'</h1>'),/closed/);
 assert.match(await checkListing(j,async()=>'<script>This job has expired</script>Active'),/reachable/);
 assert.match(await checkListing(j,async(url,hosts,limit,redirect)=>{
   assert.deepEqual([...hosts],['jobs.dou.ua']);
   redirect('https://jobs.dou.ua/vacancies/');return 'List';
 }),/Redirected/);
 const source={enabled:true,lastCount:0,lastSuccess:Date.now()};
 assert.equal(sourceHealth(source),'Empty board');
 assert.equal(sourceHealth({...source,partial:true}),'Empty sample');
 assert.equal(sourceHealth({...source,lastSuccess:1}),'Stale source');
 assert.equal(sourceHealth({...source,error:'HTTP 429'}),'Source error');
});
