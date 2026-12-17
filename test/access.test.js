import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/db.js';
import {Commands} from '../src/commands.js';
import {Engine} from '../src/engine.js';
import {normalizeJob} from '../src/core.js';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'scout-access-'));
  const path=join(dir,'jobs.sqlite');
  const open=()=>new Store(path,{owner:'42'});
  let store=open();
  const messages=[],calls=[];
  const tg={
    async send(to,text,markup) {
      messages.push({to,text,markup});
      return {message_id:messages.length};
    },
    async call(method,data) { calls.push({method,data}); }
  };
  const engine=new Proxy({}, {get(){throw Error('Owner engine called');}});
  let bot=new Commands(store,tg,engine);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {
    path,tg,messages,calls,get store(){return store;},
    restart(){store.close(); store=open(); bot=new Commands(store,tg,engine);},
    message(id,text,chat=id,type='private') {
      return bot.handle({message:{chat:{id:chat,type},from:{id},text}});
    },
    click(id,data,chat=id,messageId=messages.length) {
      return bot.handle({callback_query:{id:'query',from:{id},message:{chat:{id:chat,type:'private'},message_id:messageId},data}});
    }
  };
}

test('no public registration, mismatched senders and group messages are ignored', async t=>{
  const bot=setup(t);
  await bot.message(77,'/start');
  await bot.message(77,'/allow 77');
  await bot.message(42,'/allow 77',77);
  await bot.message(42,'/allow 77',42,'group');
  await bot.click(77,'scan',42);
  await bot.click(42,'allow 77',77);
  assert.deepEqual(bot.messages,[]);
  assert.deepEqual(bot.calls,[]);
  await bot.click(42,'allow 77');
  for(const id of ['42','-1','0','77 88','0077','1e3','9007199254740993']) {
    await bot.message(42,'/allow '+id);
  }
  await bot.message(42,'/revoke 42');
  assert.deepEqual(bot.store.users(),[]);
  assert.equal(bot.store.forUser('42').role,'owner');
  assert.equal(bot.store.forUser('77'),null);
});

test('owner grants a distinct account once, settings and searches stay scoped after restart',async t=>{
  const bot=setup(t);
  bot.store.patch({profile:'private owner profile',ai:true,timezone:'Asia/Tokyo'});
  await bot.message(42,'/allow 77');
  await bot.message(42,'/allow 77');
  assert.equal(bot.messages.length,2);
  assert.ok(bot.messages.every(m=>m.to==='42'));
  await bot.message(42,'/users');
  assert.match(bot.messages.at(-1).text,/77.*участник/);
  const member=bot.store.forUser('77');
  assert.equal(member.role,'member');
  assert.equal(member.config().profile,'');
  assert.equal(member.config().ai,false);
  assert.equal(member.all('searches').length,1);
  const search=member.all('searches')[0];
  assert.notEqual(search.id,1);
  await bot.message(77,'/set 1 name Stolen');
  await bot.message(77,'/remove 1');
  await bot.message(77,'/set '+search.id+' name Member QA');
  await bot.message(77,'/pause');
  await bot.message(77,'/timezone Europe/London');
  assert.equal(bot.store.get('searches',1).name,'QA');
  assert.equal(bot.store.get('searches',search.id),undefined);
  assert.equal(bot.store.config().paused,false);
  assert.equal(bot.store.config().timezone,'Asia/Tokyo');
  bot.restart();
  assert.equal(bot.store.forUser('77').config().paused,true);
  assert.equal(bot.store.forUser('77').config().timezone,'Europe/London');
  await bot.message(77,'/searches');
  assert.equal(bot.messages.at(-1).to,'77');
  assert.match(bot.messages.at(-1).text,/Member QA/);
});

test('members cannot invoke operator commands through text, callbacks or the store',async t=>{
  const bot=setup(t);
  bot.store.allow('77');
  const before=bot.store.botConfig();
  const member=bot.store.forUser('77');
  for(const cmd of ['scan','interval 30','source email','sources','coverage','addcompany','status',
    'allow 88','revoke 42','users','ai on','profile test','SCAN@my_bot']) {
    await bot.message(77,'/'+cmd);
    assert.match(bot.messages.at(-1).text,/недоступна/);
    await bot.click(77,cmd);
    assert.match(bot.messages.at(-1).text,/недоступна/);
  }
  assert.equal(member.patchBot,undefined);
  assert.equal(member.allow,undefined);
  assert.throws(()=>member.all('sources'),/Invalid table/);
  assert.throws(()=>member.remove('sources',1),/Invalid table/);
  assert.deepEqual(bot.store.botConfig(),before);
  assert.equal(bot.store.forUser('88'),null);
  await bot.message(77,'/menu');
  const menu=bot.messages.at(-1).markup.inline_keyboard.flat().map(b=>b.callback_data);
  assert.ok(menu.includes('find'));
  assert.ok(!menu.includes('scan'));
  await bot.message(77,'/help');
  assert.doesNotMatch(bot.messages.at(-1).text,/\/allow|\/scan|\/status|\/source/);
  assert.ok(bot.messages.every(m=>m.to==='77'));
});

test('members can search and mark public jobs, private jobs stay hidden even by ID',async t=>{
  const bot=setup(t);
  const job=normalizeJob({title:'QA Engineer PublicRole',url:'https://example.com/1'});
  const mailId=bot.store.add('sources',{type:'email',enabled:true});
  bot.store.ingest([job],bot.store.get('sources',1),[]);
  bot.store.ingest([{...job,title:'QA Engineer Confidential',email:true}],bot.store.get('sources',mailId),[]);
  const privateJob=bot.store.catalog(bot.store.get('searches',1),1,5,'Confidential').jobs[0];
  assert.equal(bot.store.canReadMailbox(mailId),true);
  await bot.message(42,'/allow 77');
  assert.equal(bot.store.canReadMailbox(mailId),false);
  await bot.message(77,'/find');
  assert.match(bot.messages.at(-1).text,/PublicRole/);
  await bot.click(77,'job show '+privateJob.id);
  await bot.click(77,'job saved '+privateJob.id);
  assert.match(bot.messages.at(-1).text,/не найдена/);
  await bot.click(77,'job saved '+job.id);
  await bot.message(77,'/saved');
  assert.match(bot.messages.at(-1).text,/PublicRole/);
  assert.doesNotMatch(JSON.stringify(bot.messages),/Confidential/);
  assert.deepEqual(bot.store.trackedJobs('saved'),[]);
  await bot.message(42,'/revoke 77');
  assert.equal(bot.store.canReadMailbox(mailId),true);
});

test('revocation cancels stale dialogs and denies old handles even after reactivation',async t=>{
  const bot=setup(t);
  bot.store.allow('77');
  const previous=bot.store.forUser('77');
  await bot.message(77,'/add');
  const old=bot.messages.at(-1).markup.inline_keyboard[0][0].callback_data;
  const prompt=bot.messages.length;
  await bot.message(42,'/revoke 77');
  const count=bot.messages.length;
  await bot.message(77,'/start');
  await bot.click(77,old,77,prompt);
  assert.equal(bot.messages.length,count);
  assert.equal(bot.calls.length,0);
  assert.throws(()=>previous.patch({paused:true}),/отозван/);
  bot.store.allow('77');
  assert.throws(()=>previous.all('searches'),/отозван/);
  await bot.click(77,old,77,prompt);
  assert.match(bot.calls.at(-1).data.text,/устарела/);
  assert.equal(bot.store.forUser('77').all('searches').length,1);
  bot.store.revoke('77');
  bot.restart();
  assert.equal(bot.store.forUser('77'),null);
});

test('revoke during a callback denies the pending action',async t=>{
  const bot=setup(t);
  bot.store.allow('77');
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  bot.tg.call=async()=>{entered.resolve();await resume.promise;};
  const action=bot.click(77,'pause');
  await entered.promise;
  await bot.message(42,'/revoke 77');
  resume.resolve();
  await action;
  bot.store.allow('77');
  assert.equal(bot.store.forUser('77').config().paused,false);
  assert.ok(bot.messages.every(m=>m.to==='42'));
});

test('failed registration leaves no account, settings, or search',t=>{
  const bot=setup(t);
  const db=new DatabaseSync(bot.path);
  try {
    db.exec(`CREATE TRIGGER reject_member BEFORE INSERT ON searches
      BEGIN SELECT RAISE(ABORT,'write failed'); END`);
    assert.throws(()=>bot.store.allow('77'),/write failed/);
    for(const table of ['users','user_settings','searches']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE user_id='77'`).get().n,0);
    }
  } finally {db.close();}
});

test('access changes during IMAP discard the result without advancing the cursor or backing off',async t=>{
  const bot=setup(t);
  const id=bot.store.add('sources',{type:'email',enabled:true,cursor:{uid:1}});
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  const engine=new Engine(bot.store,{},async()=>{started.resolve(); return finish.promise;});
  const scan=engine.scan();
  await started.promise;
  bot.store.allow('77');
  finish.resolve({jobs:[],cursor:{uid:2}});
  assert.match(await scan,/IMAP/);
  assert.equal(bot.store.get('sources',id).cursor.uid,1);
  assert.equal(bot.store.week(id).scans,0);
  bot.store.revoke('77');
  await engine.scan();
  assert.equal(bot.store.get('sources',id).cursor.uid,2);
});

test('catalog limits are personal and include previews',t=>{
  const bot=setup(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  bot.store.allow('77');
  bot.store.allow('88');
  const browse=user=>user.catalog(user.all('searches')[0]);
  for(let i=0;i<12;i++) browse(bot.store.forUser('77'));
  assert.throws(()=>browse(bot.store.forUser('77')),/Слишком много/);
  browse(bot.store.forUser('88'));
  browse(bot.store);
  now+=10000;
  browse(bot.store.forUser('77'));
});
