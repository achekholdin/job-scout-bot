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
  const pending = db.prepare(`SELECT j.data,n.searches,
      (SELECT state FROM job_marks WHERE user_id=n.user_id AND job_id=j.id
       AND state IN ('applied','hidden') LIMIT 1) AS action
    ${visible} ORDER BY n.created LIMIT 10`);

  return {
    has: id => Boolean(exists.get(userId, id)),
    countPending: () => count.get(userId).n,
    add(id, searches, send) {
      if (!allowed.get(id, userId)) return false;
      const state = send ? 'pending' : 'suppressed';
      return insert.run(userId, id, state, JSON.stringify(searches), Date.now()).changes > 0;
    },
    pending() {
      return pending.all(userId).map(row => ({
        ...JSON.parse(row.data), searches: JSON.parse(row.searches), action: row.action,
      }));
    },
    delivered(id) { update.run('sent', userId, id); },
    suppress(id) { update.run('suppressed', userId, id); },
  };
}
