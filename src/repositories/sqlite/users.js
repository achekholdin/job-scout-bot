import { defaults, defaultSearch } from '../../core.js';

// Only the verified owner store receives this repository. Granting access
// never copies the owner's profile, filters, subscriptions or delivery state.
export function createUserRepository(db, owner, timezone) {
  const role = db.prepare('SELECT role FROM users WHERE user_id=?');
  const enabled = db.prepare(`SELECT 1 FROM users u JOIN user_settings s USING(user_id)
    WHERE u.user_id=? AND u.role='member'`);

  function validate(id) {
    if (typeof id !== 'string' || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
      throw Error('Enter a numeric Telegram user ID.');
    }
    const current = role.get(id)?.role;
    if (id === owner || current === 'owner') throw Error('Owner access cannot be changed.');
    if (current && !['member','blocked'].includes(current)) throw Error('Unknown user role.');
    return current;
  }

  return {
    active: id => Boolean(enabled.get(id)),
    list: () => db.prepare("SELECT user_id,role FROM users WHERE role IN ('member','blocked') ORDER BY user_id").all(),
    allow(id) {
      const current = validate(id);
      if (current === 'member') return false;
      if (current === 'blocked') {
        db.prepare("UPDATE users SET role='member' WHERE user_id=?").run(id);
      } else {
        db.prepare("INSERT INTO users(user_id,role) VALUES(?,'member')").run(id);
        const config = {...defaults, timezone:timezone || defaults.timezone};
        db.prepare('INSERT INTO user_settings(user_id,data) VALUES(?,?)').run(id, JSON.stringify(config));
        db.prepare('INSERT INTO searches(user_id,data) VALUES(?,?)').run(id, JSON.stringify(defaultSearch));
      }
      return true;
    },
    revoke(id) {
      if (validate(id) !== 'member') return false;
      db.prepare("UPDATE users SET role='blocked' WHERE user_id=?").run(id);
      db.prepare('DELETE FROM browse_results WHERE user_id=?').run(id);
      db.prepare('DELETE FROM dialog_sessions WHERE user_id=?').run(id);
      db.prepare(`UPDATE telegram_updates SET state='cancelled', payload=NULL
        WHERE user_id=? AND payload IS NOT NULL`).run(id);
      db.prepare('DELETE FROM delivery_leases WHERE user_id=?').run(id);
      db.prepare(`UPDATE notices SET state=CASE state WHEN 'sending' THEN 'uncertain' ELSE 'suppressed' END
        WHERE user_id=? AND state IN ('pending','sending')`).run(id);
      db.prepare(`UPDATE user_settings SET data=json_remove(data,'$.deliveryEnabled','$.nextDelivery',
        '$.digestBatch','$.deliveryError') WHERE user_id=?`).run(id);
      return true;
    },
  };
}
