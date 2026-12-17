export function createSessionRepository(db, userId) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dialog_sessions(
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL,
      data TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY(user_id,chat_id)
    );
    CREATE INDEX IF NOT EXISTS dialog_expiry ON dialog_sessions(expires_at);
  `);
  const expired = db.prepare('DELETE FROM dialog_sessions WHERE expires_at<=?');
  const find = db.prepare('SELECT data FROM dialog_sessions WHERE user_id=? AND chat_id=?');
  const upsert = db.prepare(`INSERT INTO dialog_sessions(user_id,chat_id,data,expires_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id,chat_id) DO UPDATE SET data=excluded.data,expires_at=excluded.expires_at`);
  const remove = db.prepare('DELETE FROM dialog_sessions WHERE user_id=? AND chat_id=?');

  expired.run(Date.now());
  return {
    load(chatId) {
      expired.run(Date.now());
      const row = find.get(userId, chatId);
      return row ? JSON.parse(row.data) : null;
    },
    save(chatId, state, expiresAt) {
      upsert.run(userId, chatId, JSON.stringify(state), expiresAt);
    },
    clear(chatId) {
      remove.run(userId, chatId);
    },
  };
}
