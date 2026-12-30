// The existing applied mark is the source of truth, including legacy jobs.
// Details stay private and are only reachable while that mark exists.
export function createActivity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_tasks(
      user_id TEXT REFERENCES users(user_id) ON DELETE CASCADE,
      job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
      kind TEXT, due INTEGER, state TEXT, label TEXT, PRIMARY KEY(user_id,job_id,kind)
    );
    CREATE TABLE IF NOT EXISTS application_details(
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      stage TEXT NOT NULL, note TEXT NOT NULL, contact TEXT NOT NULL,
      history TEXT NOT NULL, due INTEGER, reminder TEXT,
      PRIMARY KEY(user_id,job_id)
    );
    CREATE INDEX IF NOT EXISTS application_due ON application_details(user_id,due)
      WHERE due IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS cancel_removed_reminder AFTER DELETE ON job_marks
      WHEN OLD.state='applied' BEGIN
        UPDATE application_details SET due=NULL,reminder=NULL
          WHERE user_id=OLD.user_id AND job_id=OLD.job_id;
      END;
  `);
  // Legacy reminders have no provenance. Preserve them like manual selections.
  if(!db.prepare('PRAGMA table_info(application_details)').all().some(c=>c.name==='auto_due'))
    db.exec('ALTER TABLE application_details ADD COLUMN auto_due INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS career_events(
    user_id TEXT REFERENCES users(user_id) ON DELETE CASCADE,
    job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE, action TEXT, at INTEGER);
    CREATE INDEX IF NOT EXISTS career_period ON career_events(user_id,at);
    CREATE TRIGGER IF NOT EXISTS log_mark AFTER INSERT ON job_marks WHEN EXISTS(SELECT 1 FROM jobs WHERE id=NEW.job_id AND (owner_id IS NULL OR owner_id=NEW.user_id)) BEGIN
      INSERT INTO career_events VALUES(NEW.user_id,NEW.job_id,NEW.state,NEW.updated);
    END;
    CREATE TRIGGER IF NOT EXISTS log_undo AFTER DELETE ON job_marks WHEN EXISTS(SELECT 1 FROM jobs WHERE id=OLD.job_id AND (owner_id IS NULL OR owner_id=OLD.user_id)) BEGIN
      INSERT INTO career_events VALUES(OLD.user_id,OLD.job_id,'undo_'||OLD.state,CAST(unixepoch('subsec')*1000 AS INTEGER));
    END;
    CREATE TRIGGER IF NOT EXISTS log_view AFTER INSERT ON job_views BEGIN
      INSERT INTO career_events VALUES(NEW.user_id,NEW.job_id,'view',NEW.viewed);
    END;`);
  const terminal=['archived','rejected','withdrawn','accepted','declined','silent'];
  db.exec(`CREATE TRIGGER IF NOT EXISTS remove_meetings AFTER DELETE ON job_marks WHEN OLD.state='applied' BEGIN
      DELETE FROM job_tasks WHERE user_id=OLD.user_id AND job_id=OLD.job_id AND kind LIKE 'meeting%';
    END;`);
  const marks=`FROM job_marks m JOIN jobs j ON j.id=m.job_id
    LEFT JOIN application_details a ON a.user_id=m.user_id AND a.job_id=m.job_id
    WHERE m.user_id=? AND (j.owner_id IS NULL OR j.owner_id=m.user_id)`;
  const applied=marks+" AND m.state='applied'";
  const stage="coalesce(a.stage,'sent')";
  const one=db.prepare(`SELECT m.updated AS appliedAt,${stage} AS stage,a.note,a.contact,a.history,a.due,a.reminder,a.auto_due AS autoDue
    ${applied} AND m.job_id=?`);
  const save=db.prepare(`INSERT INTO application_details(user_id,job_id,stage,note,contact,history,due,reminder,auto_due)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,job_id) DO UPDATE SET
    stage=excluded.stage,note=excluded.note,contact=excluded.contact,history=excluded.history,
    due=excluded.due,reminder=excluded.reminder,auto_due=excluded.auto_due`);
  const due=db.prepare(`SELECT m.job_id AS id,a.due,json_extract(j.data,'$.title') AS title
    ${applied} AND a.due<=? AND a.reminder='pending' ORDER BY a.due LIMIT 1`);
  const transition=db.prepare(`UPDATE application_details SET reminder=? WHERE user_id=? AND job_id=?
    AND due=? AND reminder=?`);
  return userId=>{
    function application(id) {
      const row=one.get(userId,id);
      if(!row) return null;
      return {...row,history:JSON.parse(row.history||'[]')};
    }
    function update(id,changes) {
      const old=application(id);
      if(!old) throw Error('Mark this job as applied first.');
      const next={...old,...changes};
      if(Object.hasOwn(changes,'due')) next.autoDue=Number(Boolean(changes.autoDue&&changes.due));
      else if(next.stage!==old.stage&&old.autoDue) next.due=null;
      if(changes.due && terminal.includes(next.stage)) throw Error('Reopen the application before scheduling a reminder.');
      if(next.stage!==old.stage) {
        db.prepare('INSERT INTO career_events VALUES(?,?,?,?)').run(userId,id,next.stage,Date.now());
        next.history=[...old.history,{stage:next.stage,at:Date.now()}];
        if(terminal.includes(next.stage)){next.due=null;meeting(id,null);}
      }
      if(next.due!==old.due) next.reminder=next.due?'pending':null;
      save.run(userId,id,next.stage,next.note||'',next.contact||'',JSON.stringify(next.history),next.due,next.reminder,next.due?next.autoDue||0:0);
    }
    function meeting(id,event){
      const app=application(id);
      if(!app||event&&terminal.includes(app.stage)) throw Error('Choose an open application.');
      db.prepare("DELETE FROM job_tasks WHERE user_id=? AND job_id=? AND kind LIKE 'meeting%'").run(userId,id);
      if(!event) return;
      db.prepare("INSERT INTO job_tasks VALUES(?,?,'meeting',?,'event',?)").run(userId,id,event.start,JSON.stringify(event));
      for(const hours of [24,1]){
        const due=event.start-hours*3600000;
        if(due>Date.now()) db.prepare("INSERT INTO job_tasks VALUES(?,?,?,?,'pending',?)")
          .run(userId,id,'meeting'+hours,due,'Interview · '+new Date(event.start).toISOString());
      }
    }
    return {
      application,update,meeting,
      meetings:()=>db.prepare(`SELECT i.job_id id,i.label,json_extract(j.data,'$.title') title
        FROM job_tasks i JOIN jobs j ON i.job_id=j.id WHERE i.user_id=? AND (j.owner_id IS NULL OR j.owner_id=i.user_id)
        AND i.kind='meeting' AND i.due>=? ORDER BY i.due`).all(userId,Date.now()).map(({label,...row})=>({...row,...JSON.parse(label)})),
      events:(since,until)=>db.prepare(`SELECT e.job_id id,e.action,e.at,json_extract(j.data,'$.source') source,
        json_extract(j.data,'$.company') company,json_extract(j.data,'$.title') title
        FROM career_events e JOIN jobs j ON e.job_id=j.id WHERE e.user_id=? AND (j.owner_id IS NULL OR j.owner_id=e.user_id)
        AND e.at>=? AND e.at<? ORDER BY e.at,e.rowid`).all(userId,since,until),
      fresh(id){
        meeting(id,null);
        db.prepare("INSERT INTO career_events VALUES(?,?,'applied',?)").run(userId,id,Date.now());
        db.prepare('DELETE FROM application_details WHERE user_id=? AND job_id=?').run(userId,id);
        db.prepare("UPDATE job_marks SET updated=? WHERE user_id=? AND job_id=? AND state='applied'").run(Date.now(),userId,id);
      },
      schedule(id,kind,due,label){
        if(!due) return db.prepare('DELETE FROM job_tasks WHERE user_id=? AND job_id=? AND kind=?').run(userId,id,kind);
        db.prepare("INSERT OR REPLACE INTO job_tasks VALUES(?,?,?,?,'pending',?)").run(userId,id,kind,due,label);
      },
      agenda:()=>db.prepare(`SELECT m.job_id id,json_extract(j.data,'$.title') title,
        a.due,a.reminder,m.updated AS appliedAt ${applied}
        AND ((a.reminder='pending' AND a.due<=?) OR (${stage}='sent' AND m.updated<=?))
        ORDER BY coalesce(a.due,m.updated),m.job_id`).all(userId,Date.now(),Date.now()-7*86400000),
      nextTask:()=>db.prepare(`SELECT t.job_id id,t.kind,t.due,t.label,json_extract(j.data,'$.title') title
        FROM job_tasks t JOIN jobs j ON j.id=t.job_id WHERE t.user_id=? AND (j.owner_id IS NULL OR j.owner_id=t.user_id)
        AND t.due<=? AND t.state='pending' ORDER BY t.due LIMIT 1`).get(userId,Date.now()),
      moveTask:(row,from,to)=>db.prepare('UPDATE job_tasks SET state=? WHERE user_id=? AND job_id=? AND kind=? AND due=? AND state=?')
        .run(to,userId,row.id,row.kind,row.due,from).changes===1,
      savedCount:()=>db.prepare("SELECT count(*) n "+marks+" AND m.state='saved'").get(userId).n,
      counts:()=>Object.fromEntries(db.prepare(`SELECT ${stage} AS label,count(*) AS n ${applied} GROUP BY label`)
        .all(userId).map(row=>[row.label,row.n])),
      list:(filter,page)=>db.prepare(`SELECT m.job_id AS id,json_extract(j.data,'$.title') AS title,
        json_extract(j.data,'$.company') AS company,${stage} AS stage ${applied}
        AND (?='all' OR ${stage}=?) ORDER BY m.updated DESC,m.job_id LIMIT 6 OFFSET ?`)
        .all(userId,filter,filter,(page-1)*5),
      due:()=>due.get(userId,Date.now()),
      // A crash between the request and its confirmation must not resend.
      claim:row=>transition.run('unconfirmed',userId,row.id,row.due,'pending').changes===1,
      finish:(row,result)=>transition.run(result,userId,row.id,row.due,'unconfirmed'),
      week() {
        const since=Date.now()-7*86400000;
        const counts=db.prepare(`SELECT m.state,count(*) AS n ${marks} AND m.updated>=? GROUP BY m.state`).all(userId,since);
        const viewed=db.prepare(`SELECT count(*) AS n FROM job_views v JOIN jobs j ON j.id=v.job_id
          WHERE v.user_id=? AND v.viewed>=? AND (j.owner_id IS NULL OR j.owner_id=v.user_id)`).get(userId,since).n;
        const delivered=`FROM notices n JOIN jobs j ON j.id=n.job_id
          WHERE n.user_id=? AND n.created>=? AND n.state='sent' AND (j.owner_id IS NULL OR j.owner_id=n.user_id)`;
        const notices=db.prepare('SELECT count(*) AS n '+delivered).get(userId,since).n;
        const top=db.prepare(`WITH matches AS (SELECT n.searches,n.job_id ${delivered})
          SELECT json_extract(s.data,'$.name') AS name,count(DISTINCT m.job_id) AS n
          FROM matches m JOIN json_each(m.searches) x
          JOIN searches s ON s.id=CASE WHEN x.type='object' THEN json_extract(x.value,'$.id') END
          WHERE s.user_id=? GROUP BY s.id ORDER BY n DESC,s.id LIMIT 1`).get(userId,since,userId);
        const interviews=db.prepare(`SELECT count(*) AS n ${applied}
          AND EXISTS (SELECT 1 FROM json_each(a.history) h
          WHERE json_extract(h.value,'$.stage')='interview' AND json_extract(h.value,'$.at')>=?)`).get(userId,since).n;
        const titles=db.prepare(`SELECT json_extract(j.data,'$.title') AS title ${marks}
          AND m.state='hidden' AND m.reason='role' AND m.updated>=? ORDER BY m.updated DESC LIMIT 100`)
          .all(userId,since).map(row=>row.title);
        return {...Object.fromEntries(counts.map(row=>[row.state,row.n])),viewed,notices,titles,top,interviews};
      },
    };
  };
}
