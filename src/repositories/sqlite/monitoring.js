import { statSync } from 'node:fs';

// The owner receives aggregate queue data, without user IDs or payloads.
// Include work in flight but not cancelled, suppressed or terminal records.
export function createMonitoringRepository(db,path) {
  db.exec(`CREATE INDEX IF NOT EXISTS notices_active ON notices(user_id,state,created,job_id)
    WHERE state IN ('pending','sending')`);
  const commands = db.prepare(`SELECT count(*) n,min(created) oldest
    FROM telegram_updates WHERE bot_id=? AND payload IS NOT NULL AND update_id IS NOT ?
    GROUP BY user_id ORDER BY oldest`);
  const notices = db.prepare(`SELECT count(*) n,min(n.created) oldest,
      json_extract(s.data,'$.paused') paused,json_extract(s.data,'$.deliveryMode') mode
    FROM users u JOIN user_settings s USING(user_id)
    JOIN notices n ON n.user_id=u.user_id AND n.state IN ('pending','sending')
    JOIN jobs j ON j.id=n.job_id AND (j.owner_id IS NULL OR j.owner_id=n.user_id)
    WHERE u.role IN ('owner','member') GROUP BY n.user_id ORDER BY oldest`);
  const bytes = db.prepare('SELECT page_count * page_size AS n FROM pragma_page_count,pragma_page_size');
  const audience = db.prepare(`WITH chats AS (
    SELECT (u.role='owner' OR json_extract(s.data,'$.deliveryEnabled')=1) AS enabled,
      coalesce(json_extract(s.data,'$.paused'),0) AS paused
    FROM users u JOIN user_settings s USING(user_id) WHERE u.role IN ('owner','member')
  ) SELECT count(*) AS registered, count(*) FILTER (WHERE enabled) AS subscribed,
    count(*) FILTER (WHERE enabled AND NOT paused) AS unpaused FROM chats`);
  return (botId,currentId)=>{
    const rows = notices.all();
    let wal = null;
    if (path!==':memory:') {
      try { wal = statSync(path+'-wal',{throwIfNoEntry:false})?.size ?? 0; }
      catch { /* The filesystem may not expose WAL metadata. */ }
    }
    return {
      bytes:bytes.get().n, wal,
      audience:{...audience.get()},
      commands:commands.all(botId??null,currentId??null),
      notices:rows.map(({n,oldest})=>({n,oldest})),
      paused:rows.reduce((sum,row)=>sum+(row.paused ? row.n : 0),0),
      daily:rows.reduce((sum,row)=>sum+(!row.paused && row.mode==='daily' ? row.n : 0),0),
    };
  };
}
