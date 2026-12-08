import { createHash } from 'node:crypto';
export const defaults = {
  paused: false, interval: 60, timezone: 'Europe/Sofia', quiet: '22:00-08:00',
  ai: false, profile: '', nextScan: 0, nextDelivery: 0, offset: 0
};
export const defaultSearch = {
  name: 'QA', keywords: ['QA Engineer', 'Manual QA', 'Quality Assurance', 'QA Tester', 'Senior QA'],
  exclude: [], locations: [], levels: [], mode: 'any', scope: 'title',
  salaryMin: 0, salaryCurrency: 'EUR', salaryPeriod: 'month', salaryKind: 'net',
  unknown: 'allow', enabled: true
};
export function canonicalUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('Требуется публичная HTTPS-ссылка');
  u.hash = '';
  if (/(^|\.)linkedin\.com$/.test(u.hostname)) {
    const id = u.pathname.match(/\/jobs\/view\/(?:.*-)?(\d+)\/?$/)?.[1];
    if (id) return `https://www.linkedin.com/jobs/view/${id}`;
  }
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|trk|trackingId|refId|gclid|gbraid|_gl)/i.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  u.pathname = u.pathname.replace(/\/$/, '') || '/';
  return u.href;
}
export const idFor = url => createHash('sha256').update(canonicalUrl(url)).digest('hex').slice(0, 32);
export const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export function phrase(text, term) {
  const t = norm(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t && new RegExp(`(?<![\\p{L}\\p{N}])${t}(?![\\p{L}\\p{N}])`, 'u').test(norm(text));
}
export const any = (text, terms) => terms.some(t => phrase(text, t));
export function matches(job, s) {
  if (!s.enabled) return false;
  const text = s.scope === 'all' ? `${job.title} ${job.description || ''}` : job.title;
  if (!any(text, s.keywords) || any(text, s.exclude)) return false;
  const unknownOk = s.unknown === 'allow';
  if (s.locations.length && !(job.location ? any(job.location, s.locations) : unknownOk)) return false;
  if (s.levels.length && !(job.level ? any(job.level, s.levels) : unknownOk)) return false;
  if (s.mode !== 'any' && !(job.mode ? job.mode === s.mode : unknownOk)) return false;
  if (s.salaryMin) {
    const v = job.salary;
    const comparable = v && v.currency === s.salaryCurrency && v.period === s.salaryPeriod && v.kind === s.salaryKind && Number.isFinite(v.max);
    if (comparable ? v.max < s.salaryMin : !unknownOk) return false;
  }
  return true;
}
export function quietNow(config, now = new Date()) {
  if (config.quiet === 'off') return false;
  const [a,b] = config.quiet.split('-').map(v => { const [h,m]=v.split(':').map(Number); return h*60+m; });
  const p = new Intl.DateTimeFormat('en-GB', {timeZone: config.timezone, hour: '2-digit', minute:'2-digit', hourCycle:'h23'}).formatToParts(now);
  const n = Number(p.find(x=>x.type==='hour').value)*60+Number(p.find(x=>x.type==='minute').value);
  return a < b ? n >= a && n < b : n >= a || n < b;
}
export function normalizeJob(j) {
  const title = String(j.title || '').replace(/\s+/g,' ').trim().slice(0,250);
  if (title.length < 2) throw Error('Пустое название вакансии');
  const url = canonicalUrl(j.url);
  return {...j, url, id:idFor(url), title, company:String(j.company||'').slice(0,150), location:String(j.location||'').slice(0,200), description:String(j.description||'').slice(0,14000), level: j.level || title.match(/\b(senior|junior|middle|mid|lead|principal|intern)\b/i)?.[0]?.toLowerCase() || ''};
}
export const list = s => s.split(',').map(x=>x.trim()).filter(Boolean).slice(0,30);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
