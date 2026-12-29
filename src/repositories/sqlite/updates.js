// The inbox and its replies share a row. At each transition discard the
// previous payload so the journal is not a permanent archive of private chats.
export function createUpdateRepository(db, {settings,transaction}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_offsets(
      bot_id TEXT PRIMARY KEY, next_id INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_updates(
      bot_id TEXT NOT NULL, update_id INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      state TEXT NOT NULL CHECK(state IN ('queued','reply','sending','done','failed','uncertain','cancelled')),
      payload TEXT, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, PRIMARY KEY(bot_id,update_id)
    );
    CREATE INDEX IF NOT EXISTS telegram_pending ON telegram_updates(bot_id,user_id,update_id)
      WHERE payload IS NOT NULL;
    CREATE INDEX IF NOT EXISTS telegram_finished ON telegram_updates(created) WHERE payload IS NULL;
  `);
  const cursor = db.prepare('SELECT next_id FROM telegram_offsets WHERE bot_id=?');
  const insert = db.prepare(`INSERT INTO telegram_updates(bot_id,update_id,user_id,state,payload,created)
    VALUES(?,?,?,'queued',?,?) ON CONFLICT(bot_id,update_id) DO NOTHING`);
  const ready = db.prepare(`SELECT bot_id,update_id,user_id,state,attempts,payload,created
    FROM telegram_updates t WHERE bot_id=? AND payload IS NOT NULL
    AND state IN ('queued','reply') AND retry_at<=?
    AND NOT EXISTS (SELECT 1 FROM telegram_updates p WHERE p.bot_id=t.bot_id
      AND p.user_id=t.user_id AND p.payload IS NOT NULL AND p.update_id<t.update_id)
    ORDER BY update_id LIMIT 32`);
  const current = db.prepare('SELECT state FROM telegram_updates WHERE bot_id=? AND update_id=?');
  const change = db.prepare(`UPDATE telegram_updates SET state=?,payload=?,attempts=?,retry_at=?
    WHERE bot_id=? AND update_id=? AND state=?`);
  function move(row, state, payload=null, attempts=0, retryAt=0) {
    return change.run(state,payload,attempts,retryAt,row.bot_id,row.update_id,row.state).changes === 1;
  }
  function savePlan(row, plan) {
    return plan?.items.length ? move(row,'reply',JSON.stringify(plan)) : move(row,'done');
  }
  return {
    // Only the process holding bot.lock calls this at startup.
    start(botId) {
      transaction(()=>{
        const first = !db.prepare('SELECT 1 FROM telegram_offsets LIMIT 1').get();
        const initial = first ? settings.botConfig().offset : 0;
        db.prepare('INSERT OR IGNORE INTO telegram_offsets VALUES(?,?)').run(botId,initial);
        db.prepare(`UPDATE telegram_updates SET state='uncertain',payload=NULL
          WHERE bot_id=? AND state='sending'`).run(botId);
      });
    },
    offset: botId=>cursor.get(botId).next_id,
    counts(botId) {
      const rows = db.prepare(`SELECT state,count(*) AS n FROM telegram_updates
        WHERE bot_id=? AND state IN ('failed','uncertain') GROUP BY state`).all(botId);
      return Object.fromEntries(rows.map(row=>[row.state,row.n]));
    },
    accept(botId, batch, now) {
      if (!batch.length) return;
      transaction(()=>{
        const offset = cursor.get(botId).next_id;
        let next = offset;
        for (const {id,userId,update} of batch) {
          if (id < offset) continue;
          if (userId) insert.run(botId,id,userId,JSON.stringify(update),now);
          next = Math.max(next,id+1);
        }
        db.prepare('UPDATE telegram_offsets SET next_id=? WHERE bot_id=?').run(next,botId);
        settings.patchBot({offset:next});
        db.prepare('DELETE FROM telegram_updates WHERE payload IS NULL AND created<?').run(now-7*86400000);
      });
    },
    ready: (botId,now)=>ready.all(botId,now),
    apply(row, work) {
      return transaction(()=>{
        if (row.state!=='queued' || current.get(row.bot_id,row.update_id)?.state!=='queued') return;
        const plan = work();
        if (plan?.board||plan?.defer) return plan; // read-only preflight, still queued
        if (!savePlan(row,plan)) throw Error('Update changed during command');
        return plan;
      });
    },
    begin(row) {
      // Another sender might already have confirmed the first part of a
      // multi-message reply, leaving a different payload in the same state.
      return db.prepare(`UPDATE telegram_updates SET state='sending'
        WHERE bot_id=? AND update_id=? AND state='reply' AND payload=? AND retry_at<=?`)
        .run(row.bot_id,row.update_id,row.payload,Date.now()).changes===1;
    },
    confirm(row, plan, session) {
      return transaction(()=>{
        if (!savePlan(row,plan)) return false;
        if (!plan.items.length && plan.dialog) session.save(plan.dialog);
        return !plan.items.length;
      });
    },
    cancel: row=>move(row,'cancelled'),
    fail: (row,state)=>move(row,state),
    retry(row,when) {
      move(row,row.state==='sending'?'reply':'queued',row.payload,row.attempts+1,when);
    },
  };
}
