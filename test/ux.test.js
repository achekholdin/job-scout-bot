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
  await click('Work setup');
  await click('Remote');
  await click('Hybrid');
  await click('Save changes');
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
