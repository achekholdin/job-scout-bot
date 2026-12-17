import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db.js';
import { Commands } from '../src/commands.js';
import { createSessionRepository } from '../src/repositories/sqlite/sessions.js';
import { createDialogs, dialogLifetime } from '../src/services/dialogs.js';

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

function chat(store) {
  const messages = new Map(), answers = [];
  let latest = 0;
  const tg = {
    async send(userId, text, markup) {
      assert.equal(userId, store.userId);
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
  const from = {id:Number(store.userId)}, dest = {id:from.id, type:'private'};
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
  await user.click(user.button('Пропустить'));
  const europe = user.button('Европа');
  await user.click(europe);
  user.restart(file.restart());
  await user.click(europe); // same Telegram message, previous keyboard revision
  assert.match(user.answers.at(-1).text, /устарела/);
  await user.click(user.button('Дальше'));
  const next = user.button('Дальше');
  await Promise.all([user.click(next), user.click(next)]);
  const searches = file.store.all('searches');
  assert.equal(searches.length, 2);
  assert.equal(searches[1].name, 'QA in Europe');
  assert.deepEqual(searches[1].regions, ['eu']);
});

test('filter prompt and board reply survive restart, old replies cannot edit a new dialog', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/filter 1');
  await user.click(user.button('Название'));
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
  assert.match(user.last.text, /Ключевые слова/);
  assert.doesNotMatch(user.last.text, /сохранены в черновике/);
  await user.send('/cancel');
  user.restart(file.restart());
  await user.send('Ignored');
  assert.equal(file.store.all('searches').length,1);
});

test('old choice, reset and deletion buttons cannot mutate the current search', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/filter 1');
  const original = user.latest, remove = user.button('Удалить фильтр');
  await user.click(user.button('Формат работы'));
  const choice = user.latest, remote = user.button('Удалённо');
  await user.click(user.button('К настройкам поиска'));
  await user.click(remote, choice);
  await user.click(remove, original);
  await user.click('remove 1');
  await user.click('filter 1 mode remote');
  assert.equal(file.store.get('searches',1).mode, 'any');
  await user.click(user.button('Минимальная зарплата'));
  const resetId = user.latest - 1, reset = user.button('Сбросить', resetId);
  await user.send('2500 EUR month net', user.latest);
  await user.click(reset, resetId);
  assert.equal(file.store.get('searches',1).salaryMin,2500);
  await user.click(user.button('Удалить фильтр'),user.latest+1);
  assert.equal(file.store.all('searches').length,1);
});

test('sessions expire after inactivity and stale buttons do not extend the deadline', async t => {
  const file = database(t), user = chat(file.store);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await user.send('/add');
  now += dialogLifetime - 1;
  await user.send('Still active');
  const skip = user.button('Пропустить'), id = user.latest;
  now += dialogLifetime - 1;
  await user.click(skip,id+1);
  now++;
  await user.click(skip,id);
  assert.match(user.answers.at(-1).text,/устарела/);
  assert.equal(file.db.prepare('SELECT count(*) n FROM dialog_sessions').get().n,0);
  assert.equal(file.store.all('searches').length,1);
});

test('two users and two chats keep independent prompts even with identical message IDs', async t => {
  const file = database(t);
  file.db.exec("INSERT INTO users VALUES('77','member')");
  const sessions = createSessionRepository(file.db,'77');
  const second = {userId:'77', withDialog:createDialogs({sessions}), all:()=>[]};
  const a = chat(file.store), b = chat(second);
  await Promise.all([a.send('/add'),b.send('/add')]);
  assert.equal(a.latest,b.latest);
  await Promise.all([a.send('First'),b.send('Second')]);
  await a.click(b.button('Пропустить'));
  assert.match(a.answers.at(-1).text,/устарела/);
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
  assert.match(user.last.text,/Ключевые слова/);
  const skip = user.button('Пропустить');
  user.tg.send = async () => { throw Error('offline'); };
  await assert.rejects(user.send('/help'), /offline/);
  user.tg.send = send;
  await user.click(skip);
  assert.match(user.last.text,/Локация/);
});

test('a failed transaction keeps the draft available for a safe retry', async t => {
  const file = database(t), user = chat(file.store);
  await user.send('/add');
  await user.send('Retry');
  await user.click(user.button('Пропустить'));
  await user.click(user.button('Дальше'));
  const submit = user.button('Дальше'), message = user.latest;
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
  await user.click(user.button('Пропустить'));
  await user.click(user.button('Дальше'));
  const submit = user.button('Дальше'), id = user.latest;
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
  await user.click(user.button('Пропустить'));
  await user.click(user.button('Дальше'));
  user.tg.call = async () => { now += dialogLifetime; };
  await user.click(user.button('Дальше'));
  assert.match(user.last.text,/Черновик устарел/);
  assert.equal(file.store.all('searches').length,1);
});
