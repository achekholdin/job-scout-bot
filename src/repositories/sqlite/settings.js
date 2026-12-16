export function createSettingsRepository(db, userId) {
  const readBot = db.prepare("SELECT value FROM settings WHERE key='bot'");
  const writeBot = db.prepare("UPDATE settings SET value=? WHERE key='bot'");
  const readUser = db.prepare('SELECT data FROM user_settings WHERE user_id=?');
  const writeUser = db.prepare('UPDATE user_settings SET data=? WHERE user_id=?');

  const botConfig = () => JSON.parse(readBot.get().value);
  const config = () => JSON.parse(readUser.get(userId).data);

  return {
    botConfig,
    config,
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
