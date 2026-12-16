import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db.js';
import { defaultSearch, normalizeJob } from '../src/core.js';
import { catalog } from '../src/services/catalog.js';

const vacancy = n => normalizeJob({
  title: 'QA Engineer', description: 'Playwright', url: 'https://example.com/jobs/' + n,
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-repositories-'));
  const path = join(dir, 'jobs.sqlite');
  const store = new Store(path, {owner:'42'});
  // Inject failures after several successful writes without exposing the
  // application's connection or replacing its transaction implementation.
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return {store, db};
}

test('a late scan failure rolls back jobs, search index, notifications and source cursor together', t => {
  const {store, db} = fixture(t);
  const source = store.get('sources', 1);
  const scan = () => store.ingest([vacancy(1)], {...source, cursor:{uid:77}}, [defaultSearch], true);
  db.exec(`CREATE TRIGGER reject_scan BEFORE INSERT ON scan_history
    BEGIN SELECT RAISE(ABORT, 'scan failed'); END`);
  assert.throws(scan, /scan failed/);
  assert.deepEqual(store.stats(), {jobs:0, pending:0});
  assert.deepEqual(store.get('sources', 1), source);
  for (const table of ['publications', 'job_text', 'job_links', 'notices', 'scan_history']) {
    assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0, table);
  }
  assert.throws(() => store.recordScanFailure({...source, error:'offline', failures:1}), /scan failed/);
  assert.deepEqual(store.get('sources', 1), source);

  db.exec('DROP TRIGGER reject_scan');
  assert.deepEqual(scan(), {added:1, queued:1});
  assert.equal(store.get('sources', 1).cursor.uid, 77);
  assert.equal(store.catalog(defaultSearch, 1, 5, 'Playwright').jobs.length, 1);
  assert.equal(store.week(1).scans, 1);
});

test('digest delivery and lastDigest are committed or rolled back together', t => {
  const {store, db} = fixture(t);
  const items = [vacancy(1), vacancy(2)];
  store.ingest(items, store.get('sources', 1), [defaultSearch]);
  const digest = () => store.deliveredDigest(items.map(item => item.id), '2026-01-02');
  db.exec(`CREATE TRIGGER reject_digest BEFORE UPDATE ON user_settings
    BEGIN SELECT RAISE(ABORT, 'settings failed'); END`);
  assert.throws(digest, /settings failed/);
  assert.equal(store.pending().length, 2);
  assert.equal(store.config().lastDigest, undefined);
  db.exec('DROP TRIGGER reject_digest');
  digest();
  assert.equal(store.pending().length, 0);
  assert.equal(store.config().lastDigest, '2026-01-02');
});

test('removing a source refreshes the surviving publication and its FTS entry atomically', t => {
  const {store, db} = fixture(t);
  const source = store.get('sources', 1);
  const otherId = store.add('sources', {type:'ashby', enabled:true});
  const item = vacancy(1);
  store.ingest([item], source, []);
  store.ingest([{...item, description:'Cypress'}], store.get('sources', otherId), []);
  const results = term => store.catalog(defaultSearch, 1, 5, term).jobs.length;
  assert.equal(results('Cypress'), 1);
  db.exec(`CREATE TRIGGER reject_refresh BEFORE UPDATE ON jobs
    BEGIN SELECT RAISE(ABORT, 'refresh failed'); END`);
  assert.throws(() => store.remove('sources', otherId), /refresh failed/);
  assert.equal(store.get('sources', otherId).enabled, true);
  assert.equal(results('Cypress'), 1);
  db.exec('DROP TRIGGER reject_refresh');
  store.remove('sources', String(otherId));
  assert.equal(results('Cypress'), 0);
  assert.equal(results('Playwright'), 1);
  assert.equal(store.getJob(item.id).sourceId, source.id);
  assert.ok(store.add('sources', {type:'ashby', enabled:true}) > otherId);
});

test('catalog pagination uses a lazy repository iterator without a database', () => {
  let read = 0;
  const jobs = {
    *visible(query) {
      assert.equal(query, 'Playwright');
      for (let n = 1; n <= 10; n++) {
        read++;
        yield vacancy(n);
      }
    },
  };
  const page = catalog(jobs, defaultSearch, 2, 2, 'Playwright');
  assert.deepEqual(page.jobs.map(item => item.id), [vacancy(3).id, vacancy(4).id]);
  assert.equal(page.hasMore, true);
  assert.equal(read, 5);
});
