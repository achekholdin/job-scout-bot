import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/db.js';
import {normalizeJob,defaultSearch,evaluate} from '../src/core.js';
const job=(i=1)=>normalizeJob({title:'QA Engineer',company:'Example',url:'https://example.com/'+i});
function setup(t){
  const db=new Store(':memory:',{owner:'42'});
  t.after(()=>db.close());
  const ingest=(items,complete=false)=>db.ingest(items,db.get('sources',1),[defaultSearch],complete);
  return {db,ingest};
}
test('missing policies, EEA cities and unread navigation',t=>{
  for(const location of ['Sofia','Berlin','Paris']) assert.equal(evaluate({...job(),location},{...defaultSearch,regions:['eea']}).kind,'match');
  assert.equal(evaluate(job(),{...defaultSearch,salaryMin:2800}).kind,'incomplete');
  const {db,ingest}=setup(t);
  ingest([job(),job(2)]);
  db.viewJob(job().id);
  db.setJobAction(job(2).id,'applied');
  assert.equal(db.catalog(defaultSearch,1,5,'','match','new').jobs.length,0);
  assert.equal(db.catalog(defaultSearch,1,5,'','match',{unread:[job().id]}).jobs.length,1);
});

import {freshness,checkListing} from '../src/services/freshness.js';
test('partial scans retain jobs, full retirement and reopening are visible',async t=>{
  const {db,ingest}=setup(t);
  ingest([job()]);ingest([]);
  const status=()=>freshness(db.getJob(job().id));
  assert.equal(status(),'Active');
  ingest([],true);assert.equal(status(),'Closed');
  ingest([job()]);assert.equal(status(),'Reopened');
  assert.match(await checkListing(job(),async()=>{throw {status:410}}),/missing/);
  assert.match(await checkListing(job(),async()=>{throw {status:429}}),/verify/);
});

import {editCareer} from '../src/services/profile.js';
test('career profiles are isolated, validated and erasable',t=>{
  const {db}=setup(t);
  db.allow('77');
  const user=db.forUser('77');
  user.patch({career:editCareer({},'skills SQL, Java, SQL')});
  assert.deepEqual(user.config().career.skills,['SQL','Java']);
  assert.equal(db.config().career,undefined);
  assert.throws(()=>editCareer({},'minimum 25'));
  assert.deepEqual(editCareer(user.config().career,'skills -'),{});
});

import {score,fits} from '../src/services/score.js';
test('ranking accounts for missing data, required skills and hard search constraints',t=>{
  const {db,ingest}=setup(t);
  const p={profession:'QA Engineer',skills:['SQL']};
  const fit=score(job(),p);
  assert.equal(fit.value,50);
  assert.equal(fits(score(job(),{...p,required:['Java']}),0),false);
  ingest([job(),{...job(2),description:'SQL'}]);
  db.patch({career:p,rank:{sort:'score',min:75}});
  assert.deepEqual(db.catalog(defaultSearch).jobs.map(j=>j.id),[job(2).id]);
  assert.equal(db.catalog({...defaultSearch,exclude:['QA']}).jobs.length,0);
});

import {parseRules} from '../src/services/intelligence.js';
test('optional synonyms, grouped requirements and diagnosis share evaluation',t=>{
  const {db,ingest}=setup(t);
  const j={...job(),title:'Software Tester',description:'Python and JS'};
  const s={...defaultSearch,synonyms:true,rules:parseRules('Java | Python & JavaScript & !Lead')};
  assert.equal(evaluate(j,s).kind,'match');
  assert.equal(evaluate({...j,description:'Python JS Lead'},s).kind,'excluded');
  assert.throws(()=>parseRules('Java & '));
  ingest([j]);
  const d=db.catalog({...s,salaryMin:2000},1,5,'','match','diagnose');
  assert.equal(d.counts['No salary threshold'],1);
  assert.equal(d.partial,1);
});

import {organize} from '../src/services/organizer.js';
test('folders save a job, later reminders are claimed once and scoped',t=>{
  const {db,ingest}=setup(t);
  ingest([job()]);
  const id=job().id;
  organize({store:db,showControls(){}},'toggle '+id+' 0');
  assert.deepEqual(db.marks(id),['saved']);
  db.schedule(id,'later',Date.now()-1,'Revisit job');
  db.allow('77');
  assert.equal(db.forUser('77').dueReminder(),undefined);
  const row=db.dueReminder();
  assert.ok(db.claimReminder(row));
  assert.ok(!db.claimReminder(row));
  db.finishReminder(row,'sent');
  assert.ok(!db.dueReminder());
});

import {follow} from '../src/services/personal.js';
test('company search is exact and only opted-in savers get updates',t=>{
  const {db,ingest}=setup(t);
  ingest([job()]);
  const ui={store:db,showControls(){}};
  follow(ui,'add '+job().id);follow(ui,'on');
  const filter=db.all('searches').find(s=>s.company);
  assert.equal(evaluate({...job(),company:'Other'},filter).kind,'excluded');
  db.setJobAction(job().id,'saved');
  ingest([{...job(),mode:'remote'}]);
  assert.match(db.dueReminder().label,/mode/);
  db.setJobAction(job().id,'unsave');
  assert.ok(!db.dueReminder());
});

import {ics,calendar} from '../src/services/calendar.js';
test('meetings, automatic reminders and clean application restart',t=>{
  const {db,ingest}=setup(t);
  ingest([job()]);
  const id=job().id;
  db.patch({autoFollow:true});
  db.setJobAction(id,'applied');
  assert.ok(db.application(id).due>Date.now());
  calendar({store:db,replies:{send(){}}},'add '+id+' 2099-01-21T14:00+02:00 45 Demo');
  assert.match(ics(db.meetings()),/DTEND:20990121T124500Z/);
  db.updateApplication(id,{stage:'declined',note:'old'});
  assert.equal(db.meetings().length,0);
  assert.throws(()=>db.updateApplication(id,{due:Date.now()}));
  db.freshApplication(id);
  assert.equal(db.application(id).note,null);
  assert.equal(db.application(id).stage,'sent');
});

import {funnel,analytics} from '../src/services/analytics.js';
test('activity journal retains saves, isolates users and escapes spreadsheet cells',t=>{
  const {db,ingest}=setup(t);
  ingest([{...job(),company:'=123'}]);
  const id=job().id;
  for(const state of ['saved','unsave','applied']) db.setJobAction(id,state);
  db.updateApplication(id,{stage:'technical'});
  db.updateApplication(id,{stage:'final'});
  const data=db.events(0,Date.now()+10);
  assert.match(funnel(data),/Saves: 1/);
  assert.match(funnel(data),/Interviews: 1 /);
  db.allow('77');
  assert.equal(db.forUser('77').events(0,Date.now()+10).length,0);
  analytics({store:db,replies:{document(name,text){assert.match(text,/'=123/);}}},'7 csv');
});

import {AssessmentService} from '../src/ai.js';
import {coach} from '../src/services/coach.js';
test('interview preparation uses scoped local AI for owner and offline prompts for members',async t=>{
  const {db,ingest}=setup(t);
  ingest([job()]);
  const ai=new AssessmentService({fetcher:async(url,{body})=>{
    assert.match(JSON.parse(body).messages[0].content,/technical questions/);
    return {ok:true,json:async()=>({message:{content:'{"answer":"Practice SQL"}'}})};
  }});
  assert.match(await ai.assess(job(),{ai:true,profile:'QA'},db,'practice'),/Practice SQL/);
  db.allow('77');
  const user=db.forUser('77');
  coach({store:user,replies:{send:s=>assert.match(s,/90 days/)}},'practice '+job().id);
});

import {zipSync,strToU8} from 'fflate';
import {cv,extractCV} from '../src/services/cv.js';
test('DOCX import and confirmed skills stay personal',async t=>{
  const {db}=setup(t);
  const bytes=zipSync({'word/document.xml':strToU8('<w:document><w:p><w:t>SQL and Java</w:t></w:p></w:document>')});
  const text=await extractCV(bytes);
  assert.equal(text,'SQL and Java');
  const ui={store:db,replies:{send(){}}};
  cv(ui,'import test',{response:text});
  assert.equal(db.config().career,undefined);
  cv(ui,'skills test');
  assert.deepEqual(db.config().career.skills,['SQL','Java']);
  cv(ui,'delete test confirm');
  assert.deepEqual(db.config().resumes,[]);
});
test('PDF text extraction handles a one-page CV',async()=>{
  const stream='BT /F1 14 Tf 50 700 Td (Java Engineer) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let pdf='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((s,i)=>{xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';pdf+=(i+1)+' 0 obj\n'+s+'\nendobj\n';});
  pdf+=xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF';
  assert.match(await extractCV(strToU8(pdf)),/Java Engineer/);
});

test('low fit listings do not consume initial slots and improved profiles of jobs can qualify later',t=>{
  const {db}=setup(t);
  db.patch({career:{skills:['SQL']},rank:{alert:90}});
  const collect=items=>db.ingest(items,db.get('sources',1),[defaultSearch]);
  const low=Array.from({length:12},(_,i)=>job(i));
  assert.equal(collect([...low,{...job(20),description:'SQL'}]).queued,1);
  assert.equal(collect([{...job(1),description:'SQL'}]).queued,1);
});

import {Delivery} from '../src/services/delivery.js';
test('digest numbers resolve to job cards and instant has one website link',async t=>{
  const {db}=setup(t),sent=[];
  const delivery=new Delivery(db,{async send(to,text,m){sent.push({text,m});}},async()=>{});
  const collect=items=>db.ingest(items,{...db.get('sources',1),enabled:true},[defaultSearch]);
  db.patch({language:'ru',deliveryMode:'daily',digestTime:'00:00',quiet:'off'});
  collect([job(1),job(2)]);
  await delivery.run(db);
  assert.match(sent[0].text,/1\. QA Engineer/);
  const keys=sent[0].m.inline_keyboard[0];
  assert.equal(keys.length,2);
  for(const k of keys) assert.ok(db.getJob(k.callback_data.split(' ')[2]));
  db.patch({deliveryMode:'instant'});
  collect([job(3)]);
  await delivery.run(db);
  assert.ok(sent[1].text.includes(job(3).url));
  assert.equal(sent[1].m.inline_keyboard[0][0].callback_data,'job show '+job(3).id);
  assert.ok(!sent[1].m.inline_keyboard.flat().some(k=>k.url));
});

test('optional translation sends one source page without candidate profile or CV',async t=>{
  const {db,ingest}=setup(t);
  ingest([{...job(),description:'A'.repeat(1650)+'Second page'}]);
  db.patch({ai:true,language:'ru',profile:'private profile',resumes:[{text:'private CV'}]});
  const ui={store:db,engine:{delivery:{ai:{async assess(j,c,u,task){
    assert.equal(task,'translate');
    assert.equal(j.description,'Second page');
    assert.deepEqual(c,{ai:true,profile:'Russian'});
    return 'Перевод';
  }}}}};
  assert.equal(await coach(ui,'translate '+job().id+' 2').defer(),'Перевод');
  db.allow('77');
  assert.throws(()=>coach({...ui,store:db.forUser('77')},'translate '+job().id+' 2'),/Enable local AI/);
});
