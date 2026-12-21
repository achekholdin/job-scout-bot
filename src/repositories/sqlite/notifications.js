export function createNotificationRepository(db, userId) {
  const allowed = db.prepare('SELECT 1 FROM jobs WHERE id=? AND (owner_id IS NULL OR owner_id=?)');
  const exists = db.prepare(`SELECT 1 FROM notices n JOIN jobs j ON n.job_id=j.id
    WHERE n.user_id=? AND n.job_id=? AND (j.owner_id IS NULL OR j.owner_id=n.user_id)`);
  const insert = db.prepare(`INSERT OR IGNORE INTO notices(user_id,job_id,state,searches,created)
    VALUES(?,?,?,?,?)`);
  const update = db.prepare(`UPDATE notices SET state=? WHERE user_id=? AND job_id=?
    AND EXISTS (SELECT 1 FROM jobs j WHERE j.id=notices.job_id AND (j.owner_id IS NULL OR j.owner_id=notices.user_id))`);
  const visible = `FROM notices n JOIN jobs j ON n.job_id=j.id
    WHERE n.user_id=? AND n.state='pending' AND (j.owner_id IS NULL OR j.owner_id=n.user_id)`;
  const count = db.prepare('SELECT count(*) n ' + visible);
  const work = db.prepare("SELECT 1 FROM notices WHERE user_id=? AND state IN ('pending','sending') LIMIT 1");
  const oldest = db.prepare('SELECT min(n.created) oldest ' + visible);
  const notice = `SELECT j.data,n.searches,n.created,
      (SELECT state FROM job_marks WHERE user_id=n.user_id AND job_id=j.id
       AND state IN ('applied','hidden') LIMIT 1) AS action
    ${visible}`;
  const pending = db.prepare(notice+' AND n.rowid<=? ORDER BY n.created,n.rowid LIMIT 10');
  const byJob = db.prepare(notice+' AND n.job_id=?');

  return {
    has: id => Boolean(exists.get(userId, id)),
    countPending: () => count.get(userId).n,
    oldestPending: () => oldest.get(userId).oldest,
    hasWork: () => Boolean(work.get(userId)),
    pendingJob(id) {
      const row = byJob.get(userId,id);
      return row && {...JSON.parse(row.data),action:row.action,queuedAt:row.created};
    },
    add(id, searches, send) {
      if (!allowed.get(id, userId)) return false;
      const state = send ? 'pending' : 'suppressed';
      return insert.run(userId, id, state, JSON.stringify(searches), Date.now()).changes > 0;
    },
    pending(through = Number.MAX_SAFE_INTEGER) {
      return pending.all(userId, through).map(row => {
        const reasons = JSON.parse(row.searches);
        return {...JSON.parse(row.data), action: row.action, queuedAt:row.created,
          searches: reasons.map(hit => typeof hit === 'string' ? hit : hit.name),
          searchIds: reasons.map(hit => hit.id).filter(Number.isInteger)};
      });
    },
    lastRow: () => db.prepare(`SELECT max(n.rowid) cutoff ${visible}`).get(userId).cutoff,
    countUncertain: () => db.prepare("SELECT count(*) n FROM notices WHERE user_id=? AND state='uncertain'").get(userId).n,
    acquire(token, now, expires) {
      const lease = db.prepare(`INSERT INTO delivery_leases(user_id,token,expires_at) VALUES(?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
        WHERE delivery_leases.expires_at<=?`).run(userId, token, expires, now);
      if (!lease.changes) return false;
      // The previous worker may have submitted these to Telegram before crashing.
      db.prepare("UPDATE notices SET state='uncertain' WHERE user_id=? AND state='sending'").run(userId);
      return true;
    },
    renew(token, now, expires) {
      return db.prepare('UPDATE delivery_leases SET expires_at=? WHERE user_id=? AND token=? AND expires_at>?')
        .run(expires, userId, token, now).changes > 0;
    },
    release(token) {
      db.prepare('DELETE FROM delivery_leases WHERE user_id=? AND token=?').run(userId, token);
    },
    transition(ids, from, to) {
      const change = db.prepare('UPDATE notices SET state=? WHERE user_id=? AND job_id=? AND state=?');
      for (const id of ids) {
        if (!change.run(to, userId, id, from).changes) throw Error('Notice state changed');
      }
    },
    delivered(id) { update.run('sent', userId, id); },
    suppress(id) { update.run('suppressed', userId, id); },
  };
}
