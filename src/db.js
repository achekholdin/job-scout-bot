import { openSqliteRepositories } from './repositories/sqlite/index.js';
import { catalog, ingest, removeSource } from './services/catalog.js';
import { createDialogs } from './services/dialogs.js';

// Application-facing API. Repository creation is the only SQLite-specific dependency.
export class Store {
  #repos;

  constructor(path, options = {}) {
    this.#repos = openSqliteRepositories(path, options);
    this.withDialog = createDialogs(this.#repos);
  }

  get userId() { return this.#repos.userId; }
  get backupPath() { return this.#repos.backupPath; }
  close() { this.#repos.close(); }

  botConfig() { return this.#repos.settings.botConfig(); }
  patchBot(changes) { this.#repos.settings.patchBot(changes); }
  config() { return this.#repos.settings.config(); }
  patch(changes) { return this.#repos.settings.patch(changes); }

  #collection(table) {
    if (table === 'sources') return this.#repos.sources;
    if (table === 'searches') return this.#repos.searches;
    throw Error('Invalid table');
  }

  all(table) { return this.#collection(table).all(); }
  get(table, id) { return this.#collection(table).get(id); }
  add(table, value) {
    const collection = this.#collection(table);
    return this.#repos.transaction(() => collection.add(value));
  }
  put(table, id, value) {
    const collection = this.#collection(table);
    this.#repos.transaction(() => collection.put(id, value));
  }
  remove(table, id) {
    if (table === 'sources') return removeSource(this.#repos, id);
    this.#collection(table).remove(id);
  }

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
  catalog(search, page, size, query, kind) {
    return catalog(this.#repos.jobs, search, page, size, query, kind);
  }
  getJob(id) { return this.#repos.jobs.get(id); }
  setJobAction(id, state) { return this.#repos.jobs.setAction(id, state); }
  hideReason(id, reason) { return this.#repos.jobs.hideReason(id, reason); }
  trackedJobs(state, page, size) { return this.#repos.jobs.tracked(state, page, size); }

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
