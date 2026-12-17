import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../../storage.js';
import { createSettingsRepository } from './settings.js';
import { createSearchRepository } from './searches.js';
import { createSourceRepository } from './sources.js';
import { createJobRepository } from './jobs.js';
import { createNotificationRepository } from './notifications.js';
import { createSessionRepository } from './sessions.js';
import { createUserRepository } from './users.js';

// All repositories in a transaction share this connection. No I/O awaits
// or network calls belong inside a synchronous SQLite transaction.
function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    if (typeof result?.then === 'function') throw new TypeError('Expected synchronous transaction');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function openSqliteRepositories(path, {owner: userId, timezone, confirmOwner}) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const backupPath = initialize(db, path, {owner: userId, timezone, confirmOwner});
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS delivery_leases(
      user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
      token TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    const sources = createSourceRepository(db, userId);
    const personal = id => ({
      userId: id,
      settings: createSettingsRepository(db, id),
      searches: createSearchRepository(db, id),
      jobs: createJobRepository(db, id),
      notifications: createNotificationRepository(db, id),
      enabledSourceIds: sources.enabledIds,
      sessions: createSessionRepository(db, id),
      transaction: work => transaction(db, work),
    });
    const users = createUserRepository(db, userId, timezone);
    return {
      ...personal(userId),
      backupPath,
      users,
      member: id => users.active(id) ? personal(id) : null,
      sources,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
