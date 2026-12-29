export function createSettingsRepository(db, userId) {
  const readBot = db.prepare("SELECT value FROM settings WHERE key='bot'");
  const writeBot = db.prepare("UPDATE settings SET value=? WHERE key='bot'");
  const readUser = db.prepare('SELECT data FROM user_settings WHERE user_id=?');
  const writeUser = db.prepare('INSERT INTO user_settings(data,user_id) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data');

  const botConfig = () => JSON.parse(readBot.get().value);
  const config = () => JSON.parse(readUser.get(userId)?.data||'{}');

  return {
    botConfig,
    config,
    // Some early owner-bound databases have no settings row yet.
    blockedCompanies: () => JSON.parse(readUser.get(userId)?.data||'{}').blockedCompanies||[],
    patchBot(changes) {
      writeBot.run(JSON.stringify({...botConfig(), ...changes}));
    },
    patch(changes) {
      const next = {...config(), ...changes};
      writeUser.run(JSON.stringify(next), userId);
      return next;
    },
  };
}
