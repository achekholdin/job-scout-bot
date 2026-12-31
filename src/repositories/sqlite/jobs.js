import { scopedId } from '../../services/visibility.js';
import { inferMode } from '../../core.js';
import { withSalary } from '../../services/salary.js';

function readData(row) {
  const job=row&&JSON.parse(row.data);
  if(job && !job.mode && inferMode(job.title,job.location)) job.mode='remote';
  if(job?.expiresAt&&job.expiresAt<=Date.now()) job.active=false;
  return job && withSalary(job);
}

export function createJobRepository(db, userId) {
  const find = db.prepare('SELECT data FROM jobs WHERE id=? AND (owner_id IS NULL OR owner_id=?)');
  const get = id => readData(find.get(id, userId));
  const findLink = db.prepare('SELECT job_id FROM job_links WHERE link_id=?');
  const addLink = db.prepare('INSERT OR IGNORE INTO job_links(link_id,job_id) VALUES(?,?)');
  const activeIds = db.prepare(`SELECT job_id FROM publications p JOIN jobs j ON j.id=p.job_id
    WHERE source_id=? AND active=1 AND (j.owner_id IS NULL OR j.owner_id=?)`);
  const active = `FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE p.job_id=? AND p.active=1 AND s.owner_id IS ?`;
  const publication = db.prepare(`SELECT p.data ${active} AND p.source_id=?`);
  const publications = db.prepare(`SELECT p.data,p.last_seen ${active} ORDER BY p.last_seen DESC,p.source_id`);
  const ownerFor = id => id.startsWith('p:') ? userId : null;
  const upsertPublication = db.prepare(`INSERT INTO publications(job_id,source_id,data,last_seen,active)
    VALUES(?,?,?,?,1) ON CONFLICT(job_id,source_id) DO UPDATE SET
    data=excluded.data,last_seen=excluded.last_seen,active=1`);
  const deactivate = db.prepare('UPDATE publications SET active=0 WHERE job_id=? AND source_id=?');
  const upsert = db.prepare(`INSERT INTO jobs(id,data,first_seen,owner_id) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE jobs.owner_id IS excluded.owner_id`);
  const retire = db.prepare('UPDATE jobs SET data=? WHERE id=? AND owner_id IS ?');
  function index(table) {
    return {
      remove: db.prepare(`DELETE FROM ${table} WHERE job_id=?`),
      add: db.prepare(`INSERT INTO ${table}(job_id,title,company,description) VALUES(?,?,?,?)`),
    };
  }
  const publicText = index('job_text');
  const privateText = index('private_job_text');

  return {
    count: () => db.prepare('SELECT count(*) n FROM jobs WHERE owner_id IS NULL OR owner_id=?').get(userId).n,
    get,
    resolveLinks(rawId, rawApplyId, isPrivate,sourceId,item) {
      const owner = isPrivate ? userId : null;
      const jobId = scopedId(rawId, owner);
      const applyId = rawApplyId && scopedId(rawApplyId, owner);
      const existing=findLink.get(jobId)?.job_id;
      const alias=applyId&&findLink.get(applyId)?.job_id;
      // A different listing on the same board may reuse an application form
      // even across incremental imports. Preserve true aliases of the same role.
      const prior=!existing&&alias&&sourceId&&readData(publication.get(alias,owner,sourceId));
      const reused=prior&&(prior.title!==item.title||prior.company!==item.company||prior.location!==item.location);
      const id=existing||(!reused&&alias)||jobId;
      if (ownerFor(id) !== owner) throw Error('Job link visibility mismatch');
      addLink.run(jobId, id);
      if (applyId) addLink.run(applyId, id);
      return id;
    },
    activeIds: sourceId => activeIds.all(sourceId, userId).map(row => row.job_id),
    publication: (id, sourceId) => readData(publication.get(id, ownerFor(id), sourceId)),
    publications(id) {
      return publications.all(id, ownerFor(id)).map(row => ({job: readData(row), lastSeen: row.last_seen}));
    },
    savePublication(job, seenAt) {
      upsertPublication.run(job.id, job.sourceId, JSON.stringify(job), seenAt);
    },
    deactivate(id, sourceId) {
      deactivate.run(id, sourceId);
    },
    notifyChange(id,at,label){
      db.prepare(`INSERT OR REPLACE INTO job_tasks(user_id,job_id,kind,due,state,label)
        SELECT m.user_id,m.job_id,'change',?,'pending',? FROM job_marks m
        JOIN jobs j ON m.job_id=j.id JOIN user_settings u ON u.user_id=m.user_id
        WHERE m.job_id=? AND m.state='saved' AND (j.owner_id IS NULL OR j.owner_id=m.user_id)
        AND json_extract(u.data,'$.watchChanges')=1`).run(at,label,id);
    },
    retire(id, previous) {
      retire.run(JSON.stringify({...previous, active: false}), id, ownerFor(id));
    },
    save(job, previous, seenAt) {
      const owner = ownerFor(job.id);
      if (!upsert.run(job.id, JSON.stringify(job), seenAt, owner).changes) throw Error('Job owner mismatch');
      if (!previous || ['title','company','description'].some(field => previous[field] !== job[field])) {
        const text = owner ? privateText : publicText;
        if (previous) text.remove.run(job.id);
        text.add.run(job.id, job.title, job.company || '', job.description || '');
      }
    },
    *starterJobs() {
      const candidates = db.prepare(`SELECT j.data FROM jobs j WHERE j.owner_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM job_marks WHERE user_id=? AND job_id=j.id AND state IN ('hidden','applied'))
        ORDER BY j.first_seen DESC,j.id`);
      for (const row of candidates.iterate(userId)) yield readData(row);
    },
    view(id) {
      if (!get(id)) return;
      db.prepare('INSERT OR REPLACE INTO job_views(user_id,job_id,viewed) VALUES(?,?,?)').run(userId,id,Date.now());
    },
    marks(id) {
      if (!get(id)) return [];
      return db.prepare('SELECT state FROM job_marks WHERE user_id=? AND job_id=?').all(userId,id).map(row=>row.state);
    },
    *visible(query,period) {
      const terms = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) || [];
      const select = 'SELECT j.data FROM jobs j';
      const days = period==='day'?1:period==='week'?7:0;
      const snapshot=period?.unread;
      const extra = period==='new'||snapshot ? ` AND NOT EXISTS(SELECT 1 FROM job_views v WHERE v.user_id=? AND v.job_id=j.id AND v.job_id NOT IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS(SELECT 1 FROM job_marks m WHERE m.user_id=? AND m.job_id=j.id AND m.state='applied')`
        : days ? ' AND j.first_seen>=?' : '';
      const params = [userId,userId];
      if(days) params.push(Date.now()-days*86400000);
      else if(extra) params.push(userId,JSON.stringify(snapshot||[]),userId);
      const visible = `NOT EXISTS(SELECT 1 FROM job_marks
        WHERE user_id=? AND job_id=j.id AND state='hidden')`+extra;
      const match = terms.map(term => `"${term}"`).join(' AND ');
      const rows = terms.length
        ? db.prepare(`WITH hits AS (
            SELECT job_id,bm25(job_text,0,5,2,1) score FROM job_text WHERE job_text MATCH ?
            UNION ALL
            SELECT job_id,bm25(private_job_text,0,5,2,1) FROM private_job_text WHERE private_job_text MATCH ?
          ) ${select} JOIN hits ON hits.job_id=j.id
          WHERE (j.owner_id IS NULL OR j.owner_id=?) AND ${visible}
          ORDER BY hits.score,j.first_seen DESC,j.id`).iterate(match, match, ...params)
        : db.prepare(`${select} WHERE (j.owner_id IS NULL OR j.owner_id=?) AND ${visible}
          ORDER BY j.first_seen DESC,j.id`).iterate(...params);
      for (const row of rows) yield readData(row);
    },
    setAction(id, state) {
      if (!get(id)) return false;
      if(state==='unsave') db.prepare("DELETE FROM job_tasks WHERE user_id=? AND job_id=? AND kind='change'").run(userId,id);
      if (['unhide','unsave','unapply'].includes(state)) {
        const mark = {unhide:'hidden',unsave:'saved',unapply:'applied'}[state];
        db.prepare('DELETE FROM job_marks WHERE user_id=? AND job_id=? AND state=?').run(userId,id,mark);
      } else if (['saved','applied','hidden'].includes(state)) {
        db.prepare('INSERT OR IGNORE INTO job_marks(user_id,job_id,state,updated) VALUES(?,?,?,?)')
          .run(userId, id, state, Date.now());
      } else return false;
      return true;
    },
    hideReason(id, reason) {
      if (!['role','country','mode'].includes(reason) || !get(id)) return false;
      return db.prepare("UPDATE job_marks SET reason=? WHERE user_id=? AND job_id=? AND state='hidden'")
        .run(reason, userId, id).changes > 0;
    },
    trackedIds(state){
      return db.prepare(`SELECT j.id FROM job_marks a JOIN jobs j ON j.id=a.job_id
        WHERE a.user_id=? AND a.state=? AND (j.owner_id IS NULL OR j.owner_id=a.user_id)
        ORDER BY a.updated DESC,j.id`).all(userId,state).map(row=>row.id);
    },
    tracked(state, page = 1, size = 10) {
      return db.prepare(`SELECT j.data FROM job_marks a JOIN jobs j ON j.id=a.job_id
        WHERE a.user_id=? AND a.state=? AND (j.owner_id IS NULL OR j.owner_id=a.user_id)
        ORDER BY a.updated DESC,j.id LIMIT ? OFFSET ?`)
        .all(userId, state, size, (page - 1) * size).map(readData);
    },
  };
}
