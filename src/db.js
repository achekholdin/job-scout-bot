import { DatabaseSync } from 'node:sqlite';
import { matches, evaluate, idFor } from './core.js';
import { initialize } from './storage.js';

export class Store {
  #userId;
  get userId() { return this.#userId; }
  constructor(path, {owner, timezone, confirmOwner} = {}) {
    this.#userId = owner;
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
      this.backupPath = initialize(this.db, path, { owner, timezone, confirmOwner });
      this.db.exec('PRAGMA journal_mode=WAL');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  botConfig() {
    return JSON.parse(this.db.prepare("SELECT value FROM settings WHERE key='bot'").get().value);
  }
  patchBot(changes) {
    const next = {...this.botConfig(), ...changes};
    this.db.prepare("UPDATE settings SET value=? WHERE key='bot'").run(JSON.stringify(next));
  }
  config() {
    return JSON.parse(this.db.prepare('SELECT data FROM user_settings WHERE user_id=?').get(this.#userId).data);
  }
  patch(changes) {
    const next = {...this.config(), ...changes};
    this.db.prepare('UPDATE user_settings SET data=? WHERE user_id=?').run(JSON.stringify(next), this.#userId);
    return next;
  }
  #records(table, id) {
    let sql;
    if (table === 'searches') sql = 'SELECT id,data FROM searches WHERE user_id=?';
    else if (table === 'sources') sql = `SELECT s.id,s.data,sub.enabled FROM sources s
      JOIN source_subscriptions sub ON sub.source_id=s.id WHERE sub.user_id=?`;
    else throw Error('Invalid table');
    const rows = id === undefined
      ? this.db.prepare(sql+' ORDER BY id').all(this.#userId)
      : this.db.prepare(sql+' AND id=?').all(this.#userId, Number(id));
    return rows.map(row => {
      const item = {...JSON.parse(row.data), id:row.id};
      if (table === 'sources') item.enabled = Boolean(row.enabled);
      return item;
    });
  }
  all(table) { return this.#records(table); }
  get(table,id) { return this.#records(table,Number(id))[0]; }
  #insertSource(id, {enabled, ...source}) {
    this.db.prepare('INSERT INTO sources VALUES(?,?)').run(id, JSON.stringify(source));
    this.db.prepare('INSERT INTO source_subscriptions VALUES(?,?,?)').run(this.#userId,id,Number(!!enabled));
  }
  add(t,v) {
    if (t === 'searches') return Number(this.db.prepare('INSERT INTO searches(user_id,data) VALUES(?,?)')
      .run(this.#userId,JSON.stringify(v)).lastInsertRowid);
    if (t !== 'sources') throw Error('Invalid table');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const {id}=this.db.prepare(`SELECT max(
        coalesce((SELECT max(id) FROM sources),0),
        coalesce((SELECT max(source_id) FROM publications),0),
        coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key='source_sequence'),0)
      )+1 AS id`).get();
      this.#insertSource(id,v);
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_sequence',?)").run(String(id));
      this.db.exec('COMMIT');
      return id;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  installCompanySources(companies) {
    const key='idagent_companies_v1';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.db.prepare('SELECT 1 FROM settings WHERE key=?').get(key)) {
        const existing=this.all('sources');
        let id=this.db.prepare(`SELECT max(
          coalesce((SELECT max(id) FROM sources),0),
          coalesce((SELECT max(source_id) FROM publications),0),
          coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key='source_sequence'),0)) AS id`).get().id;
        for (const {name,source,boardScope} of companies) {
          if (!source || existing.some(s=>s.type===source.type && (source.board ?
            s.board?.toLowerCase()===source.board.toLowerCase() && (s.region||'global')===(source.region||'global') : s.url===source.url))) continue;
          this.#insertSource(++id,{...source,name,boardScope,catalog:'idagent',enabled:true});
        }
        this.db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_sequence',?)").run(String(id));
        this.db.prepare('INSERT INTO settings VALUES (?,?)').run(key,'1');
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  put(t,id,v) {
    if (t === 'searches') {
      this.db.prepare('UPDATE searches SET data=? WHERE user_id=? AND id=?').run(JSON.stringify(v),this.#userId,Number(id));
      return;
    }
    if (t !== 'sources') throw Error('Invalid table');
    const {enabled, ...source} = v;
    this.db.exec('SAVEPOINT update_source');
    try {
      const result = this.db.prepare('UPDATE source_subscriptions SET enabled=? WHERE user_id=? AND source_id=?')
        .run(Number(!!enabled),this.#userId,Number(id));
      if (result.changes) this.db.prepare('UPDATE sources SET data=? WHERE id=?').run(JSON.stringify(source),Number(id));
      this.db.exec('RELEASE update_source');
    } catch (error) {
      this.db.exec('ROLLBACK TO update_source; RELEASE update_source');
      throw error;
    }
  }
  remove(t,id) {
    if (t==='sources') {
      const source=this.get(t,id);
      if(source) this.ingest([],source,[],true,true);
      return;
    }
    if (t !== 'searches') throw Error('Invalid table');
    this.db.prepare('DELETE FROM searches WHERE user_id=? AND id=?').run(this.#userId,Number(id));
  }
  ingest(jobs, source, searches, complete=false, removing=false) {
    let added=0, queued=0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const seenAt=Date.now();
      const sourceRecords=this.all('sources');
      if (!sourceRecords.some(item => item.id === source.id)) throw Error('Unknown source subscription');
      if (removing) {
        this.db.prepare('DELETE FROM source_subscriptions WHERE user_id=? AND source_id=?').run(this.#userId,source.id);
        if (this.db.prepare('SELECT 1 FROM source_subscriptions WHERE source_id=?').get(source.id)) {
          this.db.exec('COMMIT');
          return {added,queued};
        }
      }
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
        if(!seen.has(id)) {
          const publication={...job,id,sourceId:source.id};
          if(source.type==='devbg'&&!job.detailFetched) {
            const row=this.db.prepare('SELECT data FROM publications WHERE job_id=? AND source_id=? AND active=1').get(id,source.id);
            const previous=row&&JSON.parse(row.data);
            if(previous?.detailFetched>seenAt-7*86400000) {
              for(const field of ['mode','location','description','company','salary','remoteCountries']) {
                if(!publication[field]&&previous[field]) publication[field]=previous[field];
              }
              publication.detailFetched=previous.detailFetched;
            }
          }
          upsertPublication.run(id,source.id,JSON.stringify(publication),seenAt);
        }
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
        if (!seen.has(id) || this.db.prepare('SELECT 1 FROM notices WHERE user_id=? AND job_id=?').get(this.#userId,id)) continue;
        const hits=searches.filter(s=>matches(j,s)&&(!old||old.active===false||!matches(old,s))).map(s=>s.name);
        if(hits.length) {
          const send = source.initialized || queued < 10;
          this.db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?,?,?)').run(this.#userId,j.id,send?'pending':'suppressed',JSON.stringify(hits),Date.now());
          if(send) queued++;
        }
      }
      if(removing) this.db.prepare('DELETE FROM sources WHERE id=?').run(source.id);
      else {
        this.put('sources',source.id,{...source,initialized:true,lastAdded:added,lastQueued:queued});
        this.recordScan(source.id,jobs.length,added,queued,jobs.filter(j=>!j.mode||j.mode==='unknown').length,'');
      }
      this.db.exec('COMMIT');
      return {added,queued};
    } catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  recordScan(id,received,added,queued,missing,error) {
    const now=Date.now();
    this.db.prepare('INSERT INTO scan_history VALUES(?,?,?,?,?,?,?)').run(id,now,received,added,queued,missing,error);
    this.db.prepare('DELETE FROM scan_history WHERE source_id=? AND checked<?').run(id,now-30*86400000);
  }
  week(id) {
    return this.db.prepare(`SELECT count(*) scans,count(nullif(error,'')) errors,
      coalesce(sum(added),0) added,coalesce(sum(queued),0) queued,
      coalesce(sum(missing_mode),0) missing,coalesce(sum(received),0) received
      FROM scan_history WHERE source_id=? AND checked>=?`).get(id,Date.now()-7*86400000);
  }
  pending() { return this.db.prepare(`SELECT j.data,n.searches,
    (SELECT state FROM job_marks WHERE user_id=n.user_id AND job_id=j.id AND state IN ('applied','hidden') LIMIT 1) state
    FROM notices n JOIN jobs j ON n.job_id=j.id WHERE n.user_id=? AND n.state='pending' ORDER BY n.created LIMIT 10`).all(this.#userId).map(r=>({...JSON.parse(r.data),searches:JSON.parse(r.searches),action:r.state})); }
  delivered(id) { this.db.prepare("UPDATE notices SET state='sent' WHERE user_id=? AND job_id=?").run(this.#userId,id); }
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
  suppress(id) { this.db.prepare("UPDATE notices SET state='suppressed' WHERE user_id=? AND job_id=?").run(this.#userId,id); }
  stats() { return {jobs:this.db.prepare('SELECT count(*) n FROM jobs').get().n, pending:this.db.prepare("SELECT count(*) n FROM notices WHERE user_id=? AND state='pending'").get(this.#userId).n}; }
  catalog(search, page=1, size=5, query='',kind='match') {
    const jobs=[];
    let remaining=(page-1)*size;
    const terms=query.match(/[\p{L}\p{N}]+/gu)?.slice(0,12) || [];
    const select="SELECT j.data FROM jobs j";
    const visible="NOT EXISTS(SELECT 1 FROM job_marks WHERE user_id=? AND job_id=j.id AND state='hidden')";
    const rows=terms.length
      ? this.db.prepare(`${select} JOIN job_text ON job_text.job_id=j.id
        WHERE job_text MATCH ? AND ${visible} ORDER BY bm25(job_text,0,5,2,1),j.first_seen DESC,j.id`).iterate(terms.map(term=>`"${term}"`).join(' AND '),this.#userId)
      : this.db.prepare(`${select} WHERE ${visible} ORDER BY j.first_seen DESC,j.id`).iterate(this.#userId);
    for (const row of rows) {
      const job=JSON.parse(row.data);
      if (job.active===false) continue;
      const evaluation=evaluate(job,{...search,enabled:true});
      if(evaluation.kind!==kind) continue;
      if(search.skills?.length) {
        jobs.push({...job,evaluation});
        continue;
      }
      if (remaining>0) {remaining--;continue;}
      if (jobs.length===size) return {jobs,hasMore:true};
      jobs.push({...job,evaluation});
    }
    if(search.skills?.length) {
      jobs.sort((a,b)=>b.evaluation.skills.length-a.evaluation.skills.length);
      return {jobs:jobs.slice(remaining,remaining+size),hasMore:jobs.length>remaining+size};
    }
    return {jobs,hasMore:false};
  }
  setJobAction(id,state) {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(id)) return false;
    if(state==='unhide') this.db.prepare("DELETE FROM job_marks WHERE user_id=? AND job_id=? AND state='hidden'").run(this.#userId,id);
    else if(['saved','applied','hidden'].includes(state)) this.db.prepare('INSERT OR IGNORE INTO job_marks(user_id,job_id,state,updated) VALUES(?,?,?,?)').run(this.#userId,id,state,Date.now());
    else return false;
    return true;
  }
  hideReason(id,reason) {
    if(!['role','country','mode'].includes(reason)) return false;
    return this.db.prepare("UPDATE job_marks SET reason=? WHERE user_id=? AND job_id=? AND state='hidden'").run(reason,this.#userId,id).changes>0;
  }
  getJob(id) {
    const job=this.db.prepare('SELECT data FROM jobs WHERE id=?').get(id);
    return job&&JSON.parse(job.data);
  }
  trackedJobs(state,page=1,size=10) {
    return this.db.prepare(`SELECT j.data FROM job_marks a JOIN jobs j ON j.id=a.job_id
      WHERE a.user_id=? AND a.state=? ORDER BY a.updated DESC,j.id LIMIT ? OFFSET ?`).all(this.#userId,state,size,(page-1)*size).map(row=>JSON.parse(row.data));
  }
  close() {this.db.close();}
}
