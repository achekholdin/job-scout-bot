import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../../storage.js';
import { createSettingsRepository } from './settings.js';
import { createSearchRepository } from './searches.js';
import { createSourceRepository } from './sources.js';
import { createJobRepository } from './jobs.js';
import { createNotificationRepository } from './notifications.js';
import { createSessionRepository } from './sessions.js';
import { createUserRepository } from './users.js';
import { createUpdateRepository } from './updates.js';
import { createUsageRepository } from './usage.js';
import { createMonitoringRepository } from './monitoring.js';
import { createActivity } from './activity.js';

// All repositories in a transaction share this connection. No I/O awaits
// or network calls belong inside a synchronous SQLite transaction.
function transaction(db, work, metrics) {
  // A journal entry can wrap an existing operation such as finishDraft.
  const nested = db.isTransaction;
  let acquired;
  if (nested) db.exec('SAVEPOINT operation');
  else {
    const start = performance.now();
    try {
      db.exec('BEGIN IMMEDIATE');
    } finally {
      acquired = performance.now();
      metrics?.writeWait.record(acquired-start);
      if (metrics && !db.isTransaction) metrics.writeStartErrors++;
    }
  }
  try {
    const result = work();
    if (typeof result?.then === 'function') throw new TypeError('Expected synchronous transaction');
    db.exec(nested ? 'RELEASE operation' : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO operation; RELEASE operation' : 'ROLLBACK');
    throw error;
  } finally {
    if (!nested) metrics?.writeDuration.record(performance.now()-acquired);
  }
}

export function openSqliteRepositories(path, {owner: userId, timezone, confirmOwner, catalogLimit, aiLimit}, metrics) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const backupPath = initialize(db, path, {owner: userId, timezone, confirmOwner});
    db.exec('PRAGMA journal_mode=WAL');
    db.exec('CREATE INDEX IF NOT EXISTS jobs_by_recency ON jobs(first_seen DESC,id)');
    db.exec(`CREATE TABLE IF NOT EXISTS job_views(
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      viewed INTEGER NOT NULL, PRIMARY KEY(user_id,job_id)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS delivery_leases(
      user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
      token TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    const sources = createSourceRepository(db, userId);
    const usage = createUsageRepository(db,{catalogLimit,aiLimit});
    const activity = createActivity(db);
    const personal = id => ({
      userId: id,
      usage: usage(id),
      activity: activity(id),
      settings: createSettingsRepository(db, id),
      searches: createSearchRepository(db, id),
      jobs: createJobRepository(db, id),
      notifications: createNotificationRepository(db, id),
      enabledSourceIds: sources.enabledIds,
      sessions: createSessionRepository(db, id),
      transaction: work => transaction(db, work, metrics),
    });
    const users = createUserRepository(db, userId, timezone);
    const root = personal(userId);
    return {
      ...root,
      updates: createUpdateRepository(db, root),
      monitoring: createMonitoringRepository(db,path),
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
