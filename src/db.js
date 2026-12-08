import { DatabaseSync } from 'node:sqlite';
import { defaults, defaultSearch, matches } from './core.js';
export class Store {
  constructor(path, timezone = 'Europe/Sofia') {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS searches(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL, first_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notices(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, searches TEXT NOT NULL, created INTEGER NOT NULL);
    `);
    if (!this.db.prepare('SELECT 1 FROM settings WHERE key=?').get('config')) {
      this.config({...defaults, timezone});
      this.add('searches', defaultSearch);
      this.add('sources', {type:'devbg', name:'DEV.BG QA', enabled:false, cursor:null, failures:0, nextTry:0});
    }
  }
  config(v) { if(v) this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('config',JSON.stringify(v)); return JSON.parse(this.db.prepare('SELECT value FROM settings WHERE key=?').get('config').value); }
  patch(v) { return this.config({...this.config(),...v}); }
  table(t) { if(!['sources','searches'].includes(t)) throw Error('Invalid table'); return t; }
  all(t) { return this.db.prepare(`SELECT * FROM ${this.table(t)} ORDER BY id`).all().map(r=>({...JSON.parse(r.data),id:r.id})); }
  get(t,id) { return this.all(t).find(x=>x.id===Number(id)); }
  add(t,v) { return Number(this.db.prepare(`INSERT INTO ${this.table(t)}(data) VALUES(?)`).run(JSON.stringify(v)).lastInsertRowid); }
  put(t,id,v) { this.db.prepare(`UPDATE ${this.table(t)} SET data=? WHERE id=?`).run(JSON.stringify(v),Number(id)); }
  remove(t,id) { this.db.prepare(`DELETE FROM ${this.table(t)} WHERE id=?`).run(Number(id)); }
  ingest(jobs, source, searches) {
    let added=0, queued=0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for(const j of jobs) {
        const fresh = !this.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(j.id);
        this.db.prepare('INSERT INTO jobs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(j.id,JSON.stringify(j),Date.now());
        if(!fresh) continue;
        added++;
        const hits=searches.filter(s=>matches(j,s)).map(s=>s.name);
        if(hits.length) {
          const send = source.initialized || queued < 10;
          this.db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?,?)').run(j.id,send?'pending':'suppressed',JSON.stringify(hits),Date.now());
          if(send) queued++;
        }
      }
      this.put('sources',source.id,{...source,initialized:true});
      this.db.exec('COMMIT');
      return {added,queued};
    } catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  pending() { return this.db.prepare("SELECT j.data,n.searches FROM notices n JOIN jobs j ON n.job_id=j.id WHERE n.state='pending' ORDER BY n.created LIMIT 10").all().map(r=>({...JSON.parse(r.data),searches:JSON.parse(r.searches)})); }
  delivered(id) { this.db.prepare("UPDATE notices SET state='sent' WHERE job_id=?").run(id); }
  suppress(id) { this.db.prepare("UPDATE notices SET state='suppressed' WHERE job_id=?").run(id); }
  stats() { return {jobs:this.db.prepare('SELECT count(*) n FROM jobs').get().n, pending:this.db.prepare("SELECT count(*) n FROM notices WHERE state='pending'").get().n}; }
  recent() { return this.db.prepare('SELECT data FROM jobs ORDER BY first_seen DESC LIMIT 1000').all().map(r=>JSON.parse(r.data)); }
  close() {this.db.close();}
}
