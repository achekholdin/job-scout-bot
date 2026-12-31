import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/db.js';
import {Commands} from '../src/commands.js';
import {normalizeJob} from '../src/core.js';

function setup(t) {
  const store=new Store(':memory:',{owner:'42'});
  t.after(()=>store.close());
  store.allow('77');
  const user=store.forUser('77');
  const msg={chat:{id:77,type:'private'},from:{id:77}};
  let id=0,last;
  const tg={
    async document(to,file){last={text:file.content,id:++id};return {message_id:id};},
    async send(to,text,markup) {
      last={text,markup,id:++id};
      return {message_id:id};
    },
    async call(method,data) {
      if(method==='editMessageText') last={text:data.text,markup:data.reply_markup,id:data.message_id};
    },
  };
  const bot=new Commands(store,tg,{});
  const send=(text,reply)=>bot.handle({message:{...msg,text,reply_to_message:{message_id:reply}}});
  const click=label=>{
    const button=last.markup?.inline_keyboard.flat().find(b=>b.text===label);
    assert.ok(button,'Missing '+label+' in '+JSON.stringify(last));
    assert.ok(Buffer.byteLength(button.callback_data)<=64);
    return bot.handle({callback_query:{id:'q',message:{...msg,message_id:last.id},from:msg.from,data:button.callback_data}});
  };
  const ingest=jobs=>store.ingest(jobs,store.get('sources',1),store.all('searches'));
  return {store,user,send,click,ingest,get last(){return last;}};
}

test('changing delivery frequency cannot clear a pause or subscribe a paused user',async t=>{
  const {user,send,click}=setup(t);
  await send('/pause');
  await send('/notifications');
  await click('Daily');
  assert.equal(user.config().paused,true);
  assert.equal(user.deliveryEnabled,false);
  await send('/resume');
  await send('/pause');
  await send('/delivery instant');
  assert.equal(user.config().deliveryMode,'instant');
  assert.equal(user.config().paused,true);
});

test('filter switches are free and preview is explicit, multi-select can be edited',async t=>{
  const {user,send,click}=setup(t);
  await send('/add');
  await send('Test');
  await click('Skip');
  await click('Next');
  for(let i=0;i<8;i++){await click('Remote');await click('✓ Remote');}
  assert.equal(user.usage().used,0);
  await click('Preview jobs');
  assert.equal(user.usage().used,1);
  await click('Save search');
  assert.equal(user.all('searches').length,1);
  await click('Save anyway');
  const id=user.all('searches').at(-1).id;
  await click('Location and setup');
  await click('Work setup');
  await click('Remote');
  await click('Hybrid');
  await click('Save changes');
  await click('Location and setup');
  await click('Regions');
  await click('Europe');
  await click('Bulgaria');
  await click('Save changes');
  assert.deepEqual(user.get('searches',id).regions,['eu','bulgaria']);
  assert.deepEqual(user.get('searches',id).modes,['remote','hybrid']);
  await send('/remove '+id);
  await click('Cancel');
  assert.ok(user.get('searches',id));
  await send('/remove '+id+' confirm');
  assert.ok(user.get('searches',id));
  await click('Confirm deletion');
  assert.equal(user.all('searches').length,1);
});

test('undoing a mark leaves the other mark intact',t=>{
  const {user,ingest}=setup(t);
  const job=normalizeJob({title:'QA Engineer',url:'https://example.org/1'});
  ingest([job]);
  for(const action of ['saved','applied','unsave']) user.setJobAction(job.id,action);
  assert.equal(user.trackedJobs('saved').length,0);
  assert.equal(user.trackedJobs('applied').length,1);
  user.setJobAction(job.id,'unapply');
  assert.equal(user.trackedJobs('applied').length,0);
});

test('guided onboarding uses a profession, skills and a review before saving',async t=>{
  const ui=setup(t);
  await ui.send('/start');
  for(const label of ['Set up my search','Software development','Next']) await ui.click(label);
  await ui.send('TypeScript, React');
  for(const label of ['Next','Europe','Next','Remote','Review']) await ui.click(label);
  assert.match(ui.last.text,/Step 6 of 6/);
  assert.match(ui.last.text,/TypeScript/);
  assert.equal(ui.user.all('searches').length,1);
  await ui.send('React jobs');
  await ui.click('Save search');
  const search=ui.user.all('searches').at(-1);
  assert.equal(search.name,'React jobs');
  assert.deepEqual(search.skills,['TypeScript','React']);
  assert.deepEqual(search.modes,['remote']);
  assert.deepEqual(search.regions,['eu']);
  await ui.click('Minimum salary');
  for(const label of ['EUR','Monthly','Take-home']) await ui.click(label);
  await ui.send('2800',ui.last.id);
  assert.equal(ui.user.get('searches',search.id).salaryMin,2800);
});

test('cards return to the same query and page, undo marks and isolate views by user',async t=>{
  const ui=setup(t);
  ui.ingest(Array.from({length:7},(_,i)=>normalizeJob({title:'QA Engineer',company:'Team '+i,
    description:'Selenium',url:'https://example.org/'+i})));
  const search=ui.user.all('searches')[0];
  const query='Selenium '.repeat(10).trim();
  await ui.send('/find '+search.id+' 2 '+query);
  assert.match(ui.last.text,/page 2/);
  const title=ui.last.markup.inline_keyboard[0][0].text;
  assert.match(ui.last.text,/Team/);
  assert.equal(title,'1');
  await ui.click(title);
  assert.match(ui.last.text,/Selenium/);
  assert.ok(ui.last.markup.inline_keyboard[0][0].url.startsWith('https://'));
  await ui.click('Save');
  await ui.click('Mark applied');
  await ui.click('✓ Unsave');
  await ui.click('More');
  await ui.click('✓ Undo applied');
  await ui.click('Next job');
  await ui.click('Previous job');
  await ui.click('Back to results');
  assert.match(ui.last.text,/page 2/);
  assert.ok(ui.last.text.includes(query));
  assert.equal(ui.user.catalog(search,1,10,'','match','new').jobs.length,5);
  assert.equal(ui.store.catalog(search,1,10,'','match','new').jobs.length,7);
  assert.equal(ui.user.trackedJobs('saved').length,0);
  assert.equal(ui.user.trackedJobs('applied').length,0);
});

test('notification panel sets timezone, quiet hours and weekday digest time',async t=>{
  const ui=setup(t);
  await ui.send('/notifications');
  for(const label of ['Time zone','UTC','Notifications','Quiet hours','off','Notifications','Digest time','12:00','Weekdays only','Daily']) await ui.click(label);
  const {timezone,quiet,digestTime,weekdaysOnly,deliveryMode}=ui.user.config();
  assert.deepEqual({timezone,quiet,digestTime,weekdaysOnly,deliveryMode},
    {timezone:'UTC',quiet:'off',digestTime:'12:00',weekdaysOnly:true,deliveryMode:'daily'});
});

test('duplicate search starts disabled and changes independently',async t=>{
  const ui=setup(t);
  const original=ui.user.all('searches')[0];
  await ui.send('/filter '+original.id);
  await ui.click('Duplicate search');
  const copy=ui.user.all('searches').at(-1);
  assert.notEqual(copy.id,original.id);
  assert.equal(copy.enabled,false);
  assert.deepEqual(copy.keywords,original.keywords);
  await ui.click('Name');
  await ui.send('A new name',ui.last.id);
  assert.equal(ui.user.get('searches',copy.id).name,'A new name');
  assert.deepEqual(ui.user.get('searches',original.id),original);
});

test('excluding a company is personal, applies to new imports and can be reversed',async t=>{
  const ui=setup(t);
  const companyJob=i=>normalizeJob({title:'QA Engineer',company:i===1?'Example':'EXAMPLE',url:'https://example.org/'+i});
  ui.user.configureDelivery({quiet:'off'});
  ui.ingest([companyJob(1)]);
  await ui.send('/find');
  await ui.click('1');
  await ui.click('Save');
  await ui.click('More');
  await ui.click('Exclude company');
  await ui.click('Exclude company');
  ui.ingest([companyJob(2)]);
  const filter=ui.user.all('searches')[0];
  assert.equal(ui.user.catalog(filter).jobs.length,0);
  assert.equal(ui.user.trackedJobs('saved').length,1);
  assert.equal(ui.store.catalog(filter).jobs.length,2);
  assert.equal(ui.user.stats().pending,1);
  await ui.send('/menu');
  await ui.click('Settings');
  await ui.click('Excluded companies');
  await ui.click('Restore Example');
  assert.equal(ui.user.catalog(filter).jobs.length,2);
});

test('application details, status history, replies and follow-up are private',async t=>{
  const ui=setup(t);
  const job=normalizeJob({title:'QA Engineer',company:'One',url:'https://example.org/a'});
  ui.ingest([job]);
  await ui.send('/find');
  await ui.click('1');
  for(const label of ['Mark applied','Manage application','Change status','Interview','Edit note']) await ui.click(label);
  const prompt=ui.last.id;
  await ui.send('Wrong reply',prompt+1);
  assert.equal(ui.user.application(job.id).note,'');
  await ui.send('Panel on Friday',prompt);
  await ui.click('Edit contact');
  await ui.send('Recruiter',ui.last.id);
  await ui.click('Reminder');
  await ui.click('In 1 day');
  const details=ui.user.application(job.id);
  assert.equal(details.stage,'interview');
  assert.equal(details.note,'Panel on Friday');
  assert.equal(details.contact,'Recruiter');
  assert.ok(details.due>Date.now());
  ui.store.setJobAction(job.id,'applied');
  assert.equal(ui.store.application(job.id).stage,'sent');
  assert.equal(ui.store.application(job.id).note,null);
  await ui.send('/menu');
  await ui.click('Applications');
  await ui.click('Interview · 1');
  await ui.click('One · QA Engineer');
  await ui.click('History');
  assert.match(ui.last.text,/Interview/);
  assert.match(ui.last.text,/Sent/);
  ui.user.setJobAction(job.id,'unapply');
  assert.equal(ui.user.application(job.id),null);
  assert.throws(()=>ui.user.updateApplication(job.id,{note:'other'}),/applied/);
});

test('personal suggestions wait for approval and only change the selected search',async t=>{
  const ui=setup(t);
  const jobs=[1,2,3].map(i=>normalizeJob({title:'Senior QA Engineer '+i,url:'https://example.org/s'+i}));
  ui.ingest(jobs);
  for(const job of jobs) {
    ui.user.setJobAction(job.id,'hidden');
    ui.user.hideReason(job.id,'role');
  }
  await ui.send('/menu');
  await ui.click('My profile');
  await ui.click('My week');
  assert.match(ui.last.text,/Senior/);
  assert.deepEqual(ui.user.all('searches')[0].exclude,[]);
  await ui.click('Exclude from QA');
  assert.deepEqual(ui.user.all('searches')[0].exclude,['Senior']);
  assert.deepEqual(ui.store.all('searches')[0].exclude,[]);
});

test('language changes are per user, preserve callbacks and localize guided setup',async t=>{
  const ui=setup(t);
  await ui.send('/language ru');
  await ui.click('Главное меню');
  assert.match(ui.last.text,/Активные поиски/);
  await ui.click('Настройки');
  await ui.click('Создать поиск');
  await ui.click('QA и тестирование');
  assert.match(ui.last.text,/Шаг 2/);
  await ui.send('/language bg');
  await ui.click('Главно меню');
  assert.match(ui.last.text,/Активни търсения/);
  assert.equal(ui.store.config().language,undefined);
  await ui.send('/language en');
  await ui.click('Main menu');
  assert.match(ui.last.text,/Active searches/);
});

test('localized job actions, profile, CV, folder and tracker work in one chat',async t=>{
  const ui=setup(t);
  const j=normalizeJob({title:'QA Engineer',company:'Sample',description:'SQL',url:'https://example.com/1'});
  ui.ingest([j]);
  await ui.send('/language ru');
  await ui.send('/career skills SQL');
  await ui.send('/rank score 50 75');
  await ui.send('/cv add main SQL');
  await ui.send('/find');
  await ui.click('1');
  await ui.click('Ещё');
  await ui.click('Работа с резюме');
  await ui.click('main · 1/1');
  assert.match(ui.last.text,/SQL/);
  await ui.send('/find');
  await ui.click('1');
  await ui.click('Отметить отклик');
  await ui.click('Управление откликом');
  await ui.click('Изменить статус');
  await ui.click('Техническое интервью');
  assert.equal(ui.user.application(j.id).stage,'technical');
});

test('title first, four action rows and complete paged description',async t=>{
  const ui=setup(t);
  ui.ingest([1,2,3].map(i=>normalizeJob({title:'QA Engineer',url:'https://example.org/'+i,description:'x'.repeat(2500)+'END'})));
  await ui.send('/find');
  await ui.click(ui.last.markup.inline_keyboard.flat()[1].text);
  assert.match(ui.last.text,/^🔎 QA Engineer/);
  assert.equal(ui.last.markup.inline_keyboard.length,4);
  assert.equal(ui.last.markup.inline_keyboard.flat().length,8);
  await ui.click('Details');
  await ui.click('Full description');
  await ui.click('Next page');
  assert.match(ui.last.text,/END/);
});

test('navigation through compare and later preserves the message and page',async t=>{
  const ui=setup(t);
  ui.ingest([1,2].map(i=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/'+i})));
  await ui.send('/new');
  const message=ui.last.id;
  await ui.click(ui.last.markup.inline_keyboard[0][0].text);
  for(const action of ['Compare','Later']){
    await ui.click('More');
    await ui.click(action);
    await ui.click('Return to job');
    assert.equal(ui.last.id,message);
    assert.ok(ui.last.markup.inline_keyboard.flat().some(b=>b.text==='Next job'));
  }
  await ui.click('Back to results');
  assert.equal(ui.last.id,message);
});

test('stable review order spans pages, quick actions undo and refresh',async t=>{
  const ui=setup(t);
  ui.ingest(Array.from({length:11},(_,i)=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/'+i})));
  await ui.send('/new');
  assert.match(ui.last.text,/page 1\/3/);
  assert.equal(ui.last.markup.inline_keyboard.length,4);
  await ui.click('Quick review');
  for(let i=0;i<5;i++) await ui.click('Hide & next');
  assert.match(ui.last.text,/6 \/ 11/);
  await ui.click('Undo last action');
  assert.match(ui.last.text,/5 \/ 11/);
  assert.equal(ui.user.trackedJobs('hidden').length,4);
  await ui.click('Next job');
  await ui.click('Back to results');
  assert.match(ui.last.text,/page 2\/3/);
  await ui.click('Refresh results');
  assert.match(ui.last.text,/5 · page 1\/1/);
});

test('member dashboard is compact and independent of catalog quota',async t=>{
  const ui=setup(t);
  await ui.send('/menu');
  assert.equal(ui.last.markup.inline_keyboard.flat().length,9);
  assert.match(ui.last.text,/Active applications: 0/);
  assert.equal(ui.user.usage().used,0);
  await ui.click('My profile');
  await ui.click('Statistics');
  assert.match(ui.last.text,/Last 30 days/);
});

test('quick filters use a draft and explicit apply without modifying the search',async t=>{
  const ui=setup(t);
  const original=ui.user.all('searches')[0];
  ui.ingest(['remote','hybrid'].map(mode=>normalizeJob({title:'QA Engineer '+mode,mode,url:'https://example.org/'+mode})));
  await ui.send('/find');
  await ui.click('Filters');
  await ui.click('Remote');
  assert.equal(ui.user.usage().used,1);
  await ui.click('Show results');
  assert.match(ui.last.text,/QA Engineer remote/);
  assert.doesNotMatch(ui.last.text,/QA Engineer hybrid/);
  assert.deepEqual(ui.user.all('searches')[0],original);
  await ui.click('Filters');
  await ui.click('Save search fields as copy');
  assert.equal(ui.user.all('searches')[1].enabled,false);
});

test('organizer offers explicit folder retention and comparison by criteria',async t=>{
  const ui=setup(t);
  const j=normalizeJob({title:'QA Engineer',company:'Test',url:'https://example.org/c'});
  ui.ingest([j]);
  await ui.send('/find');
  for(const a of ['1','More','Folders','Favorites · 0','Return to job','✓ Unsave','Remove everywhere']) await ui.click(a);
  assert.deepEqual(ui.user.config().folders[0].ids,[]);
  await ui.click('More');await ui.click('Compare');
  assert.match(ui.last.text,/Salary\n1\. —/);
  await ui.send('/folder rename 1 Test');
  await ui.click('Test · 0');
  await ui.click('Delete folder');
  await ui.click('Confirm deletion');
  assert.deepEqual(ui.user.config().folders,[]);
});

import {localTime} from '../src/services/calendar.js';
test('interview picker schedules only after confirmation and flags disabled alerts',async t=>{
  assert.equal(localTime('2026-03-29','03:30','Europe/Sofia'),null);
  assert.equal(localTime('2026-10-25','03:30','Europe/Sofia'),null);
  const ui=setup(t);
  const job=normalizeJob({title:'QA Engineer',url:'https://example.org/i'});
  ui.ingest([job]);ui.user.setJobAction(job.id,'applied');
  await ui.send('/track');
  for(const label of ['All applications','QA Engineer','Schedule interview']) await ui.click(label);
  await ui.click(ui.last.markup.inline_keyboard[0][1].text);
  await ui.click('14:00');await ui.click('60 min');
  assert.equal(ui.user.meetings().length,0);
  await ui.click('Confirm');
  assert.equal(ui.user.meetings().length,1);
  assert.match(ui.last.text,/Notifications are off/);
  await ui.send('/calendar');
  assert.match(ui.last.text,/14:00/);
});

test('display settings are confirmed, isolated, resettable and bound to the current controls',async t=>{
  const ui=setup(t);
  const jobs=Array.from({length:11},(_,i)=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/'+i,
    salary:{max:4500,currency:'EUR'},company:'Example',description:'Original text'}));
  ui.ingest(jobs);
  await ui.send('/display');
  for(const a of ['Cards','10','Compact','✓ Salary']) await ui.click(a);
  assert.equal(ui.user.config().display,undefined);
  await ui.click('Save');
  assert.equal(ui.store.config().display,undefined);
  await ui.click('Find jobs');
  assert.match(ui.last.text,/1 \/ 11/);
  assert.doesNotMatch(ui.last.text,/EUR|Original text/);
  await ui.click('Details');
  assert.match(ui.last.text,/EUR/);
  await ui.click('View job');
  await ui.click('Back to results');
  assert.equal(ui.last.markup.inline_keyboard[1].length,5);
  await ui.send('/display');await ui.click('Reset');await ui.click('Save');
  assert.equal(ui.user.config().display.size,5);
});

test('Details and Full description show clean text without repeating the source',async t=>{
  const ui=setup(t);
  ui.ingest([normalizeJob({title:'QA Engineer',url:'https://example.org/xebia',source:'Xebia CEE',company:'Xebia CEE',
    description:'<p class="x_x_MsoNormal">Engineering<span lang="EN-US">&nbsp;partner</span></p><p>'+
      'Testing &amp; Automation. '.repeat(85)+'</p>'})]);
  await ui.send('/find');
  await ui.click('1');
  await ui.click('Details');
  assert.equal(ui.last.text.match(/Xebia CEE/g)?.length,1);
  assert.match(ui.last.text,/Engineering partner\nTesting & Automation/);
  for(const label of ['Full description','Next page']){
    await ui.click(label);
    assert.match(ui.last.text,/Testing & Automation/);
    assert.doesNotMatch(ui.last.text,/<[^>]*>|&nbsp;|&amp;|MsoNormal/);
  }
});

test('menu resumes the current slot, original vacancy text survives localization in all three languages',async t=>{
  const ui=setup(t);
  ui.ingest([1,2,3].map(i=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/resume/'+i,
    company:'Company',description:'Requirements:\nSave\nCalendar\n'+('🙂'.repeat(2400))})));
  for(const [lang,more,menu,resume,details,full] of [
    ['en','More','Main menu','Continue browsing','Details','Full description'],
    ['ru','Ещё','Главное меню','Продолжить просмотр','Подробнее','Полное описание'],
    ['bg','Още','Главно меню','Продължи прегледа','Подробности','Цялото описание']
  ]){
    await ui.send('/language '+lang);
    await ui.send('/find');
    await ui.click('2');
    const before=ui.last.text;
    for(const action of [more,menu,resume]) await ui.click(action);
    assert.equal(ui.last.text,before);
    await ui.click(details);await ui.click(full);
    assert.match(ui.last.text,/Save\nCalendar/);
    assert.ok(ui.last.text.length<4000);
    assert.ok(ui.last.text.isWellFormed());
  }
});
test('display choices handle long pages and preserve access to partial results',async t=>{
  const ui=setup(t);
  ui.ingest(Array.from({length:10},(_,i)=>normalizeJob({title:'QA Engineer '+'A'.repeat(230),url:'https://example.org/'+i,location:'x'.repeat(200),company:'zz'.repeat(75)})));
  ui.user.patch({display:{size:10,density:'detailed'}});
  await ui.send('/find');
  assert.ok(ui.last.text.length<4000);
  assert.match(ui.last.text,/10\. QA Engineer/);
  await ui.click('10');assert.match(ui.last.text,/10 \/ 10/);
});

test('closed cleanup is confirmed and leaves applications, and overdue follow-ups stay visible',async t=>{
  const ui=setup(t);
  const j=normalizeJob({title:'QA Engineer',url:'https://example.org/closed'});
  ui.ingest([j]);
  ui.user.setJobAction(j.id,'saved');
  ui.user.setJobAction(j.id,'applied');
  ui.user.updateApplication(j.id,{due:Date.now()-1000});
  ui.store.ingest([],ui.store.get('sources',1),[],true);
  await ui.send('/saved');await ui.click('Remove closed listings');
  assert.equal(ui.user.savedCount(),1);
  await ui.click('Confirm deletion');
  assert.equal(ui.user.savedCount(),0);
  assert.ok(ui.user.application(j.id));
  await ui.send('/track');await ui.click('Needs attention · 1');
  assert.match(ui.last.text,/Overdue/);
});

test('changing period keeps temporary conditions and a shared apply form preserves both roles',async t=>{
  const x=setup(t);
  x.ingest(['remote','onsite'].map(mode=>normalizeJob({title:'QA Engineer '+mode,mode,
    url:'https://example.org/'+mode,applyUrl:'https://example.org/careers'})));
  await x.send('/find');
  assert.match(x.last.text,/2 · page/);
  for(const label of ['Filters','Remote','Show results','Filters','Period','Last 24 hours']) await x.click(label);
  assert.match(x.last.text,/1 · page/);
  assert.doesNotMatch(x.last.text,/onsite/);
});
test('calendar rejects overflow without overwriting an interview',async t=>{
  const x=setup(t),job=normalizeJob({title:'QA Engineer',url:'https://example.org/1'});
  x.ingest([job]);x.user.setJobAction(job.id,'applied');
  for(const d of ['29','31']) await x.send('/calendar add '+job.id+' 2032-02-'+d+'T12:00+02:00 60 Test');
  assert.equal(x.user.meetings()[0].start,Date.parse('2032-02-29T10:00Z'));
});

test('large result sets keep order outside the dialog and honour profile restrictions',async t=>{
  const x=setup(t);
  x.ingest(Array.from({length:160},(_,i)=>normalizeJob({title:'QA Engineer '+i,
    url:'https://example.org/'+i,description:i%8?'SQL':'PHP'})));
  x.user.patch({career:{required:['SQL'],skills:['Java']}});
  await x.send('/find');
  assert.match(x.last.text,/140 · page/);
  const state=await x.user.withDialog('77',s=>s.state);
  assert.ok(state.browse.snapshot);
  assert.ok(JSON.stringify(state).length<3000);
  await x.click('Next page');
  await x.click('1');
  assert.ok(x.last.text.includes(x.user.getJob(state.browse.ids[5]).title));
  await x.click('Back to results');
  assert.match(x.last.text,/page 2/);
});

test('list distinguishes discovery from publication and surfaces applied filters',async t=>{
  const x=setup(t);
  x.ingest([normalizeJob({title:'QA Tester',mode:'remote',url:'https://example.org/list',publishedAt:'2020-03-03'})]);
  await x.send('/day');
  for(const label of ['Filters','Remote','Show results']) await x.click(label);
  assert.match(x.last.text,/Found in 24h/);
  assert.match(x.last.text,/⚙ Remote/);
  assert.match(x.last.text,/Published.*2020/);
});

test('review ends on the last job with undo and a preview count does not mark it viewed',async t=>{
  const x=setup(t),job=normalizeJob({title:'QA Tester',mode:'remote',url:'https://example.org/end'});
  x.ingest([job]);await x.send('/new');
  for(const a of ['Filters','Remote','Count matches']) await x.click(a);
  assert.match(x.last.text,/Matches · 1/);
  for(const a of ['Show results','Quick review','Hide & next']) await x.click(a);
  assert.match(x.last.text,/Review complete/);
  assert.ok(!x.last.markup.inline_keyboard.flat().some(b=>b.text==='Hide & next'));
  await x.click('Undo last action');
  assert.ok(!x.user.marks(job.id).includes('hidden'));
  assert.match(x.last.text,/QA Tester/);
});

test('changing application stage replaces only automatic reminders',t=>{
  const x=setup(t),job=normalizeJob({title:'QA Tester',url:'https://example.org/reminder'});
  x.ingest([job]);x.user.patch({autoFollow:true});
  x.user.setJobAction(job.id,'applied');
  assert.ok(x.user.application(job.id).due);
  x.user.updateApplication(job.id,{stage:'offer'});
  assert.equal(x.user.application(job.id).due,null);
  const due=Date.now()+7200000;
  x.user.updateApplication(job.id,{due});
  x.user.updateApplication(job.id,{stage:'technical'});
  x.user.updateApplication(job.id,{stage:'offer'});
  assert.equal(x.user.application(job.id).due,due);
});
test('empty results provide diagnostic navigation',async t=>{
  const x=setup(t);
  await x.send('/find');
  await x.click('Search diagnostics');
  assert.ok(x.last.text.includes('QA'));
});
test('old QA settings remain intact while trying broader criteria',async t=>{
  const x=setup(t);
  const s=x.user.all('searches')[0];
  const keywords=['QA Engineer','Manual QA','Quality Assurance','QA Tester','Senior QA'];
  x.user.put('searches',s.id,{...s,keywords});
  await x.send('/filter '+s.id);
  await x.click('Try expanded QA in a copy');
  const copy=x.user.all('searches').find(v=>v.id!==s.id);
  assert.equal(copy.enabled,false);
  assert.ok(copy.keywords.includes('AQA'));
  assert.deepEqual(x.user.get('searches',s.id).keywords,keywords);
});

test('custom salary accepts only a reply to this prompt and remains temporary',async t=>{
  const x=setup(t);
  const original=x.user.all('searches')[0];
  x.ingest([3000,4000].map(min=>normalizeJob({title:'QA Engineer '+min,url:'https://example.org/'+min,
    salary:{min,period:'month',currency:'EUR',kind:'net'}})));
  await x.send('/find');await x.click('Filters');await x.click('Custom amount');
  const prompt=x.last.id;
  await x.send('3500',prompt+1);
  assert.match(x.last.text,/latest prompt/);
  await x.send('3500',prompt);await x.click('Show results');
  assert.match(x.last.text,/QA Engineer 4000/);
  assert.doesNotMatch(x.last.text,/QA Engineer 3000/);
  assert.deepEqual(x.user.all('searches')[0],original);
});
