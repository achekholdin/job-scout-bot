import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db.js';
import { Commands } from '../src/commands.js';
import { Engine } from '../src/engine.js';
import { collect } from '../src/sources.js';
import { defaultSearch, normalizeJob } from '../src/core.js';
import { createJobRepository } from '../src/repositories/sqlite/jobs.js';
import { createSourceRepository } from '../src/repositories/sqlite/sources.js';
import { createNotificationRepository } from '../src/repositories/sqlite/notifications.js';
import { ingest } from '../src/services/catalog.js';

const owner = '42';
const publicJob = normalizeJob({title:'QA Engineer', url:'https://example.org/jobs/1',
  applyUrl:'https://example.org/apply/1', description:'PublicRole'});
const mail = {...publicJob, title:'QA Engineer SecretMail', email:true,
  description:'ConfidentialDetails', company:'PrivateCompany'};

function tempPath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-private-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return join(dir, 'jobs.sqlite');
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-private-'));
  const path = join(dir, 'jobs.sqlite');
  const store = new Store(path, {owner});
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return {store, db};
}

// Exercise the repository boundary directly without opening registration in the bot.
function secondAccount(db) {
  db.exec("INSERT INTO users VALUES('77','member')");
  return {
    jobs:createJobRepository(db,'77'),
    sources:createSourceRepository(db,'77'),
    notifications:createNotificationRepository(db,'77'),
    transaction:work => {
      db.exec('BEGIN IMMEDIATE');
      try { const result = work(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}

for (const privateFirst of [true,false]) {
  test('public and private copies of a URL stay separate, private first = ' + privateFirst, t => {
    const {store, db} = fixture(t);
    const emailId = store.add('sources',{type:'email',enabled:true});
    const email = store.get('sources',emailId);
    const board = store.get('sources',1);
    const fromMail = () => store.ingest([mail], {...email, cursor:{uid:7}}, [defaultSearch]);
    if (privateFirst) fromMail();
    store.ingest([publicJob], board, [defaultSearch]);
    if (!privateFirst) fromMail();
    const privateId = store.catalog(defaultSearch,1,5,'SecretMail').jobs[0].id;
    assert.notEqual(privateId,publicJob.id);
    assert.deepEqual(store.stats(),{jobs:2,pending:2});
    assert.equal(store.getJob(publicJob.id).company,'');
    assert.equal(store.getJob(publicJob.id).description,'PublicRole');
    assert.equal(store.getJob(privateId).company,'PrivateCompany');
    assert.equal(store.get('sources',emailId).cursor.uid,7);
    assert.equal(db.prepare("SELECT count(*) n FROM job_text WHERE job_text MATCH 'SecretMail'").get().n,0);
    const alias = normalizeJob({...mail,url:'https://example.org/another'});
    store.ingest([alias],email,[defaultSearch]);
    assert.deepEqual(store.stats(),{jobs:2,pending:2});
    store.setJobAction(privateId,'saved');
    store.setJobAction(privateId,'hidden');
    assert.deepEqual(store.catalog(defaultSearch).jobs.map(j=>j.id),[publicJob.id]);
    assert.equal(store.pending().find(j=>j.id===publicJob.id).action,null);
    store.remove('sources',emailId);
    assert.equal(store.trackedJobs('saved')[0].active,false);
    assert.equal(store.getJob(publicJob.id).active,true);
    assert.equal(store.get('sources',emailId),undefined);
  });
}

test('private queries, source updates and mailbox credentials are restricted to their owner', async t => {
  const {store,db} = fixture(t);
  const id = store.add('sources',{type:'email',enabled:true,private:false});
  assert.equal(store.canReadMailbox(id),true);
  for (const type of ['email','html','adzuna','unknown']) {
    const source = store.get('sources',type==='email' ? id : store.add('sources',{type}));
    assert.equal(source.private,true);
  }
  assert.throws(() => store.put('sources',id,{type:'ashby',enabled:true}),/visibility/);
  assert.throws(() => store.ingest([mail],store.get('sources',1),[]),/private source/);
  await assert.rejects(collect(store.get('sources',id)),/IMAP/);
  const other = secondAccount(db);
  assert.equal(other.sources.get(id),undefined);
  assert.throws(() => db.prepare("INSERT INTO source_subscriptions VALUES('77',?,1)").run(id),/Private source/);
  other.sources.put(id,{type:'email',enabled:false});
  assert.equal(other.sources.remove(id),false);
  assert.equal(store.get('sources',id).enabled,true);
  assert.equal(store.canReadMailbox(id),false);
  let calls = 0;
  const report = await new Engine(store,{},async () => { calls++; return {jobs:[]}; }).scan();
  assert.equal(calls,0);
  assert.match(report,/IMAP/);
  assert.equal(store.week(id).errors,0);
});

test('two owners can keep distinct private copies of the same URL and application link', t => {
  const {store,db} = fixture(t);
  const other = secondAccount(db);
  const source = {type:'html',enabled:true};
  const a = store.add('sources',source);
  const b = other.sources.add(source);
  store.ingest([{...publicJob,description:'FirstPrivate'}],store.get('sources',a),[defaultSearch]);
  ingest(other,[{...publicJob,description:'SecondPrivate'}],other.sources.get(b),[defaultSearch],true);
  const first = store.pending()[0], second = other.notifications.pending()[0];
  assert.notEqual(first.id,second.id);
  assert.equal(first.description,'FirstPrivate');
  assert.equal(second.description,'SecondPrivate');
  assert.equal(other.jobs.get(first.id),undefined);
  assert.equal(other.jobs.setAction(first.id,'saved'),false);
  assert.equal(other.notifications.add(first.id,['QA'],true),false);
  assert.deepEqual(other.jobs.publications(first.id),[]);
  assert.deepEqual([...other.jobs.visible('FirstPrivate')],[]);
  assert.deepEqual(store.catalog(defaultSearch,1,5,'SecondPrivate').jobs,[]);
  store.remove('sources',a);
  assert.equal(other.jobs.get(second.id).active,true);
});

test('foreign IDs cannot reach search, callbacks, marks, notifications or AI even with stale rows', async t => {
  const {store,db} = fixture(t);
  const other = secondAccount(db);
  const id = other.sources.add({type:'html',enabled:true,url:'https://example.org/private'});
  ingest(other,[{...mail,email:false}],other.sources.get(id),[defaultSearch],true);
  const privateId = other.notifications.pending()[0].id;
  store.ingest([publicJob],store.get('sources',1),[]);
  assert.equal(store.getJob(privateId),undefined);
  assert.equal(store.setJobAction(privateId,'saved'),false);
  assert.equal(store.hideReason(privateId,'role'),false);
  assert.equal(store.get('sources',id),undefined);
  db.prepare("INSERT INTO job_marks VALUES('42',?,'saved',1,NULL)").run(privateId);
  db.prepare("INSERT INTO notices VALUES('42',?,'pending','[]',1)").run(privateId);
  assert.deepEqual(store.catalog(defaultSearch,1,5,'SecretMail').jobs,[]);
  assert.deepEqual(store.catalog(defaultSearch).jobs.map(j=>j.id),[publicJob.id]);
  assert.deepEqual(store.trackedJobs('saved'),[]);
  assert.deepEqual(store.stats(),{jobs:1,pending:0});
  assert.deepEqual(store.pending(),[]);
  const messages = [];
  const tg = {send:async (_,text)=>messages.push(text), call:async()=>{}};
  store.patch({quiet:'off',ai:true,profile:'fixture'});
  const request = t.mock.method(globalThis,'fetch',async()=>{ throw Error('unexpected network call'); });
  const engine = new Engine(store,tg);
  await engine.deliver();
  assert.equal(request.mock.callCount(),0);
  assert.deepEqual(messages,[]);
  const commands = new Commands(store,tg,engine);
  await commands.handle({callback_query:{id:'test',data:'job show '+privateId,
    from:{id:42},message:{chat:{type:'private',id:42}}}});
  assert.deepEqual(messages,['Вакансия не найдена']);
  assert.equal(other.jobs.get(privateId).company,'PrivateCompany');
  assert.equal(other.notifications.countPending(),1);
});

function oldDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE users(user_id TEXT PRIMARY KEY,role TEXT);
    INSERT INTO users VALUES('42','owner');
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE user_settings(user_id TEXT PRIMARY KEY,data TEXT);
    CREATE TABLE sources(id INTEGER PRIMARY KEY,data TEXT);
    INSERT INTO sources VALUES(1,'{"type":"devbg"}'),(2,'{"type":"email","cursor":{"uid":17}}');
    CREATE TABLE source_subscriptions(user_id TEXT,source_id INTEGER,enabled INTEGER);
    INSERT INTO source_subscriptions VALUES('42',1,1),('42',2,1);
    CREATE TABLE searches(id INTEGER PRIMARY KEY,user_id TEXT,data TEXT);
    CREATE TABLE jobs(id TEXT PRIMARY KEY,data TEXT,first_seen INTEGER);
    CREATE TABLE publications(job_id TEXT,source_id INTEGER,data TEXT,last_seen INTEGER,active INTEGER,
      PRIMARY KEY(job_id,source_id));
    CREATE TABLE job_marks(user_id TEXT,job_id TEXT,state TEXT,updated INTEGER,reason TEXT);
    CREATE TABLE notices(user_id TEXT,job_id TEXT,state TEXT,searches TEXT,created INTEGER);
    CREATE TABLE job_links(link_id TEXT PRIMARY KEY,job_id TEXT);
    CREATE VIRTUAL TABLE job_text USING fts5(job_id UNINDEXED,title,company,description);
  `);
  const mixed = {...mail,sourceId:2};
  db.prepare('INSERT INTO jobs VALUES(?,?,1)').run(mail.id,JSON.stringify(mixed));
  db.prepare('INSERT INTO publications VALUES(?,1,?,1,1),(?,2,?,2,1)')
    .run(mail.id,JSON.stringify({...publicJob,sourceId:1}),mail.id,JSON.stringify(mixed));
  db.prepare("INSERT INTO job_marks VALUES('42',?,'saved',1,NULL)").run(mail.id);
  db.prepare("INSERT INTO notices VALUES('42',?,'pending','[]',1)").run(mail.id);
  db.prepare("INSERT INTO job_text VALUES(?,'SecretMail','','')").run(mail.id);
  db.prepare("INSERT INTO job_links VALUES('unverified',?)").run(mail.id);
  return db;
}

test('bound migration splits a contaminated card, rebuilds links and FTS, and preserves one delivery', t => {
  const path = tempPath(t);
  oldDatabase(path).close();
  assert.throws(() => new Store(path,{owner:'77'}),/другому владельцу/);
  const store = new Store(path,{owner});
  const db = new DatabaseSync(path);
  try {
    assert.match(store.backupPath,/before-private-/);
    const backup = new DatabaseSync(store.backupPath,{readOnly:true});
    try {
      assert.equal(backup.prepare('SELECT count(*) n FROM jobs').get().n,1);
      assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally { backup.close(); }
    assert.equal(store.get('sources',2).cursor.uid,17);
    assert.equal(store.getJob(publicJob.id).description,'PublicRole');
    const saved = store.trackedJobs('saved')[0];
    assert.notEqual(saved.id,publicJob.id);
    assert.equal(saved.company,'PrivateCompany');
    assert.deepEqual(store.pending().map(j=>j.id),[saved.id]);
    assert.equal(db.prepare("SELECT 1 FROM job_links WHERE link_id='unverified'").get(),undefined);
    assert.equal(db.prepare("SELECT 1 FROM job_text WHERE job_text MATCH 'SecretMail'").get(),undefined);
    assert.deepEqual(store.catalog(defaultSearch,1,5,'SecretMail').jobs.map(j=>j.id),[saved.id]);
  } finally { db.close(); store.close(); }
  const reopened = new Store(path,{owner});
  try {
    assert.equal(reopened.backupPath,undefined);
    assert.deepEqual(reopened.stats(),{jobs:2,pending:1});
  } finally { reopened.close(); }
});

test('broken publication rolls back the entire privacy migration', t => {
  const path = tempPath(t);
  const old = oldDatabase(path);
  old.exec("UPDATE publications SET data='invalid' WHERE source_id=2");
  old.close();
  assert.throws(() => new Store(path,{owner}),SyntaxError);
  const db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name='owner_id'").get(),undefined);
    assert.equal(db.prepare("SELECT count(*) n FROM job_text WHERE job_text MATCH 'SecretMail'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM job_links WHERE link_id='unverified'").get().n,1);
  } finally { db.close(); }
});
