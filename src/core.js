import {expand} from './services/intelligence.js';
import {descriptionText} from './services/description.js';
import {withSalary} from './services/salary.js';
import { createHash } from 'node:crypto';
export const defaults = {
  paused: false, timezone: 'Europe/Sofia', quiet: '22:00-08:00',
  ai: false, profile: '', nextDelivery: 0
};
export const qaTitles=['QA','AQA','Quality Assurance','Software Tester','Manual Tester','Automation Tester','Data Tester',
  'Test Automation Engineer','Software Development Engineer in Test','Software Test Engineer','Software Developer in Test','Software Engineer in Test','SDET','тестировщик'];
export const defaultSearch = {
  name: 'QA', keywords: qaTitles,
  exclude: [], locations: [], levels: [], mode: 'any', scope: 'title',
  salaryMin: 0, salaryCurrency: 'EUR', salaryPeriod: 'month', salaryKind: 'net',
  unknown: 'allow', enabled: true
};
export function canonicalUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('Expected a public HTTPS-link');
  if (!(u.hostname==='telegram.org' && u.pathname==='/jobs' && /^#[a-z0-9-]+$/.test(u.hash))) u.hash = '';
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
// Reuse literal, non-global patterns across vacancies. Keep the cache bounded
// because filters are editable and the process can run for months.
const patterns = new Map();
function contains(normalized, term) {
  let pattern = patterns.get(term);
  if (!pattern) {
    const t = norm(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!t) return false;
    pattern = new RegExp(`(?<![\\p{L}\\p{N}])${t}(?![\\p{L}\\p{N}])`, 'u');
    if (patterns.size >= 512) patterns.delete(patterns.keys().next().value);
    patterns.set(term,pattern);
  }
  return pattern.test(normalized);
}

export const phrase = (text,term) => contains(norm(text),term);
export function any(text,terms) {
  if (!terms.length) return false;
  const normalized = norm(text);
  return terms.some(term=>contains(normalized,term));
}
const europeanCodes='AD AL AT BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM TR UA VA XK'.split(' ');
const eeaCodes='AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE'.split(' ');
const countryNames=['en','bg','ru'].map(language=>new Intl.DisplayNames(language,{type:'region'}));
const names=new Map(europeanCodes.map(code=>[code,countryNames.map(display=>display.of(code))]));
const bulgariaCities=['Sofia','София','Sofiya','Plovdiv','Пловдив','Varna','Варна','Burgas','Бургас','Ruse','Русе','Stara Zagora','Стара Загора','Veliko Tarnovo','Велико Търново','Pleven','Плевен','Blagoevgrad','Благоевград'];
const europeCities=['London','Paris','Berlin','Munich','Madrid','Barcelona','Rome','Milan','Amsterdam','Brussels','Vienna','Athens','Bucharest','Budapest','Warsaw','Krakow','Prague','Lisbon','Porto','Copenhagen','Oslo','Stockholm','Helsinki','Dublin','Zurich','Geneva','Belgrade','Zagreb','Ljubljana','Tallinn','Riga','Vilnius','Bratislava','Luxembourg','Kyiv','Sarajevo','Skopje','Tirana','Podgorica','Reykjavik','Pristina','Moscow'];

const eeaCities=europeCities.filter(city=>!['London','Zurich','Geneva','Belgrade','Kyiv','Sarajevo','Skopje','Tirana','Podgorica','Pristina','Moscow'].includes(city));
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
  if(regions.includes('eea')&&(eeaCodes.some(hasCountry)||(!countries.length&&(inBulgaria||any(location,eeaCities)))||(!countries.length&&any(location,['EU','EEA','ЕС','ЕЭЗ'])))) return true;
  return regions.includes('eu')&&(inBulgaria||europeanCodes.some(hasCountry)||
    (!countries.length&&any(location,['Europe','EU','Европа','UK',...europeCities])));
}

export function remoteEligibility(job, country) {
  if (job.mode && job.mode !== 'unknown' && job.mode !== 'remote') return false;
  if (job.mode !== 'remote'&&!job.remoteCountries?.length) return null;
  const countries=(job.remoteCountries||[]).map(norm).filter(Boolean);
  const eu=eeaCodes.includes(country)&&!['IS','LI','NO'].includes(country);
  if (countries.length) {
    const aliases=[country,...countryNames.map(display=>display.of(country))].map(norm);
    if(countries.some(value=>aliases.includes(value))) return true;
    if(countries.some(v=>['worldwide','global'].includes(v))) return true;
    if((eu&&countries.some(v=>['eu','european union'].includes(v)))||
      (eeaCodes.includes(country)&&countries.includes('eea'))) return true;
    if(countries.some(v=>['emea','europe','european time zones'].includes(v))) return null;
    return false;
  }
  const text=[job.title,job.location,job.description].filter(Boolean).join('\n');
  const decisions=[];
  if(job.worldwide===true) decisions.push(true);
  if (/\bUS[ -]+[Oo][Nn][Ll][Yy]\b/.test(text)||/\b(?:USA|United States)[ -]+only\b/i.test(text)) decisions.push(country==='US');
  if (/\b(?:UK|United Kingdom)[ -]+only\b/i.test(text)) decisions.push(country==='GB');
  if (/\bEEA[ -]+only\b/i.test(text)) decisions.push(eeaCodes.includes(country));
  if (/\bEU[ -]+only\b/i.test(text)) decisions.push(eu);
  if (/\b(?:remote worldwide|work from anywhere in the world|worldwide remote)\b/i.test(text)) decisions.push(true);
  return new Set(decisions).size===1?decisions[0]:null;
}

export function mobilitySupport(description) {
  const text=norm(description);
  const relocation=/\b(?:no relocation (?:support|assistance)|relocation (?:is )?not (?:available|provided|offered))\b/u.test(text) ? false :
    /\b(?:we (?:offer|provide) relocation (?:support|assistance)|relocation (?:support|assistance) (?:is )?(?:available|provided|offered))\b/u.test(text) ? true : null;
  const visa=/\b(?:no visa sponsorship|(?:cannot|do not) sponsor (?:work )?visas|visa sponsorship (?:is )?not (?:available|provided|offered))\b/u.test(text) ? false :
    /\b(?:we (?:offer|provide) visa sponsorship|visa sponsorship (?:is )?(?:available|provided|offered))\b/u.test(text) ? true : null;
  return {relocation,visa};
}



export function evaluate(job, s) {
  const reasons=[], missing=[];
  const rejected={kind:'excluded',reasons:[],skills:[]};
  if (!s.enabled || (s.company&&norm(job.company)!==norm(s.company))) return rejected;
  const title = norm(job.title);
  let body;
  const fullText = () => body ??= norm(`${job.title} ${job.description || ''}`);
  const terms=s.synonyms?s.keywords.flatMap(expand):s.keywords;
  const titleHit = terms.find(term=>contains(title,term));
  const keyword = titleHit || (s.scope==='all' && terms.find(term=>contains(fullText(),term)));
  if (s.keywords.length && !keyword) return rejected;
  if (s.exclude.length && s.exclude.some(term=>contains(s.scope==='all'?fullText():title,term))) return rejected;
  for(const rule of s.rules||[]){
    const hit=rule.words.some(t=>(s.synonyms?expand(t):[t]).some(word=>contains(fullText(),word)));
    if(hit===rule.negative) return rejected;
  }
  if (s.role==='qa'||(s.keywords.length===qaTitles.length&&s.keywords.every((term,i)=>term===qaTitles[i]))) {
    if (any(title,['Audiobook QA','Electrical Engineering QA','Food Safety','Manufacturing QA'])) return rejected;
  }
  if (s.role==='qa') {
    const role = qaTitles.find(term=>contains(title,term));
    if (!role) return rejected;
    reasons.push(`${role} in title`);
  }
  if (keyword) reasons.push(`${keyword} in ${titleHit?'title':'description'}`);
  const unknown = (field,label) => {
    const policy=s.missing?.[field] || (s.unknown==='reject'?'reject':'review');
    if(policy==='reject') return false;
    (policy==='allow'?reasons:missing).push(label);
    return true;
  };
  if (s.remoteFrom) {
    const eligible=remoteEligibility(job,s.remoteFrom);
    if (eligible===false || (eligible===null&&!unknown('remote','eligibility unknown'))) return rejected;
    reasons.push(eligible?`remote from ${s.remoteFrom}`:`eligibility from ${s.remoteFrom} unknown`);
  }
  if (s.mobility && s.mobility !== 'any') {
    const support=mobilitySupport(job.description)[s.mobility];
    if (support===false || (support===null&&!unknown('mobility','mobility unknown'))) return rejected;
  }
  if (s.regions?.length && !s.regions.includes('worldwide') && !matchesRegion(job,s.regions)) {
    const location=norm(job.location);
    if(job.countries?.length||(location&&!['remote','fully remote','worldwide','remote - global','global'].includes(location))) return rejected;
    if(!unknown('region','location missing')) return rejected;
  }
  if (s.locations.length && !(job.location ? any(job.location, s.locations) : unknown('location','location missing'))) return rejected;
  if (s.levels.length && !(job.level ? any(job.level, s.synonyms?s.levels.flatMap(expand):s.levels) : unknown('level','level missing'))) return rejected;
  const modes=s.modes?.length?s.modes:s.mode&&s.mode!=='any'?[s.mode]:[];
  if(modes.length) {
    if(!job.mode||job.mode==='unknown') { if(!unknown('mode','work setup missing')) return rejected; }
    else if(!modes.includes(job.mode)) return rejected;
    else reasons.push(job.mode);
  }
  if(s.requirePay&&!Number.isFinite(job.salary?.min)&&!Number.isFinite(job.salary?.max)) return rejected;
  if (s.salaryMin) {
    const v = job.salary;
    const annual={year:1,month:12};
    const ratio=v?.period===s.salaryPeriod ? 1 :
      s.salaryEquivalent ? annual[v?.period]/annual[s.salaryPeriod] : NaN;
    const comparable = v && v.currency === s.salaryCurrency && v.kind === s.salaryKind && (Number.isFinite(v.max)||Number.isFinite(v.min)&&v.min*ratio>=s.salaryMin) && Number.isFinite(ratio);
    if (comparable ? (v.max??v.min)*ratio < s.salaryMin : !unknown('salary','salary unavailable or incomparable')) return rejected;
  }
  const skills=(s.skills||[]).filter(term=>contains(fullText(),term));
  return {kind:missing.length?'incomplete':'match',reasons:[...new Set([...reasons,...missing,...skills])],skills};
}

export function matches(job,search) {
  return evaluate(job,search).kind==='match';
}
export function quietNow(config, now = new Date()) {
  if (config.quiet === 'off') return false;
  const [a,b] = config.quiet.split('-').map(v => { const [h,m]=v.split(':').map(Number); return h*60+m; });
  const p = new Intl.DateTimeFormat('en-GB', {timeZone: config.timezone, hour: '2-digit', minute:'2-digit', hourCycle:'h23'}).formatToParts(now);
  const n = Number(p.find(x=>x.type==='hour').value)*60+Number(p.find(x=>x.type==='minute').value);
  return a < b ? n >= a && n < b : n >= a || n < b;
}
export function inferMode(title,location='') {
  const text=title+' '+location;
  if(/\b(?:hybrid|on[- ]?site|not remote|non[- ]remote|no remote)\b/i.test(text)) return '';
  return /^remote\b/i.test(String(location).trim())||/(?:\bremote|\(\s*(?:fully |100% )?remote\s*\)|\[remote\])\s*$/i.test(title)?'remote':'';
}
export function normalizeJob(j) {
  const title = String(j.title || '').replace(/\s+/g,' ').trim().slice(0,250);
  if (title.length < 2) throw Error('Missing job title');
  const url = canonicalUrl(j.url);
  let applyUrl;
  if(j.applyUrl) {
    try {canonicalUrl(j.applyUrl);applyUrl=new URL(j.applyUrl).href;} catch {}
  }
  const location=String(j.location||'').slice(0,200);
  const mode=j.mode||inferMode(title,location);
  return withSalary({...j, url, applyUrl, mode, id:idFor(url), title, company:String(j.company||'').slice(0,150), location,
    description:descriptionText(j.description).slice(0,14000).replace(/[\uD800-\uDBFF]$/,''),
    level: j.level || title.match(/\b(senior|junior|middle|mid|lead|principal|intern)\b/i)?.[0]?.toLowerCase() || ''});
}
export const list = s => s.split(',').map(x=>x.trim()).filter(Boolean).slice(0,30);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
