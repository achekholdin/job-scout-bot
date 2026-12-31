import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/db.js';
import { OwnershipError } from '../src/storage.js';
import { defaultSearch, normalizeJob } from '../src/core.js';

const owner = '1234567890123';
const bind = { owner, confirmOwner: owner };
const job = normalizeJob({title:'QA Engineer', url:'https://example.org/1', description:'Playwright'});
const profile = { profile:'private', paused:true, timezone:'Europe/Sofia', offset:78, nextScan:400, interval:90 };

function tempDatabase(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-storage-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return {dir, path:join(dir, 'jobs.sqlite')};
}

test('existing HTML descriptions migrate once with a backup and synchronized publications and search',t=>{
  const {path}=tempDatabase(t);
  const original=new Store(path,{owner});
  const html='<p class="MsoNormal">QA<span>&nbsp;Engineer</span></p><p>Playwright</p>';
  original.ingest([{...job,description:html}],original.get('sources',1),original.all('searches'));
  original.close();
  const old=new DatabaseSync(path);
  old.exec("DELETE FROM settings WHERE key='plain_descriptions_v1'");
  old.close();

  const migrated=new Store(path,{owner});
  const backup=new DatabaseSync(migrated.backupPath,{readOnly:true});
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    assert.equal(JSON.parse(backup.prepare('SELECT data FROM jobs').get().data).description,html);
    const text='QA Engineer\nPlaywright';
    assert.equal(migrated.getJob(job.id).description,text);
    assert.equal(JSON.parse(db.prepare('SELECT data FROM publications').get().data).description,text);
    assert.equal(db.prepare("SELECT description FROM job_text WHERE job_text MATCH 'Playwright'").get().description,text);
    assert.equal(db.prepare("SELECT 1 FROM job_text WHERE job_text MATCH 'MsoNormal'").get(),undefined);
  } finally {db.close();backup.close();migrated.close();}
  const reopened=new Store(path,{owner});
  assert.equal(reopened.backupPath,undefined);
  reopened.close();
});

function legacy(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL,first_seen INTEGER NOT NULL);
    CREATE TABLE searches(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE sources(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE notices(job_id TEXT PRIMARY KEY,state TEXT NOT NULL,searches TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE job_marks(job_id TEXT NOT NULL,state TEXT NOT NULL,updated INTEGER NOT NULL,reason TEXT,PRIMARY KEY(job_id,state));
    CREATE INDEX marks_by_state ON job_marks(state,updated DESC);
    INSERT INTO sources VALUES(5,'{"enabled":true,"type":"email","cursor":{"uid":87}}'),(8,'{"enabled":false}');
  `);
  db.prepare("INSERT INTO settings VALUES('config',?)").run(JSON.stringify(profile));
  db.prepare('INSERT INTO searches VALUES(4,?)').run(JSON.stringify(defaultSearch));
  db.prepare('INSERT INTO jobs VALUES(?,?,1)').run(job.id,JSON.stringify({...job,sourceId:5}));
  db.prepare("INSERT INTO job_marks VALUES(?,'saved',1,NULL)").run(job.id);
  db.prepare("INSERT INTO notices VALUES(?,'pending',?,1)").run(job.id,JSON.stringify(['QA']));
  return db;
}

function checkLegacy(path) {
  const db = new DatabaseSync(path, {readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='users'").get(),undefined);
    assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='config'").get().value),profile);
    assert.equal(db.prepare("SELECT job_id FROM notices WHERE state='pending'").get().job_id,job.id);
    assert.equal(db.prepare('SELECT id FROM searches').get().id,4);
  } finally { db.close(); }
}

test('new database binds once and cannot be reassigned, even by explicit confirmation', t => {
  const {path} = tempDatabase(t);
  const store = new Store(path, {owner,timezone:'UTC'});
  assert.equal(store.config().timezone,'UTC');
  store.patch({profile:'private'});
  store.close();
  for (const options of [{}, {owner:'43'}, {owner:'43',confirmOwner:'43'}, bind]) {
    assert.throws(() => new Store(path, options), OwnershipError);
  }
  const reopened = new Store(path, {owner});
  assert.equal(reopened.config().profile,'private');
  reopened.close();
});

test('legacy migration preserves WAL data, separates polling and permits restore to the old schema', t => {
  const {path} = tempDatabase(t);
  const writer = legacy(path);
  let store;
  try {
    assert.throws(() => new Store(path,{owner}),OwnershipError);
    assert.throws(() => new Store(path,{owner,confirmOwner:'77'}),OwnershipError);
    checkLegacy(path);
    store = new Store(path,bind);
  } finally { writer.close(); }
  try {
    assert.deepEqual(store.botConfig(),{offset:78,interval:90,nextScan:400});
    assert.deepEqual(store.config(),{profile:'private',paused:true,timezone:'Europe/Sofia'});
    assert.equal(store.get('searches',4).name,defaultSearch.name);
    assert.equal(store.get('sources',5).cursor.uid,87);
    assert.deepEqual(store.all('sources').map(s=>s.enabled),[true,false]);
    const privateId = store.trackedJobs('saved')[0].id;
    assert.notEqual(privateId,job.id);
    assert.equal(store.pending()[0].id,privateId);
    assert.equal(store.catalog(defaultSearch,1,5,'Playwright').jobs[0].id,privateId);
    store.patchBot({offset:79});
    store.delivered(privateId);
  } finally { store.close(); }
  const restored = tempDatabase(t).path;
  copyFileSync(store.backupPath,restored);
  checkLegacy(restored);
  const reopened = new Store(path,{owner});
  assert.equal(reopened.botConfig().offset,79);
  assert.deepEqual(reopened.pending(),[]);
  reopened.close();
});

test('migration errors roll back schema and data together', t => {
  const {path} = tempDatabase(t);
  const old = legacy(path);
  old.exec("UPDATE sources SET data='invalid json'");
  old.close();
  assert.throws(() => new Store(path,bind), /malformed JSON/i);
  checkLegacy(path);
});

test('owner queries ignore records belonging to another user, including FTS, marks and delivery', t => {
  const {path} = tempDatabase(t);
  const store = new Store(path,{owner});
  const db = new DatabaseSync(path);
  try {
    db.exec(`INSERT INTO users VALUES('77','member');
      INSERT INTO searches VALUES(88,'77','{"name":"secret"}');
      INSERT INTO sources VALUES(22,'{"type":"email"}','77');
      INSERT INTO source_subscriptions VALUES('77',22,1);`);
    db.prepare("INSERT INTO job_marks VALUES('77',?,'hidden',1,'mode')").run(job.id);
    db.prepare("INSERT INTO notices VALUES('77',?,'pending','[]',1)").run(job.id);
    store.put('searches',88,{name:'changed'});
    store.remove('searches',88);
    store.remove('sources',22);
    assert.throws(() => store.ingest([job],{id:22},[]), /Unknown source subscription/);
    db.prepare('INSERT INTO scan_history VALUES(22,?,1,1,1,0,NULL)').run(Date.now());
    assert.equal(store.week(22).scans,0);
    assert.throws(() => store.recordScanFailure({id:22,error:'private'}), /Unknown source subscription/);
    assert.equal(store.get('searches',88),undefined);
    assert.equal(store.get('sources',22),undefined);
    assert.equal(db.prepare('SELECT data FROM searches WHERE id=88').get().data,'{"name":"secret"}');
    assert.equal(db.prepare('SELECT id FROM sources WHERE id=22').get().id,22);
    store.ingest([job],store.get('sources',1),store.all('searches'));
    assert.equal(store.catalog(defaultSearch,1,5,'Playwright').jobs.length,1);
    assert.equal(store.pending().length,1);
    assert.equal(store.pending()[0].action,null);
    store.setJobAction(job.id,'unhide');
    store.delivered(job.id);
    assert.equal(store.stats().pending,0);
    assert.equal(db.prepare("SELECT state FROM notices WHERE user_id='77'").get().state,'pending');
    assert.equal(db.prepare("SELECT state FROM job_marks WHERE user_id='77'").get().state,'hidden');
    db.exec("INSERT INTO source_subscriptions VALUES('77',1,1)");
    store.remove('sources',1);
    assert.equal(store.get('sources',1),undefined);
    assert.equal(db.prepare("SELECT enabled FROM source_subscriptions WHERE source_id=1 AND user_id='77'").get().enabled,1);
    assert.equal(store.getJob(job.id).active,true);
  } finally { db.close(); store.close(); }
});

test('startup blocks legacy delivery and binding runs offline under the application lock', t => {
  const {dir,path} = tempDatabase(t);
  legacy(path).close();
  const main = fileURLToPath(new URL('../src/main.js', import.meta.url));
  const run = (id,...args) => spawnSync(process.execPath,[main,...args],{
    env:{...process.env,DATA_DIR:dir,TELEGRAM_OWNER_ID:id,TELEGRAM_BOT_TOKEN:'123:test'},
    encoding:'utf8',timeout:10000
  });
  assert.match(run(owner).stderr,/--bind-owner/);
  assert.equal(run(owner,'--bind-owner','77').status,1);
  checkLegacy(path);
  const migration = run(owner,'--bind-owner',owner);
  assert.equal(migration.status,0,migration.stderr);
  assert.equal(readdirSync(dir).filter(name=>name.startsWith('before-owner-')).length,1);
  assert.match(run('77').stderr,/another owner/);
  assert.equal(existsSync(join(dir,'bot.lock')),false);
});
