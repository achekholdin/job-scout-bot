import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaults, defaultSearch } from './core.js';
import { migratePrivateSources } from './repositories/sqlite/private-migration.js';
import { migrateDescriptions } from './repositories/sqlite/description-migration.js';

export class OwnershipError extends Error {}

function backup(db, path, prefix = 'before-owner-') {
  // SQLite includes committed WAL pages. Never overwrite an earlier snapshot.
  const dir = mkdtempSync(join(dirname(path), prefix));
  const file = join(dir, 'jobs.sqlite');
  db.prepare('VACUUM INTO ?').run(file);
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
      throw Error('SQLite backup integrity check failed');
    }
  } finally {
    copy.close();
  }
  return file;
}

export function initialize(db, path, { owner, confirmOwner, timezone = 'Europe/Sofia' }) {
  if (!/^[1-9]\d*$/.test(owner) || typeof owner !== 'string') {
    throw new OwnershipError('Enter a numeric Telegram ID for the owner.');
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const bound = tables.has('users');
  let privateSourcesReady = false;
  if (bound) {
    const user = db.prepare("SELECT user_id FROM users WHERE role='owner'").get();
    if (user?.user_id !== owner) {
      throw new OwnershipError('Database belongs to another owner. Check TELEGRAM_OWNER_ID and DATA_DIR.');
    }
    if (confirmOwner !== undefined) throw new OwnershipError('Database already linked. Start without --bind-owner.');
    privateSourcesReady = !!db.prepare("SELECT 1 FROM settings WHERE key='private_sources_v1'").get();
    if (privateSourcesReady && db.prepare("SELECT 1 FROM settings WHERE key='plain_descriptions_v1'").get()) return;
  }

  const legacy = tables.size > 0;
  if (legacy && !bound && confirmOwner !== owner) {
    throw new OwnershipError('Unlinked database. Confirm ID previous owner as described in docs/SETUP_RU.md (--bind-owner).');
  }
  if (!legacy && confirmOwner !== undefined) throw new OwnershipError('No legacy database to link. Check DATA_DIR.');

  const prefix = privateSourcesReady ? 'before-descriptions-' : bound ? 'before-private-' : 'before-owner-';
  const snapshot = legacy ? backup(db, path, prefix) : undefined;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!bound) {
      createCatalog(db);
      migratePersonalData(db, tables, owner, timezone);
    }
    if (!privateSourcesReady) migratePrivateSources(db, owner);
    migrateDescriptions(db);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid ownership reference');
    db.exec('COMMIT');
    return snapshot;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migratePersonalData(db, tables, owner, timezone) {
  const previous = db.prepare("SELECT value FROM settings WHERE key='config'").get();
  const { offset = 0, interval = 60, nextScan = 0, ...personal } =
    previous ? JSON.parse(previous.value) : { ...defaults, timezone };

  db.exec(`
    CREATE TABLE users(user_id TEXT PRIMARY KEY NOT NULL, role TEXT NOT NULL);
    CREATE UNIQUE INDEX single_owner ON users(role) WHERE role='owner';
    CREATE TABLE user_settings(user_id TEXT PRIMARY KEY NOT NULL REFERENCES users, data TEXT NOT NULL);
    CREATE TABLE source_subscriptions(
      user_id TEXT NOT NULL REFERENCES users, source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), PRIMARY KEY(user_id,source_id));
  `);
  db.prepare("INSERT INTO users VALUES(?, 'owner')").run(owner);
  db.prepare('INSERT INTO user_settings VALUES(?,?)').run(owner, JSON.stringify(personal));
  db.prepare("INSERT INTO settings VALUES('bot',?)").run(JSON.stringify({ offset, interval, nextScan }));
  db.exec("DELETE FROM settings WHERE key='config'");

  for (const table of ['searches', 'job_marks', 'notices']) {
    if (tables.has(table)) db.exec(`ALTER TABLE ${table} RENAME TO old_${table}`);
  }
  db.exec(`
    CREATE TABLE searches(id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, data TEXT NOT NULL);
    CREATE INDEX searches_by_user ON searches(user_id,id);
    CREATE TABLE job_marks(user_id TEXT NOT NULL REFERENCES users, job_id TEXT NOT NULL,
      state TEXT NOT NULL, updated INTEGER NOT NULL, reason TEXT, PRIMARY KEY(user_id,job_id,state));
    CREATE TABLE notices(user_id TEXT NOT NULL REFERENCES users, job_id TEXT NOT NULL,
      state TEXT NOT NULL, searches TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(user_id,job_id));
    CREATE INDEX notices_by_user ON notices(user_id,state,created);
  `);
  if (tables.has('searches')) {
    db.prepare('INSERT INTO searches SELECT id,?,data FROM old_searches').run(owner);
    db.exec('DROP TABLE old_searches');
  }
  if (tables.has('job_marks')) {
    db.prepare('INSERT INTO job_marks SELECT ?,job_id,state,updated,reason FROM old_job_marks').run(owner);
    db.exec('DROP TABLE old_job_marks');
  }
  db.exec('CREATE INDEX marks_by_state ON job_marks(user_id,state,updated DESC)');
  if (tables.has('job_actions')) {
    if (!db.prepare("SELECT 1 FROM settings WHERE key='independent_job_marks'").get()) {
      db.prepare('INSERT OR IGNORE INTO job_marks(user_id,job_id,state,updated) SELECT ?,job_id,state,updated FROM job_actions').run(owner);
    }
    db.exec('DROP TABLE job_actions');
  }
  if (tables.has('notices')) {
    db.prepare('INSERT INTO notices SELECT ?,job_id,state,searches,created FROM old_notices').run(owner);
    db.exec('DROP TABLE old_notices');
  }
  if (!previous) {
    db.prepare('INSERT INTO searches(user_id,data) VALUES(?,?)').run(owner, JSON.stringify(defaultSearch));
    db.prepare('INSERT INTO sources(data) VALUES(?)').run(JSON.stringify({
      type:'devbg', name:'DEV.BG QA', cursor:null, failures:0, nextTry:0
    }));
  }
  db.prepare(`INSERT INTO source_subscriptions
    SELECT ?,id,coalesce(json_extract(data,'$.enabled'),0) FROM sources`).run(owner);
  db.exec("UPDATE sources SET data=json_remove(data,'$.enabled')");
}

function createCatalog(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL, first_seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publications(
      job_id TEXT NOT NULL, source_id INTEGER NOT NULL, data TEXT NOT NULL,
      last_seen INTEGER NOT NULL, active INTEGER NOT NULL,
      PRIMARY KEY(job_id,source_id)
    );
    CREATE INDEX IF NOT EXISTS publications_source ON publications(source_id,active);
    CREATE INDEX IF NOT EXISTS jobs_recent ON jobs(first_seen DESC,id);
    CREATE TABLE IF NOT EXISTS scan_history(source_id INTEGER NOT NULL,checked INTEGER NOT NULL,
      received INTEGER,added INTEGER,queued INTEGER,missing_mode INTEGER,error TEXT);
    CREATE INDEX IF NOT EXISTS scans_by_source ON scan_history(source_id,checked);
    CREATE TABLE IF NOT EXISTS job_links(link_id TEXT PRIMARY KEY,job_id TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS job_text USING fts5(job_id UNINDEXED,title,company,description);
  `);
  if (!db.prepare("SELECT 1 FROM settings WHERE key='catalog_schema'").get()) {
    db.exec(`
      INSERT INTO job_text(job_id,title,company,description)
        SELECT id,json_extract(data,'$.title'),json_extract(data,'$.company'),json_extract(data,'$.description') FROM jobs;
      INSERT INTO job_links SELECT id,id FROM jobs;
      INSERT OR IGNORE INTO publications SELECT jobs.id,sources.id,jobs.data,jobs.first_seen,1
        FROM jobs JOIN sources ON sources.id=json_extract(jobs.data,'$.sourceId');
      INSERT INTO settings VALUES ('catalog_schema','1');
      `);
  }
}
