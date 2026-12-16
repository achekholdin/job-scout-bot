function searchFromRow(row) {
  return row && {...JSON.parse(row.data), id: row.id};
}

export function createSearchRepository(db, userId) {
  const select = 'SELECT id,data FROM searches WHERE user_id=?';
  const list = db.prepare(select + ' ORDER BY id');
  const find = db.prepare(select + ' AND id=?');
  const insert = db.prepare('INSERT INTO searches(user_id,data) VALUES(?,?)');
  const update = db.prepare('UPDATE searches SET data=? WHERE user_id=? AND id=?');
  const remove = db.prepare('DELETE FROM searches WHERE user_id=? AND id=?');

  return {
    all: () => list.all(userId).map(searchFromRow),
    get: id => searchFromRow(find.get(userId, Number(id))),
    add(search) {
      return Number(insert.run(userId, JSON.stringify(search)).lastInsertRowid);
    },
    put(id, search) {
      update.run(JSON.stringify(search), userId, Number(id));
    },
    remove(id) {
      remove.run(userId, Number(id));
    },
  };
}
