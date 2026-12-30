import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db.js';
import { Commands } from '../src/commands.js';
import { createSessionRepository } from '../src/repositories/sqlite/sessions.js';
import { dialogLifetime } from '../src/services/dialogs.js';

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-dialogs-'));
  const path = join(dir, 'jobs.sqlite');
  const open = () => new Store(path, {owner:'42'});
  let store = open();
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return {db, get store() { return store; }, restart() {
    store.close();
    store = open();
    return store;
  }};
}

function chat(store, userId = store.userId) {
  const messages = new Map(), answers = [];
  let latest = 0;
  const tg = {
    async send(recipient, text, markup) {
      assert.equal(recipient, userId);
      messages.set(++latest, {text, markup});
      return {message_id:latest};
    },
    async call(method, body) {
      if (method === 'answerCallbackQuery') answers.push(body);
      if (method === 'editMessageText') messages.set(body.message_id, {text:body.text, markup:body.reply_markup});
    },
  };
  const engine = {collector:async () => ({jobs:[]})};
  let commands = new Commands(store, tg, engine);
  const from = {id:Number(userId)}, dest = {id:from.id, type:'private'};
  return {
    tg, answers, get latest() { return latest; },
    get last() { return messages.get(latest); },
    restart(next) { commands = new Commands(next, tg, engine); },
    send(text, reply) {
      return commands.handle({message:{chat:dest, from, text, reply_to_message:reply && {message_id:reply}}});
    },
    button(label, messageId = latest) {
      const row = messages.get(messageId).markup.inline_keyboard.flat().find(b => b.text === label);
      assert.ok(row, 'Missing button ' + label);
      assert.ok(Buffer.byteLength(row.callback_data) <= 64);
      return row.callback_data;
    },
    click(data, messageId = latest) {
      return commands.handle({callback_query:{id:'query', from, message:{chat:dest,message_id:messageId}, data}});
    },
  };
}

test('wizard resumes after restart and duplicate completion creates exactly one search', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/add');
  await user.send('QA in Europe');
  await user.click(user.button('Skip'));
  const europe = user.button('Europe');
  await user.click(europe);
  user.restart(file.restart());
  await user.click(europe); // same Telegram message, previous keyboard revision
  assert.match(user.answers.at(-1).text, /expired/);
  await user.click(user.button('Next'));
  await user.click(user.button('Save search'));
  const next = user.button('Save anyway');
  await Promise.all([user.click(next), user.click(next)]);
  const searches = file.store.all('searches');
  assert.equal(searches.length, 2);
  assert.equal(searches[1].name, 'QA in Europe');
  assert.deepEqual(searches[1].regions, ['eu']);
});

test('filter prompt and board reply survive restart, old replies cannot edit a new dialog', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/filter 1');
  await user.click(user.button('Name'));
  const prompt = user.latest;
  user.restart(file.restart());
  await user.send('New name', prompt);
  assert.equal(file.store.get('searches',1).name, 'New name');
  await user.send('/addcompany');
  const board = user.latest;
  user.restart(file.restart());
  await user.send('https://jobs.ashbyhq.com/demo.company', prompt);
  assert.equal(file.store.all('sources').length,1);
  await user.send('https://jobs.ashbyhq.com/demo.company', board);
  assert.equal(file.store.all('sources').length,2);
  await user.send('/add');
  await user.send('Stale name', prompt);
  await user.send('Fresh name');
  assert.match(user.last.text, /Keywords/);
  assert.doesNotMatch(user.last.text, /saved in draft/);
  await user.send('/cancel');
  user.restart(file.restart());
  await user.send('Ignored');
  assert.equal(file.store.all('searches').length,1);
});

test('old choice, reset and deletion buttons cannot mutate the current search', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/filter 1');
  const original = user.latest, remove = user.button('Delete search');
  await user.click(user.button('Location and setup'));
  await user.click(user.button('Work setup'));
  const choice = user.latest, remote = user.button('Remote');
  await user.click(user.button('Back to search settings'));
  await user.click(remote, choice);
  await user.click(remove, original);
  await user.click('remove 1');
  await user.click('filter 1 mode remote');
  assert.equal(file.store.get('searches',1).mode, 'any');
  await user.click(user.button('Minimum salary'));
  await user.click(user.button('Other or advanced'));
  const resetId = user.latest - 1, reset = user.button('Clear', resetId);
  await user.send('2500 EUR month net', user.latest);
  await user.click(reset, resetId);
  assert.equal(file.store.get('searches',1).salaryMin,2500);
  await user.click(user.button('Delete search'),user.latest+1);
  assert.equal(file.store.all('searches').length,1);
});

test('sessions expire after inactivity and stale buttons do not extend the deadline', async t => {
  const file = database(t), user = chat(file.store);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await user.send('/add');
  now += dialogLifetime - 1;
  await user.send('Still active');
  const skip = user.button('Skip'), id = user.latest;
  now += dialogLifetime - 1;
  await user.click(skip,id+1);
  now++;
  await user.click(skip,id);
  assert.match(user.answers.at(-1).text,/expired/);
  assert.equal(file.db.prepare('SELECT count(*) n FROM dialog_sessions').get().n,0);
  assert.equal(file.store.all('searches').length,1);
});

test('two users and two chats keep independent prompts even with identical message IDs', async t => {
  const file = database(t);
  file.store.allow('77');
  const sessions = createSessionRepository(file.db,'77');
  const second = file.store.forUser('77');
  const a = chat(file.store), b = chat(file.store,'77');
  await Promise.all([a.send('/add'),b.send('/add')]);
  assert.equal(a.latest,b.latest);
  await Promise.all([a.send('First'),b.send('Second')]);
  await a.click(b.button('Skip'));
  assert.match(a.answers.at(-1).text,/expired/);
  await second.withDialog('another', session => session.save({boardPrompt:2}));
  assert.equal(sessions.load('77').draft.search.name,'Second');
  assert.equal(sessions.load('another').boardPrompt,2);
  assert.equal(createSessionRepository(file.db,'42').load('42').draft.search.name,'First');
  await a.send('/cancel');
  assert.equal(sessions.load('77').draft.search.name,'Second');
});

test('same-chat updates wait for a pending prompt and continue after an error', async t => {
  const file = database(t), user = chat(file.store);
  const gate = Promise.withResolvers();
  const send = user.tg.send;
  user.tg.send = async (...args) => { await gate.promise; return send(...args); };
  const start = user.send('/add');
  const name = user.send('Waiting');
  await file.store.withDialog('other', session => assert.equal(session.state,null));
  gate.resolve();
  await Promise.all([start,name]);
  assert.match(user.last.text,/Keywords/);
  const skip = user.button('Skip');
  user.tg.send = async () => { throw Error('offline'); };
  await assert.rejects(user.send('/help'), /offline/);
  user.tg.send = send;
  await user.click(skip);
  assert.match(user.last.text,/Location/);
});

test('a failed transaction keeps the draft available for a safe retry', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/add');
  await user.send('Retry');
  await user.click(user.button('Skip'));
  await user.click(user.button('Next'));
  await user.click(user.button('Save search'));
  const submit = user.button('Save anyway'), message = user.latest;
  file.db.exec(`CREATE TRIGGER reject_finish BEFORE DELETE ON dialog_sessions
    BEGIN SELECT RAISE(ABORT,'write failed'); END`);
  await user.click(submit);
  assert.equal(file.store.all('searches').length,1);
  file.db.exec('DROP TRIGGER reject_finish');
  await user.click(submit,message);
  assert.equal(file.store.get('searches',2).name,'Retry');
});

test('a lost confirmation and an expired callback cannot create a duplicate after restart', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/add');
  await user.send('Once');
  await user.click(user.button('Skip'));
  await user.click(user.button('Next'));
  await user.click(user.button('Save search'));
  const submit = user.button('Save anyway'), id = user.latest;
  const send = user.tg.send;
  user.tg.send = async () => { throw Error('offline'); };
  await assert.rejects(user.click(submit), /offline/);
  user.restart(file.restart());
  user.tg.send = send;
  user.tg.call = async () => { throw Error('Telegram API 400'); };
  await user.click(submit,id);
  assert.deepEqual(file.store.all('searches').map(s=>s.name), ['QA','Once']);
});

test('expiry while awaiting Telegram stops the final write', async t => {
  const file = database(t), user = chat(file.store);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await user.send('/add');
  await user.send('Too late');
  await user.click(user.button('Skip'));
  await user.click(user.button('Next'));
  await user.click(user.button('Save search'));
  user.tg.call = async () => { now += dialogLifetime; };
  await user.click(user.button('Save anyway'));
  assert.match(user.last.text,/Draft expired/);
  assert.equal(file.store.all('searches').length,1);
});

test('large snapshots survive restart, are scoped to a chat and expire with its controls',async t=>{
  const file=database(t);
  const {normalizeJob}=await import('../src/core.js');
  const jobs=Array.from({length:110},(_,i)=>normalizeJob({title:'QA Engineer '+i,url:'https://example.org/jobs/'+i}));
  file.store.ingest(jobs,file.store.get('sources',1),[]);
  const c=chat(file.store);
  await c.send('/find');
  const raw=file.db.prepare('SELECT data FROM dialog_sessions WHERE user_id=?').get('42').data;
  assert.ok(!JSON.parse(raw).browse.ids);
  const repo=createSessionRepository(file.db,'42');
  repo.save('other',JSON.parse(raw),Date.now()+dialogLifetime);
  assert.equal(repo.load('other'),null);
  c.restart(file.restart());
  await c.click(c.button('Next page'));
  assert.match(c.last.text,/page 2/);
  const later=Date.now()+dialogLifetime+1;
  t.mock.method(Date,'now',()=>later);
  assert.equal(repo.load('42'),null);
  assert.equal(file.db.prepare('SELECT count(*) n FROM browse_results').get().n,0);
});
