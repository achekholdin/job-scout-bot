import { descriptionText } from '../../services/description.js';

// Run once inside the startup transaction. Keep the original timestamps, marks
// and delivery state. Updating publications too prevents a merge restoring HTML.
export function migrateDescriptions(db) {
  for (const table of ['jobs', 'publications']) {
    const batch = db.prepare(`SELECT rowid, json_extract(data,'$.description') AS description
      FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 200`);
    const update = db.prepare(`UPDATE ${table} SET data=json_set(data,'$.description',?) WHERE rowid=?`);
    let cursor = 0;
    for (;;) {
      const rows = batch.all(cursor);
      if (!rows.length) break;
      for (const {rowid, description} of rows) {
        cursor = rowid;
        if (!description) continue;
        const clean = descriptionText(description);
        if (clean !== description) update.run(clean, rowid);
      }
    }
  }
  for (const table of ['job_text', 'private_job_text']) {
    db.exec(`UPDATE ${table} SET description=json_extract(j.data,'$.description')
      FROM jobs AS j WHERE j.id=${table}.job_id
      AND ${table}.description IS NOT json_extract(j.data,'$.description')`);
  }
  db.exec("INSERT INTO settings VALUES ('plain_descriptions_v1','1')");
}
