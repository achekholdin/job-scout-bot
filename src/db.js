import { openSqliteRepositories } from './repositories/sqlite/index.js';
import { catalog, ingest, removeSource } from './services/catalog.js';
import { createDialogs } from './services/dialogs.js';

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
    if (!this.active) throw Error('Доступ отозван.');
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

  catalog(search, page, size, query, kind) {
    // Both text queries and wizard previews can scan the entire catalog.
    if (this.role === 'member') {
      const now = Date.now();
      this.#catalogReads = this.#catalogReads.filter(time => time > now - 10000);
      if (this.#catalogReads.length >= 12) throw Error('Слишком много запросов к каталогу. Повторите через 10 секунд.');
      this.#catalogReads.push(now);
    }
    return catalog(this.#scope.jobs, search, page, size, query, kind);
  }
  getJob(id) { return this.#scope.jobs.get(id); }
  setJobAction(id, state) { return this.#scope.jobs.setAction(id, state); }
  hideReason(id, reason) { return this.#scope.jobs.hideReason(id, reason); }
  trackedJobs(state, page, size) { return this.#scope.jobs.tracked(state, page, size); }
}

export class Store extends UserStore {
  #repos;
  #members = new Map();

  constructor(path, options = {}) {
    const repos = openSqliteRepositories(path, options);
    super(repos, () => true);
    this.#repos = repos;
  }

  get role() { return 'owner'; }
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
  close() { this.#repos.close(); }

  botConfig() { return this.#repos.settings.botConfig(); }
  patchBot(changes) { this.#repos.settings.patchBot(changes); }
  installCompanySources(companies) {
    this.#repos.transaction(() => this.#repos.sources.installCompanySources(companies));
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

  ingest(items, source, searches, complete = false) {
    return ingest(this.#repos, items, source, searches, complete);
  }
  pending() { return this.#repos.notifications.pending(); }
  delivered(id) { this.#repos.notifications.delivered(id); }
  suppress(id) { this.#repos.notifications.suppress(id); }
  deliveredDigest(ids, day) {
    this.#repos.transaction(() => {
      for (const id of ids) this.delivered(id);
      this.patch({lastDigest: day});
    });
  }
  stats() {
    return {jobs: this.#repos.jobs.count(), pending: this.#repos.notifications.countPending()};
  }
}
