import { openSqliteRepositories } from './repositories/sqlite/index.js';
import { withDeliveryLease } from './services/delivery-lease.js';
import { catalog, ingest, removeSource, seedDelivery } from './services/catalog.js';
import { createDialogs } from './services/dialogs.js';
import { PilotMetrics } from './services/metrics.js';
import {norm} from './core.js';

// Commands only receive the interface for their authenticated role.
class UserStore {
  #repos;
  #active;
  #catalogReads = [];

  constructor(repos, active) {
    this.#repos = repos;
    this.#active = active;
    this.withDialog = createDialogs(repos, active);
  }

  get active() { return this.#active(); }
  get role() { return 'member'; }
  get userId() { return this.#repos.userId; }
  get #scope() {
    if (!this.active) throw Error('Access revoked.');
    return this.#repos;
  }

  config() { return this.#scope.settings.config(); }
  patch(changes) { return this.#scope.settings.patch(changes); }

  #collection(table) {
    if (table === 'sources' && this.#scope.sources) return this.#scope.sources;
    if (table === 'searches') return this.#scope.searches;
    throw Error('Invalid table');
  }

  all(table) { return this.#collection(table).all(); }
  get(table, id) { return this.#collection(table).get(id); }
  add(table, value) {
    const collection = this.#collection(table);
    return this.#scope.transaction(() => collection.add(value));
  }
  put(table, id, value) {
    const collection = this.#collection(table);
    this.#scope.transaction(() => collection.put(id, value));
  }
  remove(table, id) {
    if (table === 'sources' && this.#scope.sources) return removeSource(this.#scope, id);
    this.#collection(table).remove(id);
  }

  catalog(search, page, size, query, kind, period,idsOnly=false,override={}) {
    // Both text queries and wizard previews can scan the entire catalog.
    if (this.role === 'member') {
      const now = Date.now();
      this.#catalogReads = this.#catalogReads.filter(time => time > now - 10000);
      if (this.#catalogReads.length >= 12) throw Error('Too many catalog requests. Try again in 10 seconds.');
      if (!this.#scope.usage.take('catalog')) throw Error('Daily catalog limit reached. Access resumes at 00:00 UTC.');
      this.#catalogReads.push(now);
    }
    const c=this.config();
    return catalog(this.#scope.jobs,search,page,size,query,kind,period,this.blockedCompanies(),{...c,rank:{...c.rank,...override}},idsOnly);
  }
  blockedCompanies() { return new Set(this.#scope.settings.blockedCompanies().map(norm)); }
  application(id) { return this.#scope.activity.application(id); }
  updateApplication(id,changes) {
    const repos=this.#scope;
    return repos.transaction(()=>{
      if(changes.stage&&!Object.hasOwn(changes,'due')&&this.config().autoFollow&&['interview','technical','final'].includes(changes.stage)){
        const old=repos.activity.application(id);
        if(old&&old.stage!==changes.stage&&(!old.due||old.autoDue||old.reminder!=='pending'))
          changes={...changes,due:Date.now()+3*86400000,autoDue:true};
      }
      repos.activity.update(id,changes);
    });
  }
  meeting(id,event){const r=this.#scope;return r.transaction(()=>r.activity.meeting(id,event));}
  meetings(){return this.#scope.activity.meetings();}
  freshApplication(id){const r=this.#scope;return r.transaction(()=>r.activity.fresh(id));}
  savedCount(){return this.#scope.activity.savedCount();}
  applicationCounts() { return this.#scope.activity.counts(); }
  applicationList(stage,page) { return this.#scope.activity.list(stage,page); }
  events(since,until){return this.#scope.activity.events(since,until);}
  weeklyStats() { return this.#scope.activity.week(); }
  schedule(id,kind,due,label){
    if(!this.getJob(id)) throw Error('Job unavailable');
    this.#scope.activity.schedule(id,kind,due,label);
  }
  agenda(){return this.#scope.activity.agenda();}
  dueReminder() { return this.#scope.activity.due()||this.#scope.activity.nextTask(); }
  claimReminder(row) { if(row.kind) return this.#scope.activity.moveTask(row,'pending','unconfirmed'); return this.#scope.activity.claim(row); }
  finishReminder(row,result) { if(row.kind) return this.#scope.activity.moveTask(row,'unconfirmed',result); return this.#scope.activity.finish(row,result); }
  viewJob(id) { return this.#scope.jobs.view(id); }
  marks(id) { return this.#scope.jobs.marks(id); }
  getJob(id) { return this.#scope.jobs.get(id); }
  usage() { return this.#scope.usage.status(this.role==='owner'?'ai':'catalog'); }
  setJobAction(id,state){
    const r=this.#scope;
    if(state!=='applied'||!this.config().autoFollow||this.application(id)) return r.jobs.setAction(id,state);
    return r.transaction(()=>{
      if(!r.jobs.setAction(id,state)) return false;
      if(r.activity.application(id).stage==='sent') r.activity.update(id,{due:Date.now()+7*86400000,autoDue:true});
      return true;
    });
  }
  hideReason(id, reason) { return this.#scope.jobs.hideReason(id, reason); }
  trackedIds(state){return this.#scope.jobs.trackedIds(state);}
  trackedJobs(state, page, size) { return this.#scope.jobs.tracked(state, page, size); }
  configureDelivery(changes) {
    const repos = this.#scope;
    return repos.transaction(() => {
      const first = this.role === 'member' && !this.config().deliveryEnabled;
      this.patch({...changes, deliveryEnabled:true, paused:false, deliveryError:null});
      return first ? seedDelivery(repos) : 0;
    });
  }

  static matchingQueue(user) {
    return {notifications:user.#scope.notifications, searches:user.all('searches').filter(s=>s.enabled),
      blocked:user.blockedCompanies(),preferences:user.config()};
  }
  get deliveryEnabled() { return this.role === 'owner' || this.config().deliveryEnabled === true; }
  withDelivery(work) { return withDeliveryLease(this.#scope, this.#active, work); }
  hasDeliveryWork() { return this.#scope.notifications.hasWork(); }
  lastNotice() { return this.#scope.notifications.lastRow(); }
  uncertainCount() { return this.#scope.notifications.countUncertain(); }
  pending(through) { return this.#scope.notifications.pending(through); }
  pendingJob(id) { return this.#scope.notifications.pendingJob(id); }
  oldestPending() { return this.#scope.notifications.oldestPending(); }
  delivered(id) { this.#scope.notifications.delivered(id); }
  suppress(id) { this.#scope.notifications.suppress(id); }
  deliveredDigest(ids, day) {
    this.#scope.transaction(() => {
      for (const id of ids) this.delivered(id);
      this.patch({lastDigest: day});
    });
  }
  stats() {
    return {jobs: this.#scope.jobs.count(), pending: this.#scope.notifications.countPending()};
  }
}

export class Store extends UserStore {
  metrics;
  #repos;
  #members = new Map();

  constructor(path, options = {}) {
    const metrics = new PilotMetrics();
    const repos = openSqliteRepositories(path, options, metrics);
    super(repos, () => true);
    this.metrics = metrics;
    this.#repos = repos;
  }

  get role() { return 'owner'; }
  reserveAssessment() { return this.#repos.usage.take('ai'); }
  forUser(id) {
    if (id === this.userId) return this;
    const cached = this.#members.get(id);
    if (cached) return cached.active ? cached : null;
    const repos = this.#repos.member(id);
    if (!repos) return null;
    const member = new UserStore(repos, () =>
      this.#members.get(id) === member && this.#repos.users.active(id));
    this.#members.set(id, member);
    return member;
  }
  users() { return this.#repos.users.list(); }
  allow(id) {
    return this.#repos.transaction(() => this.#repos.users.allow(id));
  }
  revoke(id) {
    const changed = this.#repos.transaction(() => this.#repos.users.revoke(id));
    this.#members.delete(id);
    return changed;
  }

  get backupPath() { return this.#repos.backupPath; }
  close() { this.metrics.stop(); this.#repos.close(); }
  queueSnapshot(botId,currentId) {
    const snapshot = this.#repos.monitoring(botId,currentId);
    Object.assign(snapshot.audience,this.metrics.participation([this,...this.#members.values()]));
    return snapshot;
  }

  botConfig() { return this.#repos.settings.botConfig(); }
  get updates() { return this.#repos.updates; }
  patchBot(changes) { this.#repos.settings.patchBot(changes); }
  installCompanySources(companies,catalog) {
    this.#repos.transaction(() => this.#repos.sources.installCompanySources(companies,catalog));
  }
  importBoard(source, result) {
    return this.#repos.transaction(() => {
      const id = this.#repos.sources.add(source);
      const now = Date.now();
      const record = {...this.get('sources',id), lastSuccess:now, lastCount:result.jobs.length,
        refreshAfter:now+this.botConfig().interval*60000, warning:result.warning||'', cursor:result.cursor};
      this.ingest(result.jobs,record,this.config().paused ? [] : this.all('searches'),result.complete);
      return id;
    });
  }
  recordScan(id, received, added, queued, missing, error) {
    this.#repos.transaction(() => {
      if (!this.#repos.sources.get(id)) throw Error('Unknown source subscription');
      this.#repos.sources.recordScan(id, received, added, queued, missing, error);
    });
  }
  recordScanFailure(source) {
    const {sources, transaction} = this.#repos;
    transaction(() => {
      if (!sources.get(source.id)) throw Error('Unknown source subscription');
      sources.put(source.id, source);
      sources.recordScan(source.id, null, null, null, null, source.error);
    });
  }
  week(id) { return this.#repos.sources.week(id); }
  canReadMailbox(id) { return this.#repos.sources.canReadMailbox(id); }

  recipients() {
    const result = [this];
    for (const {user_id, role} of this.users()) {
      if (role !== 'member') continue;
      const member = this.forUser(user_id);
      if (member?.deliveryEnabled) result.push(member);
    }
    return result;
  }

  ingest(items, source, searches, complete = false) {
    const members = [];
    if (!source.private) {
      for (const user of this.recipients()) {
        if (user === this || user.config().paused) continue;
        members.push(UserStore.matchingQueue(user));
      }
    }
    return ingest(this.#repos, items, source, searches, complete, members);
  }
}
