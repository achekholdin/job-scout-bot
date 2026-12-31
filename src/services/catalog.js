import {score,fits,blockedByProfile} from './score.js';
import { evaluate, idFor, matches, norm } from '../core.js';
import { isDeepStrictEqual } from 'node:util';

// These fields determine evaluate()'s match status. An unchanged active job
// cannot be a new match, even if a different publication supplied its fields.
const matchingFields = ['company','title','description','mode','location','level','salary','countries','remoteCountries','worldwide'];
function mayHaveNewMatches(job, previous) {
  return !previous || previous.active === false ||
    matchingFields.some(field=>!isDeepStrictEqual(job[field],previous[field]));
}

const detailFields = ['mode','location','description','company','salary','remoteCountries','publishedAt','employmentType'];
const mergedFields = ['company','location','description','mode','level','salary','publishedAt',
  'applyUrl','employmentType','countries','timezoneRestrictions'];

function savePublications(jobs, items, source, seenAt) {
  const seen = new Set();
  // A shared application form is not an identifier for a position.
  const applications=new Map();
  for (const {id,applyUrl} of items) {
    if (!applyUrl) continue;
    const link=idFor(applyUrl);
    applications.set(link,applications.has(link)&&applications.get(link)!==id?null:id);
  }
  for (const item of items) {
    if (item.email && !source.private) throw Error('Email requires a private source');
    const link=item.applyUrl&&idFor(item.applyUrl);
    const id = jobs.resolveLinks(item.id, link&&applications.get(link)===item.id?link:null, source.private,source.id,item);
    if (seen.has(id)) continue;
    const job = {...item, id, sourceId: source.id};
    if (['devbg','smartrecruiters','successfactors'].includes(source.type) && !item.detailFetched && !item.description) {
      const previous = jobs.publication(id, source.id);
      if (previous?.detailFetched > seenAt - 7 * 86400000 && previous.title===job.title) {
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
  const candidates = publications.map(row => row.job).filter(j=>!j.expiresAt||j.expiresAt>Date.now());
  if(!candidates.length) return {...publications[0].job,active:false};
  candidates.sort((a, b) => Number(enabled.has(b.sourceId)) - Number(enabled.has(a.sourceId))
    || (b.description || '').length - (a.description || '').length);
  // Publications arrive newest first, independently of field preference.
  const job = {...candidates[0], active: true, lastSeenAt: publications[0].lastSeen};
  const credited=candidates.find(j=>j.credit);
  if(credited) Object.assign(job,{credit:credited.credit,applyUrl:credited.applyUrl});
  for (const field of mergedFields) {
    if (hasValue(job[field])) continue;
    const other = candidates.find(candidate => hasValue(candidate[field]));
    if (other) job[field] = other[field];
  }
  // Keep the region and its scope together. A second board cannot widen
  // explicit restrictions on the selected publication.
  if (!job.remoteCountries?.length && job.worldwide == null && (!job.mode || job.mode==='remote')) {
    const region=candidates.find(j=>j.remoteCountries?.length||j.worldwide===true);
    if(region?.remoteCountries?.length) job.remoteCountries=region.remoteCountries;
    else if(region?.worldwide) job.worldwide=true;
  }
  return job;
}

function refreshJob(jobs, id, enabled, seenAt) {
  const previous = jobs.get(id);
  const publications = jobs.publications(id);
  if (!publications.length) {
    jobs.retire(id, previous);
    if(previous?.active) jobs.notifyChange(id,seenAt,'Listing closed');
    return {};
  }
  const job = mergePublications(publications, enabled);
  job.listedBy=[...new Set(publications.map(p=>p.job.source).filter(Boolean))].slice(0,10);
  if(previous){
    const changes=['salary','location','mode','title','description','active'].filter(f=>!isDeepStrictEqual(job[f],previous[f]));
    if(changes.length){
      job.changes=changes.map(field=>['salary','location','mode'].includes(field)?
        {field,before:previous[field],after:job[field]}:{field});
      jobs.notifyChange(id,seenAt,'Listing updated: '+changes.join(', '));
    }else if(previous.changes) job.changes=previous.changes;
  }
  if(previous?.active===false) job.reopenedAt=seenAt;
  else if(previous?.reopenedAt) job.reopenedAt=previous.reopenedAt;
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

// Share only the predicate result within one import. Each recipient keeps
// their own filter IDs, labels, order, notification history and initial cap.
function prepareMatching(queues) {
  const filters = new Map();
  const plans = queues.map(queue=>({
    queue,
    searches:queue.searches.map(({id,name,...criteria})=>{
      const key = JSON.stringify(criteria);
      if (!filters.has(key)) filters.set(key,{criteria});
      return {id,name,filter:filters.get(key)};
    }),
  }));
  return (job,previous,initialized)=>{
    let any = false;
    for (const filter of filters.values()) {
      filter.hit = matches(job,filter.criteria);
      filter.alreadyMatched=filter.hit && previous?.active!==false && previous && matches(previous,filter.criteria);
      if (filter.hit) any = true;
    }
    if (!any) return;
    for (const {queue,searches} of plans) {
      if (queue.blocked?.size && queue.blocked.has(norm(job.company||''))) continue;
      const {career,rank}=queue.preferences||{};
      const filterProfile=career||rank?.alert;
      if(filterProfile&&!fits(score(job,career),rank?.alert)) continue;
      const newlyEligible=filterProfile&&previous&&!fits(score(previous,career),rank?.alert);
      const hits = searches.filter(s=>s.filter.hit&&(!s.filter.alreadyMatched||newlyEligible)).map(({id,name})=>({id,name}));
      if (!hits.length) continue;
      const send = initialized || queue.queued < 10;
      // INSERT OR IGNORE enforces uniqueness without a lookup for every miss.
      if (queue.notifications.add(job.id,hits,send) && send) queue.queued++;
    }
  };
}

export function seedDelivery({jobs, searches, notifications, enabledSourceIds, settings}) {
  const enabled = enabledSourceIds();
  const queue = {notifications, preferences:settings.config(), searches:searches.all().filter(s => s.enabled), queued:0,
    blocked:new Set(settings.blockedCompanies().map(norm))};
  if (!queue.searches.length || !enabled.size) return 0;
  const enqueue = prepareMatching([queue]);
  for (const job of jobs.starterJobs()) {
    if (job.active === false || !enabled.has(job.sourceId)) continue;
    enqueue(job, null, false);
    if (queue.queued >= 10) break;
  }
  return queue.queued;
}

export function ingest({sources, jobs, notifications, transaction, settings}, items, source, searches, complete, members = []) {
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

    const queues = [{notifications, preferences:settings?.config?.(), searches, queued:0,blocked:new Set((settings?.blockedCompanies?.()||[]).map(norm))}];
    if (!current.private) {
      for (const member of members) queues.push({...member, queued:0});
    }
    const enqueue = prepareMatching(queues);
    let added = 0;
    for (const id of affected) {
      const {job, previous} = refreshJob(jobs, id, enabled, seenAt);
      if (!job) continue;
      if (!previous) added++;
      if (seen.has(id) && mayHaveNewMatches(job,previous)) {
        enqueue(job, previous, current.initialized);
      }
    }

    const queued = queues.reduce((sum, queue) => sum + queue.queued, 0);
    sources.put(source.id, {...source, initialized: true, partial:!complete, lastAdded: added, lastQueued: queued});
    const missing = items.filter(item => !item.mode || item.mode === 'unknown').length;
    sources.recordScan(source.id, items.length, added, queued, missing, '');
    return {added, queued};
  });
}

export function catalog(jobs, search, page = 1, size = 5, query = '', kind = 'match', period,blocked,{career,rank={}}={},idsOnly=false) {
  if(period==='diagnose') return diagnose(jobs,search,blocked,career,rank);
  const results = [];
  const offset = (page - 1) * size;
  const sorters={
    published:(a,b)=>(Date.parse(b.publishedAt)||0)-(Date.parse(a.publishedAt)||0),
    salary:(a,b)=>{
      const group=s=>s?[s.currency,s.period,s.kind].join('/'):null;
      const left=group(a.salary),right=group(b.salary);
      if(!left||!right) return Number(!left)-Number(!right);
      return left.localeCompare(right)||(b.salary.max??b.salary.min??0)-(a.salary.max??a.salary.min??0);
    },
    company:(a,b)=>(a.company||'').localeCompare(b.company||'')
  };
  const sort=sorters[rank.sort];
  const byScore=rank.sort==='score';
  const buckets = byScore?Array.from({length:101},()=>[]):rank.sort!=='recent'&&search.skills?.length ? Array.from({length:search.skills.length+1},()=>[]) : null;
  const limit = offset + size + 1;
  const filter = {...search, enabled: true};
  let skip = offset;
  for (const job of jobs.visible(query,period)) {
    if (blocked?.size && blocked.has(norm(job.company||''))) continue;
    if (job.active === false) continue;
    const evaluation = evaluate(job, filter);
    if (evaluation.kind !== kind) continue;
    // The card renderer scores the visible page. Only hard constraints affect
    // inclusion when no rating threshold or score ordering is requested.
    const skipScore=idsOnly&&!byScore&&!rank.min;
    if(skipScore&&blockedByProfile(job,career)) continue;
    const fit=!skipScore&&(career||byScore||rank.min)?score(job,career):null;
    if(fit&&!fits(fit,rank.min)) continue;
    if(fit?.label) evaluation.reasons.unshift(fit.label);
    const item=idsOnly?(sort?{id:job.id,salary:job.salary,publishedAt:job.publishedAt,company:job.company}:{id:job.id}):{...job,evaluation};
    if(sort){results.push(item);continue;}
    if (buckets) {
      // Scores are small integers. Preserve the repository order for ties
      // and only retain enough entries per score to satisfy this page.
      const bucket = buckets[byScore?(fit.value??0):evaluation.skills.length];
      if (bucket.length < limit) bucket.push(item);
      if (buckets.at(-1).length === limit) break;
      continue;
    }
    if (skip > 0) { skip--; continue; }
    if (results.length === size) return {jobs: results, hasMore: true};
    results.push(item);
  }
  if(sort) return {jobs:results.sort(sort).slice(offset,offset+size),hasMore:results.length>offset+size};
  if (!buckets) return {jobs: results, hasMore: false};
  const ranked = buckets.reverse().flat();
  return {jobs: ranked.slice(offset, offset + size), hasMore: ranked.length > offset + size};
}

function diagnose(jobs,search,blocked,career,rank){
  const filter={...search,enabled:true};
  const alternatives={
    'Any format':{modes:[],mode:'any'},'Any level':{levels:[]},
    'Any location':{regions:[],locations:[],remoteFrom:''},'No salary threshold':{salaryMin:0},
    'No extra rules':{rules:[]},'No title restrictions':{keywords:[],role:''}
  };
  const counts=Object.fromEntries(Object.keys(alternatives).map(k=>[k,0]));
  let total=0,confirmed=0,partial=0,profile=0;
  for(const job of jobs.visible('')){
    if(job.active===false||blocked.has(norm(job.company))) continue;
    total++;
    if(!fits(score(job,career),rank.min)){profile++;continue;}
    const kind=evaluate(job,filter).kind;
    if(kind==='match'){confirmed++;continue;}
    if(kind==='incomplete') partial++;
    for(const [name,changes] of Object.entries(alternatives))
      if(matches(job,{...filter,...changes})) counts[name]++;
  }
  return {total,confirmed,partial,profile,counts};
}
