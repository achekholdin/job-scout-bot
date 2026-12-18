import { createHash } from 'node:crypto';
import { qaTitles } from '../core.js';

// An unrestricted search adds a full-board query without replacing narrower
// requests. Do not retain the actual search terms in shared source settings.
export function queryTerms(searches = []) {
  const unique = new Map();
  let unrestricted = false;
  for (const search of searches) {
    if (!search.enabled) continue;
    const words = search.keywords?.length ? search.keywords : search.role==='qa' ? qaTitles : [];
    if (!words.length) unrestricted = true;
    for (const raw of words) {
      const term = raw.trim();
      const key = term.toLowerCase();
      if (term && !unique.has(key)) unique.set(key,term);
    }
  }
  if (!unique.size || unrestricted) unique.set('','');
  return [...unique.values()];
}

const keyFor = term => createHash('sha256').update(term.toLowerCase()).digest('hex').slice(0,32);

// Spend one request per turn. Persist the next turn and unfinished pages so
// that one large result set cannot monopolize every scan of a shared board.
export async function collectQueryPages(source, terms, budget, readPage) {
  const previous = source.cursor || {};
  const queries = {};
  const tasks = terms.map(term=>{
    const key = keyFor(term);
    const saved = previous.queries?.[key];
    const state = queries[key] = {...saved, page:saved?.page||0, offset:saved?.offset||0, finished:false};
    return {term,key,state,seen:new Set(),resumed:state.offset>0};
  });
  const start = tasks.findIndex(task=>task.key===previous.queryTurn);
  if (start>0) tasks.push(...tasks.splice(0,start));
  // Absence only proves retirement in a single unfiltered, contiguous snapshot.
  const complete = tasks.length===1 && !tasks[0].term && !tasks[0].resumed;
  const jobs = new Map();
  let changed = false;
  for (let count=0; tasks.length && count<budget; count++) {
    const task = tasks.shift();
    const {term,state,seen} = task;
    const {jobs:items,total,partial} = await readPage(term,state.page,state.offset,state.total);
    if (!Number.isSafeInteger(total) || total<0) throw Error('Неожиданный формат счётчика вакансий');
    const before = seen.size;
    for (const job of items) {
      seen.add(job.id);
      jobs.set(job.id,job);
    }
    const next = state.offset+items.length;
    const inconsistent = partial || (state.offset>0 && state.total!==total)
      || next>total || seen.size-before!==items.length || (!items.length && next<total);
    // On a resumed query the server's total can legitimately have changed.
    // Save a reset cursor instead of repeatedly requesting an obsolete page.
    if (inconsistent && source.type==='smartrecruiters' && !task.resumed) {
      throw Error('Неожиданный формат пагинации SmartRecruiters');
    }
    state.total = total;
    state.lastSuccess = Date.now();
    if (inconsistent || next===total) {
      state.offset = state.page = 0;
      if (inconsistent) changed = true;
      else {
        state.completedAt = state.lastSuccess;
        state.finished = true;
      }
    } else {
      state.offset = next;
      state.page++;
      tasks.push(task);
    }
  }
  const warning = changed ? 'Получена часть выдачи: список изменился или страница неполная.'
    : tasks.length ? 'Достигнут лимит страниц. Сбор продолжится при следующей проверке.' : '';
  return {jobs:[...jobs.values()],complete:complete && !warning,warning,
    cursor:{queries,queryTurn:tasks[0]?.key}};
}
