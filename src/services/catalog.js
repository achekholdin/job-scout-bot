import { evaluate, idFor, matches } from '../core.js';

const detailFields = ['mode','location','description','company','salary','remoteCountries'];
const mergedFields = ['company','location','description','mode','level','salary','publishedAt',
  'applyUrl','employmentType','countries','remoteCountries'];

function savePublications(jobs, items, source, seenAt) {
  const seen = new Set();
  for (const item of items) {
    if (item.email && !source.private) throw Error('Email requires a private source');
    const id = jobs.resolveLinks(item.id, item.applyUrl && idFor(item.applyUrl), source.private);
    if (seen.has(id)) continue;
    const job = {...item, id, sourceId: source.id};
    if (source.type === 'devbg' && !item.detailFetched) {
      const previous = jobs.publication(id, source.id);
      if (previous?.detailFetched > seenAt - 7 * 86400000) {
        for (const field of detailFields) {
          if (!job[field] && previous[field]) job[field] = previous[field];
        }
        job.detailFetched = previous.detailFetched;
      }
    }
    jobs.savePublication(job, seenAt);
    seen.add(id);
  }
  return seen;
}

function hasValue(value) {
  return value && value !== 'unknown' && (!Array.isArray(value) || value.length);
}

export function mergePublications(publications, enabled) {
  const candidates = publications.map(row => row.job);
  candidates.sort((a, b) => Number(enabled.has(b.sourceId)) - Number(enabled.has(a.sourceId))
    || (b.description || '').length - (a.description || '').length);
  // Publications arrive newest first, independently of field preference.
  const job = {...candidates[0], active: true, lastSeenAt: publications[0].lastSeen};
  for (const field of mergedFields) {
    if (hasValue(job[field])) continue;
    const other = candidates.find(candidate => hasValue(candidate[field]));
    if (other) job[field] = other[field];
  }
  return job;
}

function refreshJob(jobs, id, enabled, seenAt) {
  const previous = jobs.get(id);
  const publications = jobs.publications(id);
  if (!publications.length) {
    jobs.retire(id, previous);
    return {};
  }
  const job = mergePublications(publications, enabled);
  jobs.save(job, previous, seenAt);
  return {job, previous};
}

export function removeSource({sources, jobs, transaction}, id) {
  transaction(() => {
    if (!sources.remove(id)) return;
    const enabled = sources.enabledIds();
    const seenAt = Date.now();
    for (const jobId of jobs.activeIds(Number(id))) {
      jobs.deactivate(jobId, Number(id));
      refreshJob(jobs, jobId, enabled, seenAt);
    }
  });
}

function enqueue(queue, job, previous, initialized) {
  const {notifications, searches} = queue;
  if (!searches.length || notifications.has(job.id)) return;
  const hits = searches.filter(search => matches(job, search)
    && (!previous || previous.active === false || !matches(previous, search)));
  if (!hits.length) return;
  const send = initialized || queue.queued < 10;
  if (notifications.add(job.id, hits.map(({id,name}) => ({id,name})), send) && send) queue.queued++;
}

export function seedDelivery({jobs, searches, notifications, enabledSourceIds}) {
  const enabled = enabledSourceIds();
  const queue = {notifications, searches:searches.all().filter(s => s.enabled), queued:0};
  if (!queue.searches.length || !enabled.size) return 0;
  for (const job of jobs.starterJobs()) {
    if (job.active === false || !enabled.has(job.sourceId)) continue;
    enqueue(queue, job, null, false);
    if (queue.queued >= 10) break;
  }
  return queue.queued;
}

export function ingest({sources, jobs, notifications, transaction}, items, source, searches, complete, members = []) {
  return transaction(() => {
    const current = sources.get(source.id);
    if (!current || current.id !== source.id) throw Error('Unknown source subscription');
    const seenAt = Date.now();
    const enabled = sources.enabledIds();
    // An incomplete scan cannot establish that an older publication disappeared.
    const previousIds = complete ? jobs.activeIds(source.id) : [];
    const seen = savePublications(jobs, items, current, seenAt);
    const affected = new Set(seen);
    for (const id of previousIds) {
      if (!seen.has(id)) {
        jobs.deactivate(id, source.id);
        affected.add(id);
      }
    }

    const queues = [{notifications, searches, queued:0}];
    if (!current.private) {
      for (const member of members) queues.push({...member, queued:0});
    }
    let added = 0;
    for (const id of affected) {
      const {job, previous} = refreshJob(jobs, id, enabled, seenAt);
      if (!job) continue;
      if (!previous) added++;
      if (seen.has(id)) {
        for (const queue of queues) enqueue(queue, job, previous, current.initialized);
      }
    }

    const queued = queues.reduce((sum, queue) => sum + queue.queued, 0);
    sources.put(source.id, {...source, initialized: true, lastAdded: added, lastQueued: queued});
    const missing = items.filter(item => !item.mode || item.mode === 'unknown').length;
    sources.recordScan(source.id, items.length, added, queued, missing, '');
    return {added, queued};
  });
}

export function catalog(jobs, search, page = 1, size = 5, query = '', kind = 'match') {
  const results = [];
  const offset = (page - 1) * size;
  const rankBySkills = Boolean(search.skills?.length);
  const filter = {...search, enabled: true};
  let skip = offset;
  for (const job of jobs.visible(query)) {
    if (job.active === false) continue;
    const evaluation = evaluate(job, filter);
    if (evaluation.kind !== kind) continue;
    if (!rankBySkills) {
      if (skip > 0) { skip--; continue; }
      if (results.length === size) return {jobs: results, hasMore: true};
    }
    results.push({...job, evaluation});
  }
  if (!rankBySkills) return {jobs: results, hasMore: false};
  results.sort((a, b) => b.evaluation.skills.length - a.evaluation.skills.length);
  return {jobs: results.slice(offset, offset + size), hasMore: results.length > offset + size};
}
