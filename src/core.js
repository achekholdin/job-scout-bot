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
const europeanCodes='AD AL AT BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM TR UA VA XK'.split(' ');
const eeaCodes='AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE'.split(' ');
const countryNames=['en','bg','ru'].map(language=>new Intl.DisplayNames(language,{type:'region'}));
const names=new Map(europeanCodes.map(code=>[code,countryNames.map(display=>display.of(code))]));
const bulgariaCities=['Sofia','София','Sofiya','Plovdiv','Пловдив','Varna','Варна','Burgas','Бургас','Ruse','Русе','Stara Zagora','Стара Загора','Veliko Tarnovo','Велико Търново','Pleven','Плевен','Blagoevgrad','Благоевград'];
const europeCities=['London','Paris','Berlin','Munich','Madrid','Barcelona','Rome','Milan','Amsterdam','Brussels','Vienna','Athens','Bucharest','Budapest','Warsaw','Krakow','Prague','Lisbon','Porto','Copenhagen','Oslo','Stockholm','Helsinki','Dublin','Zurich','Geneva','Belgrade','Zagreb','Ljubljana','Tallinn','Riga','Vilnius','Bratislava','Luxembourg','Kyiv','Sarajevo','Skopje','Tirana','Podgorica','Reykjavik','Pristina','Moscow'];

function matchesRegion(job, regions) {
  const countries=(job.countries||[]).map(norm).filter(Boolean);
  const location=job.location||'';
  const parts=location.split(/[,;|/]/).map(part=>part.trim());
  const hasCountry=code=>{
    const aliases=[code,...names.get(code)];
    if(countries.length) return aliases.some(alias=>countries.includes(norm(alias)));
    return parts.includes(code)||any(location,names.get(code));
  };
  const inBulgaria=hasCountry('BG')||(!countries.length&&any(location,bulgariaCities));
  if(regions.includes('bulgaria')&&inBulgaria) return true;
  if(regions.includes('eea')&&(eeaCodes.some(hasCountry)||(!countries.length&&any(location,['EU','EEA','ЕС','ЕЭЗ'])))) return true;
  return regions.includes('eu')&&(inBulgaria||europeanCodes.some(hasCountry)||
    (!countries.length&&any(location,['Europe','EU','Европа','UK',...europeCities])));
}

export function remoteEligibility(job, country) {
  if (job.mode && job.mode !== 'unknown' && job.mode !== 'remote') return false;
  if (job.mode !== 'remote'&&!job.remoteCountries?.length) return null;
  const countries=(job.remoteCountries||[]).map(norm).filter(Boolean);
  if (countries.length) {
    const aliases=[country,...countryNames.map(display=>display.of(country))].map(norm);
    return countries.some(value=>aliases.includes(value));
  }
  const text=`${job.title} ${job.location} ${job.description || ''}`;
  if (/\b(?:US|USA|United States)\s+only\b/i.test(text)) return country==='US';
  if (/\b(?:UK|United Kingdom)\s+only\b/i.test(text)) return country==='GB';
  if (/\bEEA\s+only\b/i.test(text)) return eeaCodes.includes(country);
  if (/\bEU\s+only\b/i.test(text)) return eeaCodes.includes(country)&&!['IS','LI','NO'].includes(country);
  if (/\b(?:remote worldwide|work from anywhere in the world|worldwide remote)\b/i.test(text)) return true;
  return null;
}

export function mobilitySupport(description) {
  const text=norm(description);
  const relocation=/\b(?:no relocation (?:support|assistance)|relocation (?:is )?not (?:available|provided|offered))\b/u.test(text) ? false :
    /\b(?:we (?:offer|provide) relocation (?:support|assistance)|relocation (?:support|assistance) (?:is )?(?:available|provided|offered))\b/u.test(text) ? true : null;
  const visa=/\b(?:no visa sponsorship|(?:cannot|do not) sponsor (?:work )?visas|visa sponsorship (?:is )?not (?:available|provided|offered))\b/u.test(text) ? false :
    /\b(?:we (?:offer|provide) visa sponsorship|visa sponsorship (?:is )?(?:available|provided|offered))\b/u.test(text) ? true : null;
  return {relocation,visa};
}

export function matches(job, s) {
  if (!s.enabled) return false;
  const text = s.scope === 'all' ? `${job.title} ${job.description || ''}` : job.title;
  if ((s.keywords.length && !any(text, s.keywords)) || any(text, s.exclude)) return false;
  const unknownOk = s.unknown === 'allow';
  if (s.remoteFrom) {
    const eligible=remoteEligibility(job,s.remoteFrom);
    if (eligible===false || (eligible===null&&!unknownOk)) return false;
  }
  if (s.mobility && s.mobility !== 'any') {
    const support=mobilitySupport(job.description)[s.mobility];
    if (support===false || (support===null&&!unknownOk)) return false;
  }
  if (s.regions?.length && !s.regions.includes('worldwide') && !matchesRegion(job,s.regions)) return false;
  if (s.locations.length && !(job.location ? any(job.location, s.locations) : unknownOk)) return false;
  if (s.levels.length && !(job.level ? any(job.level, s.levels) : unknownOk)) return false;
  if (s.modes?.length) {
    if (!s.modes.includes(job.mode)) return false;
  } else if (s.mode !== 'any' && !(job.mode ? job.mode === s.mode : unknownOk)) return false;
  if (s.salaryMin) {
    const v = job.salary;
    const annual={year:1,month:12};
    const ratio=v?.period===s.salaryPeriod ? 1 :
      s.salaryEquivalent ? annual[v?.period]/annual[s.salaryPeriod] : NaN;
    const comparable = v && v.currency === s.salaryCurrency && v.kind === s.salaryKind && Number.isFinite(v.max) && Number.isFinite(ratio);
    if (comparable ? v.max*ratio < s.salaryMin : !unknownOk) return false;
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
  let applyUrl;
  if(j.applyUrl) {
    try {canonicalUrl(j.applyUrl);applyUrl=new URL(j.applyUrl).href;} catch {}
  }
  const location=String(j.location||'').slice(0,200);
  const mode=j.mode||(/^remote\b/i.test(location.trim())||/\bremote\s*$/i.test(title)?'remote':'');
  return {...j, url, applyUrl, mode, id:idFor(url), title, company:String(j.company||'').slice(0,150), location, description:String(j.description||'').slice(0,14000), level: j.level || title.match(/\b(senior|junior|middle|mid|lead|principal|intern)\b/i)?.[0]?.toLowerCase() || ''};
}
export const list = s => s.split(',').map(x=>x.trim()).filter(Boolean).slice(0,30);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
