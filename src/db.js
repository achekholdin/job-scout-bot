import { DatabaseSync } from 'node:sqlite';
import { defaults, defaultSearch, matches, idFor } from './core.js';
export class Store {
  constructor(path, timezone = 'Europe/Sofia') {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS searches(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT NOT NULL, first_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notices(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, searches TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS publications(
        job_id TEXT NOT NULL, source_id INTEGER NOT NULL, data TEXT NOT NULL,
        last_seen INTEGER NOT NULL, active INTEGER NOT NULL,
        PRIMARY KEY(job_id,source_id)
      );
      CREATE INDEX IF NOT EXISTS publications_source ON publications(source_id,active);
      CREATE INDEX IF NOT EXISTS jobs_recent ON jobs(first_seen DESC,id);
      CREATE TABLE IF NOT EXISTS job_actions(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS job_links(link_id TEXT PRIMARY KEY,job_id TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS job_text USING fts5(job_id UNINDEXED,title,company,description);
    `);
    if (!this.db.prepare("SELECT 1 FROM settings WHERE key='catalog_schema'").get()) {
      this.db.exec(`BEGIN IMMEDIATE;
        INSERT INTO job_text(job_id,title,company,description)
          SELECT id,json_extract(data,'$.title'),json_extract(data,'$.company'),json_extract(data,'$.description') FROM jobs;
        INSERT INTO job_links SELECT id,id FROM jobs;
        INSERT OR IGNORE INTO publications SELECT jobs.id,sources.id,jobs.data,jobs.first_seen,1
          FROM jobs JOIN sources ON sources.id=json_extract(jobs.data,'$.sourceId');
        INSERT INTO settings VALUES ('catalog_schema','1');
        COMMIT;`);
    }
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
  get(t,id) {
    const row=this.db.prepare(`SELECT data FROM ${this.table(t)} WHERE id=?`).get(Number(id));
    return row&&{...JSON.parse(row.data),id:Number(id)};
  }
  add(t,v) {
    if(t!=='sources') return Number(this.db.prepare(`INSERT INTO ${this.table(t)}(data) VALUES(?)`).run(JSON.stringify(v)).lastInsertRowid);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const {id}=this.db.prepare(`SELECT max(
        coalesce((SELECT max(id) FROM sources),0),
        coalesce((SELECT max(source_id) FROM publications),0),
        coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key='source_sequence'),0)
      )+1 AS id`).get();
      this.db.prepare('INSERT INTO sources VALUES(?,?)').run(id,JSON.stringify(v));
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_sequence',?)").run(String(id));
      this.db.exec('COMMIT');
      return id;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  put(t,id,v) { this.db.prepare(`UPDATE ${this.table(t)} SET data=? WHERE id=?`).run(JSON.stringify(v),Number(id)); }
  remove(t,id) {
    if (t==='sources') {
      const source=this.get(t,id);
      if(source) this.ingest([],source,[],true,true);
      return;
    }
    this.db.prepare(`DELETE FROM ${this.table(t)} WHERE id=?`).run(Number(id));
  }
  ingest(jobs, source, searches, complete=false, removing=false) {
    let added=0, queued=0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const seenAt=Date.now();
      const sourceRecords=this.all('sources');
      const enabledSources=new Set(sourceRecords.filter(item=>item.enabled).map(item=>item.id));
      const upsertPublication=this.db.prepare(`INSERT INTO publications VALUES(?,?,?,?,1)
        ON CONFLICT(job_id,source_id) DO UPDATE SET data=excluded.data,last_seen=excluded.last_seen,active=1`);
      const previous=complete ? this.db.prepare('SELECT job_id FROM publications WHERE source_id=? AND active=1').all(source.id) : [];
      const seen=new Set();
      const findLink=this.db.prepare('SELECT job_id FROM job_links WHERE link_id=?');
      const addLink=this.db.prepare('INSERT OR IGNORE INTO job_links VALUES(?,?)');
      for (const job of jobs) {
        const apply=job.applyUrl&&idFor(job.applyUrl);
        const id=findLink.get(job.id)?.job_id || (apply&&findLink.get(apply)?.job_id) || job.id;
        addLink.run(job.id,id);
        if(apply) addLink.run(apply,id);
        if(!seen.has(id)) upsertPublication.run(id,source.id,JSON.stringify({...job,id,sourceId:source.id}),seenAt);
        seen.add(id);
      }
      for (const {job_id:id} of previous) {
        if (!seen.has(id)) this.db.prepare('UPDATE publications SET active=0 WHERE job_id=? AND source_id=?').run(id,source.id);
      }
      for (const id of new Set([...seen,...previous.map(row=>row.job_id)])) {
        const row=this.db.prepare('SELECT data FROM jobs WHERE id=?').get(id);
        const old=row&&JSON.parse(row.data);
        const publications=this.db.prepare('SELECT data,last_seen FROM publications WHERE job_id=? AND active=1 ORDER BY last_seen DESC,source_id').all(id);
        if (!publications.length) {
          this.db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify({...old,active:false}),id);
          continue;
        }
        const candidates=publications.map(publication=>JSON.parse(publication.data));
        candidates.sort((a,b)=>Number(enabledSources.has(b.sourceId))-Number(enabledSources.has(a.sourceId))||
          (b.description||'').length-(a.description||'').length);
        const j={...candidates[0],active:true,lastSeenAt:publications[0].last_seen};
        for (const field of ['company','location','description','mode','level','salary','publishedAt','applyUrl','employmentType','countries','remoteCountries']) {
          if (!j[field] || j[field]==='unknown' || Array.isArray(j[field])&&!j[field].length) {
            const value=candidates.find(candidate=>candidate[field]&&candidate[field]!=='unknown'&&
              (!Array.isArray(candidate[field])||candidate[field].length))?.[field];
            if (value) j[field]=value;
          }
        }
        this.db.prepare('INSERT INTO jobs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(id,JSON.stringify(j),seenAt);
        if (!old||['title','company','description'].some(field=>old[field]!==j[field])) {
          if (old) this.db.prepare('DELETE FROM job_text WHERE job_id=?').run(id);
          this.db.prepare('INSERT INTO job_text VALUES(?,?,?,?)').run(id,j.title,j.company||'',j.description||'');
        }
        if (!old) added++;
        if (!seen.has(id) || this.db.prepare('SELECT 1 FROM notices WHERE job_id=?').get(id)) continue;
        const hits=searches.filter(s=>matches(j,s)&&(!old||old.active===false||!matches(old,s))).map(s=>s.name);
        if(hits.length) {
          const send = source.initialized || queued < 10;
          this.db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?,?)').run(j.id,send?'pending':'suppressed',JSON.stringify(hits),Date.now());
          if(send) queued++;
        }
      }
      if(removing) this.db.prepare('DELETE FROM sources WHERE id=?').run(source.id);
      else this.put('sources',source.id,{...source,initialized:true,lastAdded:added,lastQueued:queued});
      this.db.exec('COMMIT');
      return {added,queued};
    } catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  pending() { return this.db.prepare("SELECT j.data,n.searches,a.state FROM notices n JOIN jobs j ON n.job_id=j.id LEFT JOIN job_actions a ON a.job_id=j.id WHERE n.state='pending' ORDER BY n.created LIMIT 10").all().map(r=>({...JSON.parse(r.data),searches:JSON.parse(r.searches),action:r.state})); }
  delivered(id) { this.db.prepare("UPDATE notices SET state='sent' WHERE job_id=?").run(id); }
  deliveredDigest(ids,day) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of ids) this.delivered(id);
      this.patch({lastDigest:day});
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  suppress(id) { this.db.prepare("UPDATE notices SET state='suppressed' WHERE job_id=?").run(id); }
  stats() { return {jobs:this.db.prepare('SELECT count(*) n FROM jobs').get().n, pending:this.db.prepare("SELECT count(*) n FROM notices WHERE state='pending'").get().n}; }
  catalog(search, page=1, size=5, query='') {
    const jobs=[];
    let remaining=(page-1)*size;
    const terms=query.match(/[\p{L}\p{N}]+/gu)?.slice(0,12) || [];
    const select='SELECT j.data,a.state FROM jobs j LEFT JOIN job_actions a ON a.job_id=j.id';
    const rows=terms.length
      ? this.db.prepare(`${select} JOIN job_text ON job_text.job_id=j.id
        WHERE job_text MATCH ? ORDER BY bm25(job_text,0,5,2,1),j.first_seen DESC,j.id`).iterate(terms.map(term=>`"${term}"`).join(' AND '))
      : this.db.prepare(`${select} ORDER BY j.first_seen DESC,j.id`).iterate();
    for (const row of rows) {
      const job=JSON.parse(row.data);
      if (job.active===false || row.state==='hidden' || !matches(job,{...search,enabled:true})) continue;
      if (remaining>0) {remaining--;continue;}
      if (jobs.length===size) return {jobs,hasMore:true};
      jobs.push({...job,action:row.state});
    }
    return {jobs,hasMore:false};
  }
  setJobAction(id,state) {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(id)) return false;
    this.db.prepare('INSERT OR REPLACE INTO job_actions VALUES(?,?,?)').run(id,state,Date.now());
    return true;
  }
  getJob(id) {
    const job=this.db.prepare('SELECT data FROM jobs WHERE id=?').get(id);
    return job&&JSON.parse(job.data);
  }
  trackedJobs(state) {
    return this.db.prepare(`SELECT j.data FROM job_actions a JOIN jobs j ON j.id=a.job_id
      WHERE a.state=? ORDER BY a.updated DESC LIMIT 10`).all(state).map(row=>JSON.parse(row.data));
  }
  close() {this.db.close();}
}
