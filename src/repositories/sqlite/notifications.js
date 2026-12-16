export function createNotificationRepository(db, userId) {
  const exists = db.prepare('SELECT 1 FROM notices WHERE user_id=? AND job_id=?');
  const insert = db.prepare(`INSERT OR IGNORE INTO notices(user_id,job_id,state,searches,created)
    VALUES(?,?,?,?,?)`);
  const update = db.prepare('UPDATE notices SET state=? WHERE user_id=? AND job_id=?');
  const count = db.prepare("SELECT count(*) n FROM notices WHERE user_id=? AND state='pending'");
  const pending = db.prepare(`SELECT j.data,n.searches,
      (SELECT state FROM job_marks WHERE user_id=n.user_id AND job_id=j.id
       AND state IN ('applied','hidden') LIMIT 1) AS action
    FROM notices n JOIN jobs j ON n.job_id=j.id
    WHERE n.user_id=? AND n.state='pending' ORDER BY n.created LIMIT 10`);

  return {
    has: id => Boolean(exists.get(userId, id)),
    countPending: () => count.get(userId).n,
    add(id, searches, send) {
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
