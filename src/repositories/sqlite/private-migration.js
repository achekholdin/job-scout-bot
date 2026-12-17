import { idFor } from '../../core.js';
import { mergePublications } from '../../services/catalog.js';
import { isPrivateSource, scopedId } from '../../services/visibility.js';
import { createJobRepository } from './jobs.js';

// Called inside the startup transaction, after owner verification and backup.
// Old aggregate cards and aliases may contain fields from multiple sources.
export function migratePrivateSources(db, owner) {
  db.exec(`
    ALTER TABLE sources ADD COLUMN owner_id TEXT REFERENCES users(user_id);
    ALTER TABLE jobs ADD COLUMN owner_id TEXT REFERENCES users(user_id);
    CREATE INDEX jobs_owner ON jobs(owner_id);
    CREATE VIRTUAL TABLE private_job_text USING fts5(job_id UNINDEXED,title,company,description);
  `);
  const publicIds = new Set();
  const assign = db.prepare('UPDATE sources SET owner_id=? WHERE id=?');
  for (const row of db.prepare('SELECT id,data FROM sources').all()) {
    if (isPrivateSource(JSON.parse(row.data))) assign.run(owner, row.id);
    else publicIds.add(row.id);
  }
  db.exec(`
    DELETE FROM source_subscriptions WHERE EXISTS (
      SELECT 1 FROM sources s WHERE s.id=source_id AND s.owner_id IS NOT NULL AND s.owner_id<>user_id);
    CREATE TRIGGER protect_private_subscription BEFORE INSERT ON source_subscriptions
      WHEN EXISTS (SELECT 1 FROM sources WHERE id=NEW.source_id AND owner_id IS NOT NULL AND owner_id<>NEW.user_id)
      BEGIN SELECT RAISE(ABORT, 'Private source'); END;
    CREATE TRIGGER protect_private_subscription_update BEFORE UPDATE OF source_id,user_id ON source_subscriptions
      WHEN EXISTS (SELECT 1 FROM sources WHERE id=NEW.source_id AND owner_id IS NOT NULL AND owner_id<>NEW.user_id)
      BEGIN SELECT RAISE(ABORT, 'Private source'); END;
    DELETE FROM job_links;
    DELETE FROM job_text;
  `);

  const enabled = new Set(db.prepare('SELECT source_id FROM source_subscriptions WHERE user_id=? AND enabled=1')
    .all(owner).map(row => row.source_id));
  const jobs = createJobRepository(db, owner);
  const oldCard = db.prepare('SELECT data,first_seen FROM jobs WHERE id=?');
  const publications = db.prepare(`SELECT source_id,data,last_seen,active FROM publications
    WHERE job_id=? ORDER BY last_seen DESC,source_id`);
  const movePublication = db.prepare('UPDATE publications SET job_id=?,data=? WHERE job_id=? AND source_id=?');
  const addLink = db.prepare('INSERT OR IGNORE INTO job_links(link_id,job_id) VALUES(?,?)');
  const moveMarks = db.prepare('UPDATE job_marks SET job_id=? WHERE job_id=? AND user_id=?');
  const moveNotices = db.prepare('UPDATE notices SET job_id=? WHERE job_id=? AND user_id=?');
  const removeCard = db.prepare('DELETE FROM jobs WHERE id=?');

  // Retain only IDs in memory. Individual descriptions can be several KB.
  for (const {id} of db.prepare('SELECT id FROM jobs ORDER BY first_seen,id').all()) {
    const row = oldCard.get(id);
    const old = JSON.parse(row.data);
    const shared = [], personal = [];
    const privateId = scopedId(id, owner);
    for (const publication of publications.all(id)) {
      const sourceId = publication.source_id;
      const data = JSON.parse(publication.data);
      // A deleted source has no verifiable public origin.
      const hidden = !publicIds.has(sourceId) || data.email;
      const target = hidden ? privateId : id;
      const job = {...data, id:target, sourceId};
      const entry = {job, lastSeen:publication.last_seen, active:Boolean(publication.active)};
      (hidden ? personal : shared).push(entry);
      if (hidden) movePublication.run(target, JSON.stringify(job), id, sourceId);
      for (const url of [job.url, job.applyUrl]) {
        if (url) addLink.run(scopedId(idFor(url), hidden ? owner : null), target);
      }
    }

    if (!shared.length) removeCard.run(id);
    // Keep a single copy of each mark and delivery state on the original
    // primary publication. Never duplicate a queued notification on split.
    if (!shared.length || personal.some(entry => entry.job.sourceId === old.sourceId)) {
      moveMarks.run(privateId, id, owner);
      moveNotices.run(privateId, id, owner);
    }
    for (const entries of [shared, personal]) {
      if (!entries.length) continue;
      const active = entries.filter(entry => entry.active);
      const card = mergePublications(active.length ? active : entries, enabled);
      card.active = active.length > 0;
      jobs.save(card, null, row.first_seen);
    }
    if (!personal.length && !shared.length) {
      // Preserve the owner's saved history without publishing unverified fields.
      jobs.save({...old, id:privateId, active:false}, null, row.first_seen);
    }
  }
  db.exec("INSERT INTO settings VALUES ('private_sources_v1','1')");
}
