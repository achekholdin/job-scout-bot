import {randomUUID} from 'node:crypto';

export function createSessionRepository(db, userId) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS browse_results(
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL, token TEXT NOT NULL, ids TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY(user_id,chat_id,token)
    );
    CREATE INDEX IF NOT EXISTS browse_expiry ON browse_results(expires_at);
    CREATE TABLE IF NOT EXISTS dialog_sessions(
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL,
      data TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY(user_id,chat_id)
    );
    CREATE INDEX IF NOT EXISTS dialog_expiry ON dialog_sessions(expires_at);
  `);
  const expireViews=db.prepare('DELETE FROM browse_results WHERE expires_at<=?');
  const readView=db.prepare('SELECT ids FROM browse_results WHERE user_id=? AND chat_id=? AND token=?');
  const keepView=db.prepare('UPDATE browse_results SET expires_at=? WHERE user_id=? AND chat_id=? AND token=?');
  const insertView=db.prepare('INSERT INTO browse_results VALUES(?,?,?,?,?)');
  const expired = db.prepare('DELETE FROM dialog_sessions WHERE expires_at<=?');
  const find = db.prepare('SELECT data FROM dialog_sessions WHERE user_id=? AND chat_id=?');
  const upsert = db.prepare(`INSERT INTO dialog_sessions(user_id,chat_id,data,expires_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id,chat_id) DO UPDATE SET data=excluded.data,expires_at=excluded.expires_at`);
  const remove = db.prepare('DELETE FROM dialog_sessions WHERE user_id=? AND chat_id=?');

  expired.run(Date.now());
  return {
    // Persist the immutable order once, before serializing the outgoing Telegram plan.
    compact(chatId,view,expiresAt) {
      if(!view||view.snapshot||view.ids.length<=100) return;
      const token=randomUUID();
      insertView.run(userId,chatId,token,JSON.stringify(view.ids),expiresAt);
      view.snapshot=token;
      delete view.ids;
    },
    load(chatId) {
      expireViews.run(Date.now());
      expired.run(Date.now());
      const row = find.get(userId, chatId);
      if(!row) return null;
      const state=JSON.parse(row.data),view=state.browse;
      if(view?.snapshot){
        const result=readView.get(userId,chatId,view.snapshot);
        if(!result) return null;
        // Never duplicate the array in a journal entry or in the next session.
        Object.defineProperty(view,'ids',{value:JSON.parse(result.ids),enumerable:false});
      }
      return state;
    },
    save(chatId, state, expiresAt) {
      if(state.browse?.snapshot) keepView.run(expiresAt,userId,chatId,state.browse.snapshot);
      upsert.run(userId, chatId, JSON.stringify(state), expiresAt);
    },
    clear(chatId) {
      remove.run(userId, chatId);
    },
  };
}
