export class LimitError extends Error {}

// Keep just the current counter per account and operation. UTC prevents
// changing a chat's timezone from resetting a budget early.
export function createUsageRepository(db, {catalogLimit=200,aiLimit=50}) {
  const limits = {catalog:Number(catalogLimit),ai:Number(aiLimit)};
  if (!Object.values(limits).every(value=>Number.isSafeInteger(value) && value>=0)) {
    throw new LimitError('CATALOG_DAILY_LIMIT и AI_DAILY_LIMIT должны быть целыми числами от нуля.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS daily_usage(
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('catalog','ai')),
    day INTEGER NOT NULL, used INTEGER NOT NULL,
    PRIMARY KEY(user_id,kind)
  )`);
  const take = db.prepare(`INSERT INTO daily_usage(user_id,kind,day,used) VALUES(?,?,?,1)
    ON CONFLICT(user_id,kind) DO UPDATE SET day=excluded.day,
      used=CASE WHEN daily_usage.day<excluded.day THEN 1 ELSE daily_usage.used+1 END
    WHERE daily_usage.day<excluded.day OR (daily_usage.day=excluded.day AND daily_usage.used<?)`);
  const read = db.prepare('SELECT used FROM daily_usage WHERE user_id=? AND kind=? AND day=?');
  const today = ()=>Math.floor(Date.now()/86400000);
  return userId=>({
    take(kind) {
      return limits[kind]>0 && take.run(userId,kind,today(),limits[kind]).changes===1;
    },
    status(kind) {
      return {used:read.get(userId,kind,today())?.used||0,limit:limits[kind]};
    },
  });
}
