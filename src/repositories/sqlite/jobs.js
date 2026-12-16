function readData(row) {
  return row && JSON.parse(row.data);
}

export function createJobRepository(db, userId) {
  const find = db.prepare('SELECT data FROM jobs WHERE id=?');
  const findLink = db.prepare('SELECT job_id FROM job_links WHERE link_id=?');
  const addLink = db.prepare('INSERT OR IGNORE INTO job_links(link_id,job_id) VALUES(?,?)');
  const activeIds = db.prepare('SELECT job_id FROM publications WHERE source_id=? AND active=1');
  const publication = db.prepare('SELECT data FROM publications WHERE job_id=? AND source_id=? AND active=1');
  const publications = db.prepare(`SELECT data,last_seen FROM publications
    WHERE job_id=? AND active=1 ORDER BY last_seen DESC,source_id`);
  const upsertPublication = db.prepare(`INSERT INTO publications(job_id,source_id,data,last_seen,active)
    VALUES(?,?,?,?,1) ON CONFLICT(job_id,source_id) DO UPDATE SET
    data=excluded.data,last_seen=excluded.last_seen,active=1`);
  const deactivate = db.prepare('UPDATE publications SET active=0 WHERE job_id=? AND source_id=?');
  const upsert = db.prepare(`INSERT INTO jobs(id,data,first_seen) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET data=excluded.data`);
  const retire = db.prepare('UPDATE jobs SET data=? WHERE id=?');
  const removeText = db.prepare('DELETE FROM job_text WHERE job_id=?');
  const addText = db.prepare('INSERT INTO job_text(job_id,title,company,description) VALUES(?,?,?,?)');

  return {
    count: () => db.prepare('SELECT count(*) n FROM jobs').get().n,
    get: id => readData(find.get(id)),
    resolveLinks(jobId, applyId) {
      const id = findLink.get(jobId)?.job_id || (applyId && findLink.get(applyId)?.job_id) || jobId;
      addLink.run(jobId, id);
      if (applyId) addLink.run(applyId, id);
      return id;
    },
    activeIds: sourceId => activeIds.all(sourceId).map(row => row.job_id),
    publication: (id, sourceId) => readData(publication.get(id, sourceId)),
    publications(id) {
      return publications.all(id).map(row => ({job: readData(row), lastSeen: row.last_seen}));
    },
    savePublication(job, seenAt) {
      upsertPublication.run(job.id, job.sourceId, JSON.stringify(job), seenAt);
    },
    deactivate(id, sourceId) {
      deactivate.run(id, sourceId);
    },
    retire(id, previous) {
      retire.run(JSON.stringify({...previous, active: false}), id);
    },
    save(job, previous, seenAt) {
      upsert.run(job.id, JSON.stringify(job), seenAt);
      if (!previous || ['title','company','description'].some(field => previous[field] !== job[field])) {
        if (previous) removeText.run(job.id);
        addText.run(job.id, job.title, job.company || '', job.description || '');
      }
    },
    *visible(query) {
      const terms = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) || [];
      const select = 'SELECT j.data FROM jobs j';
      const visible = `NOT EXISTS(SELECT 1 FROM job_marks
        WHERE user_id=? AND job_id=j.id AND state='hidden')`;
      const rows = terms.length
        ? db.prepare(`${select} JOIN job_text ON job_text.job_id=j.id
            WHERE job_text MATCH ? AND ${visible} ORDER BY bm25(job_text,0,5,2,1),j.first_seen DESC,j.id`)
          .iterate(terms.map(term => `"${term}"`).join(' AND '), userId)
        : db.prepare(`${select} WHERE ${visible} ORDER BY j.first_seen DESC,j.id`).iterate(userId);
      for (const row of rows) yield readData(row);
    },
    setAction(id, state) {
      if (!find.get(id)) return false;
      if (state === 'unhide') {
        db.prepare("DELETE FROM job_marks WHERE user_id=? AND job_id=? AND state='hidden'").run(userId, id);
      } else if (['saved','applied','hidden'].includes(state)) {
        db.prepare('INSERT OR IGNORE INTO job_marks(user_id,job_id,state,updated) VALUES(?,?,?,?)')
          .run(userId, id, state, Date.now());
      } else return false;
      return true;
    },
    hideReason(id, reason) {
      if (!['role','country','mode'].includes(reason)) return false;
      return db.prepare("UPDATE job_marks SET reason=? WHERE user_id=? AND job_id=? AND state='hidden'")
        .run(reason, userId, id).changes > 0;
    },
    tracked(state, page = 1, size = 10) {
      return db.prepare(`SELECT j.data FROM job_marks a JOIN jobs j ON j.id=a.job_id
        WHERE a.user_id=? AND a.state=? ORDER BY a.updated DESC,j.id LIMIT ? OFFSET ?`)
        .all(userId, state, size, (page - 1) * size).map(readData);
    },
  };
}
