import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/db.js';
import {normalizeJob} from '../src/core.js';
import {Commands} from '../src/commands.js';
import {UpdateProcessor} from '../src/services/updates.js';
import {SendSlots} from '../src/services/send-slots.js';

function message(update_id,text,id=42) {
  return {update_id,message:{text,chat:{id,type:'private'},from:{id}}};
}
function click(update_id,data,message_id=1) {
  return {update_id,callback_query:{data,id:String(update_id),from:{id:42},
    message:{message_id,chat:{id:42,type:'private'}}}};
}

function setup(t, offset=0) {
  const dir=mkdtempSync(join(tmpdir(),'scout-updates-'));
  const path=join(dir,'jobs.sqlite');
  const db=new DatabaseSync(path);
  const sent=[];
  const tg={
    async send(to,text,markup) {
      sent.push({to,text,markup});
      return {message_id:sent.length};
    },
    async call(method,data) {
      if(method==='editMessageText') sent[data.message_id-1]={to:data.chat_id,text:data.text,markup:data.reply_markup};
    },
  };
  const engine={};
  let store,processor;
  function open(botId=123) {
    if (store) store.close();
    store=new Store(path,{owner:'42'});
    if (!processor && offset) store.patchBot({offset});
    processor=new UpdateProcessor(store,new Commands(store,tg,engine),tg,botId);
  }
  open();
  t.after(()=>{store.close();db.close();rmSync(dir,{recursive:true,force:true});});
  return {
    sent,tg,engine,db,open,
    get store(){return store;},
    get processor(){return processor;},
    row:id=>db.prepare("SELECT * FROM telegram_updates WHERE bot_id='123' AND update_id=?").get(id),
    receive:(...updates)=>processor.receive(updates),
    async step(){
      processor.pump();
      await Promise.all(processor.running.values());
    },
    async drain(){
      for(let i=0;i<30;i++) {
        processor.pump();
        if (!processor.running.size) return;
        await Promise.all(processor.running.values());
      }
      assert.fail('Queue did not drain');
    },
  };
}

test('continuous processing drains multiple batches without polling, preserving per-chat order',async t=>{
  const a=setup(t);
  const ids = Array.from({length:12},(_,i)=>43+i);
  for (const id of ids) a.store.allow(String(id));
  a.receive(...ids.map((id,i)=>message(i+1,'/help',id)),message(13,'/version',43));
  a.processor.start(new SendSlots(async()=>{}));
  for (let i=0;i<30 && a.sent.length<13;i++) await new Promise(resolve=>setImmediate(resolve));
  await a.processor.stop();
  assert.equal(a.sent.length,13);
  assert.equal(new Set(a.sent.map(m=>m.to)).size,12);
  assert.equal(a.row(13).state,'done');
  assert.match(a.sent.filter(m=>m.to==='43')[1].text,/3\.\d+\.\d+/);
});

test('revocation and shutdown while waiting for a send slot never start a reply',async t=>{
  const a=setup(t);
  a.store.allow('77');
  a.receive(message(1,'/help',77),message(2,'/version'));
  await a.step();
  const blocked=Promise.withResolvers();
  a.processor.start({take:()=>blocked.promise});
  a.store.revoke('77');
  const stopped=a.processor.stop();
  blocked.resolve();
  await stopped;
  assert.equal(a.sent.length,0);
  assert.equal(a.row(1).state,'cancelled');
  assert.equal(a.row(2).state,'reply');
});

test('a chat cooling down after a notice does not hold up another reply',async()=>{
  const gate=Promise.withResolvers();
  let now=0;
  const slots=new SendSlots(async ms=>{
    if (ms>1000) await gate.promise;
    now+=ms;
  },()=>now);
  await slots.take('42');
  const delayed=slots.take('42',true);
  await slots.take('77',true);
  assert.ok(now<1100);
  gate.resolve();
  await delayed;
  assert.ok(now>=1100);
});

test('a waiting notice gets a turn after four replies and late timers cannot cause a burst',async()=>{
  let now=0;
  const starts=[];
  const slots = new SendSlots(async ms=>{now+=ms+(starts.length===0?500:0);},()=>now);
  await slots.take('initial');
  const order=[];
  const reserve=(id,reply)=>slots.take(id,reply).then(()=>{order.push(id);starts.push(slots.next);});
  await Promise.all([reserve('notice',false),...[1,2,3,4,5].map(id=>reserve(id,true))]);
  assert.deepEqual(order,[1,2,3,4,'notice',5]);
  for (let i=1;i<starts.length;i++) assert.ok(starts[i]-starts[i-1]>=20);
});

test('intake and offset commit together, legacy offset is retained and isolated by bot',async t=>{
  const a=setup(t,15);
  assert.equal(a.processor.offset,15);
  a.db.exec(`CREATE TRIGGER reject_update BEFORE INSERT ON telegram_updates WHEN NEW.update_id=16
    BEGIN SELECT RAISE(ABORT,'disk error'); END`);
  assert.throws(()=>a.receive(message(15,'/version'),message(16,'/help')),/disk error/);
  assert.equal(a.processor.offset,15);
  assert.equal(a.row(15),undefined);
  a.db.exec('DROP TRIGGER reject_update');
  a.receive(message(14,'/pause'),message(16,'/version'),message(15,'/help'));
  a.open();
  assert.equal(a.processor.offset,17);
  assert.equal(a.store.botConfig().offset,17);
  await a.drain();
  assert.equal(a.sent.length,2);
  assert.equal(a.store.config().paused,false);
  a.open(456);
  assert.equal(a.processor.offset,0);
  a.receive(message(15,'/pause'));
  await a.drain();
  assert.equal(a.store.config().paused,true);
  a.open();
  assert.equal(a.processor.offset,17);
});

test('only authorized private input is persisted, without quoted text and extra metadata',async t=>{
  const a=setup(t);
  const group=message(1,'secret');
  group.message.chat.type='group';
  const forged=message(2,'secret');
  forged.message.from.id=77;
  const valid=message(4,'/version');
  valid.message.from.first_name='secret';
  valid.message.reply_to_message={message_id:3,text:'secret'};
  a.receive(group,forged,message(3,'secret',99),valid);
  assert.equal(a.processor.offset,5);
  assert.equal(a.db.prepare('SELECT count(*) n FROM telegram_updates').get().n,1);
  assert.doesNotMatch(a.row(4).payload,/secret/);
  await a.drain();
  assert.equal(a.row(4).payload,null);
  assert.equal(a.row(4).state,'done');
});

test('replays before and after restart produce one search and one reply',async t=>{
  const a=setup(t);
  const add=message(10,'/add New | Engineer');
  a.receive(add,add);
  a.open();
  a.receive(add);
  await a.step();
  assert.equal(a.store.all('searches').length,2);
  assert.equal(a.row(10).state,'reply');
  assert.equal(a.sent.length,0);
  a.open();
  a.receive(add);
  await a.drain();
  a.receive(add);
  await a.drain();
  assert.equal(a.store.all('searches').length,2);
  assert.equal(a.sent.length,1);
  assert.match(a.sent[0].text,/Created search/);
});

test('reply journal failure rolls back the effect and retries it once after recovery',async t=>{
  const a=setup(t);
  a.db.exec(`CREATE TRIGGER reject_reply BEFORE UPDATE ON telegram_updates WHEN NEW.state='reply'
    BEGIN SELECT RAISE(ABORT,'storage failure'); END`);
  a.receive(message(1,'/add Retry | Engineer'));
  await a.step();
  assert.equal(a.row(1).state,'queued');
  assert.equal(a.row(1).attempts,1);
  assert.equal(a.store.all('searches').length,1);
  a.db.exec('DROP TRIGGER reject_reply');
  const later=a.row(1).retry_at;
  t.mock.method(Date,'now',()=>later);
  await a.drain();
  assert.equal(a.store.all('searches').length,2);
  assert.equal(a.sent.length,1);
});

test('a 429 delays only that chat, and retries the reply without reapplying a command',async t=>{
  const a=setup(t);
  a.store.allow('77');
  const send=a.tg.send;
  const now=Date.now();
  a.tg.send=async (to,...args)=>{
    if (to==='42') throw Object.assign(Error(),{status:429,retryAfter:20});
    return send(to,...args);
  };
  a.receive(message(1,'/add One | QA'),message(2,'/pause'),message(3,'/version',77));
  await a.drain();
  assert.equal(a.store.config().paused,false);
  assert.ok(a.row(1).retry_at>=now+20000);
  assert.equal(a.sent[0].to,'77');
  a.open();
  a.tg.send=send;
  t.mock.method(Date,'now',()=>now+25000);
  await a.drain();
  assert.equal(a.store.config().paused,true);
  assert.equal(a.store.all('searches').length,2);
  assert.deepEqual(a.sent.map(m=>m.to),['77','42','42']);
});

test('failed callback acknowledgement and duplicate presses do not block later commands',async t=>{
  const a=setup(t);
  let calls=0;
  a.tg.call=async()=>{calls++;throw Error('offline');};
  a.receive(click(1,'toggle'),click(1,'toggle'),message(2,'/version'));
  await a.drain();
  assert.equal(calls,1);
  assert.equal(a.store.config().paused,true);
  assert.equal(a.sent.length,2);
  assert.equal(a.row(2).state,'done');
});

test('in-flight replies and network timeouts are not repeated after restart',async t=>{
  const a=setup(t);
  a.receive(message(1,'/add Once | QA'),message(2,'/version'));
  await a.step();
  const [row]=a.store.updates.ready('123',Date.now());
  assert.equal(a.store.updates.begin(row),true);
  assert.equal(a.store.updates.begin(row),false);
  a.open();
  a.tg.send=async()=>{throw Object.assign(Error(),{uncertain:true});};
  await a.drain();
  a.open();
  await a.drain();
  assert.equal(a.row(1).state,'uncertain');
  assert.equal(a.row(2).state,'uncertain');
  assert.equal(a.store.updates.counts('123').uncertain,2);
  assert.equal(a.store.all('searches').length,2);
  assert.equal(a.sent.length,0);
});

test('revocation cancels queued commands and prepared replies even after reactivation',async t=>{
  const a=setup(t);
  a.store.allow('77');
  a.receive(message(1,'/searches',77),message(2,'/pause',77));
  await a.step();
  a.store.revoke('77');
  a.store.allow('77');
  await a.drain();
  assert.equal(a.row(1).state,'cancelled');
  assert.equal(a.row(2).payload,null);
  assert.equal(a.store.forUser('77').config().paused,false);
  assert.equal(a.sent.length,0);
});

test('prompts bind to real Telegram message IDs and survive interrupted multi-message replies',async t=>{
  const a=setup(t);
  a.receive(message(1,'/filter 1 exclude'));
  await a.step();
  const [before]=a.store.updates.ready('123',Date.now());
  await a.step();
  assert.equal(a.row(1).state,'reply');
  assert.equal(a.store.updates.begin(before),false);
  a.open();
  await a.drain();
  assert.equal(a.sent.length,2);
  const reply=message(2,'Tester');
  reply.message.reply_to_message={message_id:2};
  a.receive(reply);
  await a.drain();
  assert.deepEqual(a.store.get('searches',1).exclude,['Tester']);
});

test('slow board validation permits polling and commands in other chats',async t=>{
  const a=setup(t);
  a.store.allow('77');
  const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  a.engine.collector=async()=>{entered.resolve();return gate.promise;};
  a.receive(message(1,'/source https://jobs.ashbyhq.com/demo.company'));
  a.processor.pump();
  await entered.promise;
  a.receive(message(2,'/pause',77));
  a.processor.pump();
  await a.processor.running.get('77');
  assert.equal(a.store.forUser('77').config().paused,true);
  assert.equal(a.processor.offset,3);
  gate.resolve({jobs:[]});
  await a.drain();
  assert.equal(a.store.all('sources').length,2);
});

test('permanent and repeated failures have a finite lifetime and release the next command',async t=>{
  const a=setup(t);
  let now=Date.now(),attempts=0;
  t.mock.method(Date,'now',()=>now);
  const send=a.tg.send;
  a.tg.send=async()=>{
    attempts++;
    throw Object.assign(Error(),{status:attempts===1 ? 403 : 503});
  };
  a.receive(message(1,'/help'),message(2,'/version'));
  await a.drain();
  assert.equal(a.row(1).state,'failed');
  for (let retry=0;retry<2;retry++) {
    now=a.row(2).retry_at;
    await a.drain();
  }
  assert.equal(attempts,4);
  assert.equal(a.row(2).state,'failed');
  assert.equal(a.row(2).payload,null);
  a.tg.send=send;
  a.receive(message(3,'/status'));
  await a.drain();
  assert.match(a.sent[0].text,/Command log • errors: 2/);
  now+=8*86400000;
  a.receive(message(1,'/pause'),message(4,'/version'));
  assert.equal(a.row(1),undefined);
  await a.drain();
  assert.equal(a.store.config().paused,false);
});

test('lost local confirmation after a successful prompt never sends that prompt twice',async t=>{
  const a=setup(t);
  a.db.exec(`CREATE TRIGGER reject_dialog BEFORE INSERT ON dialog_sessions
    BEGIN SELECT RAISE(ABORT,'storage failure'); END`);
  a.receive(message(1,'/add'));
  await a.drain();
  assert.equal(a.row(1).state,'uncertain');
  assert.equal(a.row(1).payload,null);
  a.open();
  await a.drain();
  assert.equal(a.sent.length,1);
});

test('a stale callback is acknowledged once and does not change a newer wizard prompt',async t=>{
  const a=setup(t);
  const answers=[];
  a.tg.call=async(method,data)=>answers.push(data);
  a.receive(message(1,'/add'),message(2,'First'));
  await a.drain();
  const skip=a.sent[1].markup.inline_keyboard.flat().find(b=>b.text==='Skip');
  a.receive(click(3,skip.callback_data,2));
  await a.drain();
  assert.match(a.sent.at(-1).text,/Location/);
  a.open();
  a.receive(click(3,skip.callback_data,2),click(4,skip.callback_data,2));
  await a.drain();
  assert.equal(answers.length,2);
  assert.match(answers[1].text,/expired/);
  assert.equal(a.row(4).state,'done');
  assert.equal(a.sent.length,3);
});

test('application notes bind to the confirmed Telegram prompt across a journal restart',async t=>{
  const a=setup(t);
  const job=normalizeJob({title:'QA Engineer',url:'https://example.org/job'});
  a.store.ingest([job],a.store.get('sources',1),[]);
  a.receive(message(1,'/find'));
  await a.drain();
  for(const [index,label] of ['1. QA Engineer','Mark applied','Manage application','Edit note'].entries()) {
    const button=a.sent.at(-1).markup.inline_keyboard.flat().find(b=>b.text===label);
    assert.ok(button,label);
    a.receive(click(index+2,button.callback_data,a.sent.length));
    await a.drain();
  }
  assert.ok(a.sent.at(-1).markup.force_reply);
  a.open();
  const reply=message(6,'Follow up next week');
  reply.message.reply_to_message={message_id:a.sent.length};
  a.receive(reply);
  await a.drain();
  assert.equal(a.store.application(job.id).note,'Follow up next week');
  assert.match(a.sent.at(-1).text,/Follow up next week/);
  assert.equal(a.row(6).payload,null);
});

test('availability preflight keeps journal open until final reply',async t=>{
  const bot=setup(t);
  const j=normalizeJob({title:'QA Engineer',url:'https://example.invalid/listing'});
  bot.store.ingest([j],bot.store.get('sources',1),[]);
  bot.receive(click(1,'availability '+j.id));
  await bot.drain();
  assert.match(bot.sent[0].text,/verify/);
  assert.equal(bot.row(1).state,'done');
});

import {zipSync,strToU8} from 'fflate';
test('only explicit localized CV imports download files, confirm and export through the journal',async t=>{
  const bot=setup(t);
  const bytes=zipSync({'word/document.xml':strToU8('<w:document><w:p><w:t>Playwright</w:t></w:p></w:document>')});
  let downloads=0,exported;
  bot.tg.download=async()=>{downloads++;return bytes;};
  bot.tg.document=async(to,file)=>{exported=file;return {message_id:4};};
  const upload=(id,caption)=>({update_id:id,message:{...message(id).message,caption,document:{file_id:'ref',file_size:bytes.length}}});
  bot.receive(message(1,'/language ru'),upload(2,'notes'),upload(3,'/cv import qa'),message(4,'/cv export qa'));
  await bot.drain();
  assert.equal(downloads,1);
  assert.equal(exported.content,'Playwright');
  assert.equal(bot.row(3).payload,null);
  assert.equal(bot.row(4).payload,null);
});
