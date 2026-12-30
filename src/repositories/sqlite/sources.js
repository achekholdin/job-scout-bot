import { isPrivateSource } from '../../services/visibility.js';
import { sourceKey } from '../../boards.js';

function sourceFromRow(row) {
  return row && {...JSON.parse(row.data), id: row.id, enabled: Boolean(row.enabled), private: row.owner_id !== null};
}

function configuration(source) {
  return JSON.stringify([sourceKey(source),source.enabled,source.pages,source.boardTitles,
    source.embedded,source.maxBytes,source.titleSelector,source.locationSelector,
    source.descriptionSelector,source.emptySelector,source.catalog]);
}

export function createSourceRepository(db, userId) {
  const from = `FROM sources s
    JOIN source_subscriptions sub ON sub.source_id=s.id WHERE sub.user_id=?
    AND (s.owner_id IS NULL OR s.owner_id=sub.user_id)`;
  const select = 'SELECT s.id,s.data,s.owner_id,sub.enabled ' + from;
  const list = db.prepare(select + ' ORDER BY s.id');
  const find = db.prepare(select + ' AND s.id=?');
  const enabled = db.prepare('SELECT s.id ' + from + ' AND sub.enabled=1');
  const all = () => list.all(userId).map(sourceFromRow);
  const get = id => sourceFromRow(find.get(userId, Number(id)));

  // Deleted source IDs can still appear in publication history.
  const sequence = db.prepare(`SELECT max(
    coalesce((SELECT max(id) FROM sources),0),
    coalesce((SELECT max(source_id) FROM publications),0),
    coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key='source_sequence'),0)
  ) AS id`);
  const saveSequence = db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_sequence',?)");
  const insertSource = db.prepare('INSERT INTO sources(id,data,owner_id) VALUES(?,?,?)');
  const subscribe = db.prepare('INSERT INTO source_subscriptions(user_id,source_id,enabled) VALUES(?,?,?)');
  const updateSource = db.prepare('UPDATE sources SET data=? WHERE id=?');
  const updateSubscription = db.prepare('UPDATE source_subscriptions SET enabled=? WHERE user_id=? AND source_id=?');

  function insert(id, {enabled, ...source}) {
    insertSource.run(id, JSON.stringify(source), isPrivateSource(source) ? userId : null);
    subscribe.run(userId, id, Number(Boolean(enabled)));
  }

  return {
    all,
    get,
    canReadMailbox(id) {
      // The environment provides exactly one mailbox, for the sole owner.
      const source = get(id);
      return source?.type === 'email' && source.private && source.enabled &&
        Boolean(db.prepare(`SELECT 1 FROM users WHERE user_id=? AND role='owner'
          AND NOT EXISTS (SELECT 1 FROM users WHERE user_id<>? AND role<>'blocked')`).get(userId, userId));
    },
    enabledIds: () => new Set(enabled.all(userId).map(row => row.id)),
    add(source) {
      const key = sourceKey(source);
      if (key && all().some(item=>sourceKey(item)===key)) throw Error('Source already added');
      const id = sequence.get().id + 1;
      insert(id, source);
      saveSequence.run(String(id));
      return id;
    },
    put(id, {enabled, ...source}) {
      const current = get(id);
      if (!current) return;
      if (current.type !== source.type || current.private !== isPrivateSource(source)) {
        throw Error('Source type and visibility cannot change');
      }
      const changed = configuration(current)!==configuration({...source,enabled,private:current.private});
      source.revision = (current.revision||0) + Number(changed);
      const result = updateSubscription.run(Number(Boolean(enabled)), userId, Number(id));
      if (result.changes) updateSource.run(JSON.stringify(source), Number(id));
    },
    installCompanySources(companies,catalog='idagent') {
      const key = catalog+'_companies_v1';
      if (db.prepare('SELECT 1 FROM settings WHERE key=?').get(key)) return;
      const existing = new Set(all().map(sourceKey));
      let id = sequence.get().id;
      for (const {name, source, boardScope} of companies) {
        if (!source || existing.has(sourceKey(source))) continue;
        existing.add(sourceKey(source));
        insert(++id, {...source, name, boardScope, catalog, enabled: true});
      }
      saveSequence.run(String(id));
      db.prepare('INSERT INTO settings VALUES (?,?)').run(key, '1');
    },
    // Retire publications only when the last subscription disappears.
    remove(id) {
      if (!get(id)) return false;
      const removed = db.prepare('DELETE FROM source_subscriptions WHERE user_id=? AND source_id=?')
        .run(userId, Number(id));
      if (!removed.changes) return false;
      return db.prepare(`DELETE FROM sources WHERE id=? AND NOT EXISTS
        (SELECT 1 FROM source_subscriptions WHERE source_id=sources.id)`).run(Number(id)).changes > 0;
    },
    recordScan(id, received, added, queued, missing, error) {
      const now = Date.now();
      db.prepare('INSERT INTO scan_history VALUES(?,?,?,?,?,?,?)')
        .run(id, now, received, added, queued, missing, error);
      db.prepare('DELETE FROM scan_history WHERE source_id=? AND checked<?')
        .run(id, now - 30 * 86400000);
    },
    week(id) {
      return db.prepare(`SELECT count(*) scans,count(nullif(error,'')) errors,
        count(CASE WHEN received=0 AND error='' THEN 1 END) empty,
        coalesce(sum(added),0) added,coalesce(sum(queued),0) queued,
        coalesce(sum(missing_mode),0) missing,coalesce(sum(received),0) received
        FROM scan_history h JOIN source_subscriptions s ON s.source_id=h.source_id
        JOIN sources src ON src.id=h.source_id
        WHERE s.user_id=? AND (src.owner_id IS NULL OR src.owner_id=s.user_id)
        AND h.source_id=? AND h.checked>=?`).get(userId, id, Date.now() - 7 * 86400000);
    },
  };
}
