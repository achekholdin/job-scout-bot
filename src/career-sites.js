import { load } from 'cheerio';
import { any, idFor, normalizeJob, qaTitles } from './core.js';

// Each search is an alternative. An unrestricted search must see the whole board.
export function searchTerms(searches = []) {
  const terms = new Set();
  for (const search of searches.filter(search => search.enabled)) {
    const words = search.keywords?.length ? search.keywords : search.role === 'qa' ? qaTitles : [];
    if (!words.length) return [];
    for (const word of words) terms.add(word);
  }
  return terms.size <= 12 ? [...terms] : [];
}

const aliases = [
  ['QA', 'quality assurance', 'tester', 'SDET', 'тестировщик'],
  ['Human Resources', 'HR', 'recruiter'],
  ['DevOps', 'SRE', 'site reliability'],
  ['Design', 'designer', 'UX', 'UI'],
  ['.NET', 'C#', 'dotnet']
];

// Use only GET controls published on this employer's listing. Preserve hidden
// scope fields (e.g. employer ID) and submit each alternative independently.
export function nativeFilterUrls($, page, searches) {
  const terms = searchTerms(searches);
  if (!terms.length) return [];
  const current = new URL(page);
  for (const element of $('form').toArray()) {
    const form = $(element);
    if ((form.attr('method') || 'get').toLowerCase() !== 'get') continue;
    const action = new URL(form.attr('action') || page, page);
    if (action.origin !== current.origin || action.pathname.replace(/\/$/, '') !== current.pathname.replace(/\/$/, '')) continue;
    for (const [k,v] of current.searchParams) if (!action.searchParams.has(k)) action.searchParams.append(k,v);
    form.find('input[type=hidden][name]').each((_,e) => {
      const value=$(e).val();
      if (value) action.searchParams.set($(e).attr('name'),value);
    });
    const text = form.find('input[name]').toArray().find(e => /^(search|query|q|keyword[s]?|searchText|searchQuery|searchTerm|position)$/i.test($(e).attr('name')) && /^(text|search)$/i.test($(e).attr('type') || 'text'));
    const options = [];
    for (const e of form.find('input[type=checkbox],input[type=radio],select option').toArray()) {
      const option = $(e);
      const name = option.attr('name') || option.closest('select').attr('name');
      const value = option.attr('value');
      if (!name || !value) continue;
      const label = option.is('option') ? option.text().trim() : form.find('label').filter((_,l) => $(l).attr('for')===option.attr('id')).first().clone().find('.count').remove().end().text().trim();
      options.push({name,value,label});
    }
    const urls = new Set();
    const categories = options.filter(o=>/category|department|team|function|discipline/i.test(o.name));
    if (!text && !categories.length) continue;
    for (const search of searches.filter(s=>s.enabled)) for (const term of searchTerms([search])) {
      const synonyms = aliases.find(group => any(term,group)) || [];
      const matched = categories.filter(o => [o.label,o.value].some(v => v && (any(term,[v]) || synonyms.some(s => s.toLowerCase()===v.toLowerCase()))));
      const fields = text ? [{name:$(text).attr('name'),value:term}] : matched;
      if (!fields.length) continue;
      for (const field of fields) {
        const url = new URL(action);
        url.searchParams.set(field.name,field.value);
        // Only push a single unambiguous choice. Lists of locations or modes
        // can mean OR locally and AND on the employer's website.
        const modes=search.modes?.length?search.modes:[search.mode].filter(m=>m&&m!=='any');
        const dimensions=[
          [/location|country|city/i,search.locations||[]],
          [/workplace|work.?mode|remote|city/i,modes],
          [/level|seniority/i,search.levels||[]]
        ];
        for(const [names,values] of dimensions) {
          if(values.length!==1) continue;
          const option=options.find(o=>names.test(o.name) && [o.value,o.label].some(v=>v.toLowerCase()===values[0].toLowerCase()));
          if(option && !url.searchParams.has(option.name)) url.searchParams.set(option.name,option.value);
        }
        urls.add(url.href);
      }
    }
    if (urls.size) return [...urls];
  }
  return [];
}

function cardJobs($, source, page) {
  const jobs = [];
  if (!source.selector) return jobs;
  for (const el of $(source.selector).toArray()) {
    const card = $(el);
    if (source.embedded==='banuba') {
      const heading=card.find('.faq-item__header').text().trim();
      const [title,location]=heading.split('|').map(value=>value.trim());
      const job=normalizeJob({title,location,company:source.name,url:source.url,
        description:card.find('.faq-item__text').text()});
      // Multiple roles share one accordion page, including titles in different regions.
      job.id=idFor(new URL('?role='+encodeURIComponent(heading),source.url).href);
      jobs.push(job);
      continue;
    }
    const link = card.is('a[href]') ? card : card.find('a[href]').first();
    const href = link.attr('href');
    if (source.url==='https://telegram.org/jobs' && card.is('h3') && href?.startsWith('#')) {
      jobs.push(normalizeJob({url:new URL(href,page).href,title:card.text(),company:source.name,
        description:card.nextUntil('h3').text()}));
      continue;
    }
    if (!href || href.startsWith('#')) continue;
    const url = new URL(href,page);
    if (url.protocol !== 'https:' || url.href === page) continue;
    const title = card.find(source.titleSelector || '.vt,[itemprop=title],.job-title,h2,h3,h4,h5,h6').first().text().trim() || link.attr('aria-label') || link.text().trim();
    if (title.length < 2 || /^(apply( now)?|view job|see details|learn more|read more)$/i.test(title)) continue;
    const location = card.find(source.locationSelector || '.cities,.job-location,[itemprop=jobLocation]').first().text().trim();
    jobs.push(normalizeJob({url:url.href, title, company:source.name, location,
      description:card.find(source.descriptionSelector || '.sh-info,.job-description').first().text(),
      mode:/\bhybrid\b/i.test(location)?'hybrid':/віддалено|удал[её]нно|\bremote\b/i.test(location)?'remote':''}));
  }
  return jobs;
}

const hiringPath = /(?:^|[\/_-])(jobs?|positions?|openings?|careers?|vacanc(?:ies|y)|postings?|stellenangebote)(?:[\/_-]|$)/i;
function detailLink(raw, page) {
  if(typeof raw!=='string' || !raw.trim()) return;
  try {
    const url = new URL(raw,page);
    if (url.origin !== new URL(page).origin || url.hash || url.href === page) return;
    if (hiringPath.test(url.pathname) && !/\.(?:png|svg|jpe?g|pdf|js|css)($|\?)/i.test(url.pathname)) return url.href;
  } catch {}
}

// Some career sites publish JobPosting only on the detail page. Rotate the
// bounded detail requests so numeric URLs and vacancies for other roles get a turn.
async function discoverDetails(source,$,searches,getPage,parseHtml) {
  const url = new URL(source.url);
  const candidates = new Set();
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    let data;
    try { data=JSON.parse($(script).text()); } catch { continue; }
    for (const list of [data].flat()) for (const item of [list?.itemListElement || []].flat()) {
      const link=detailLink(item?.url || item?.item?.url,url.href);
      if(link) candidates.add(link);
    }
  }
  const hasPublishedList=candidates.size>0;
  for (const a of $('main a[href],article a[href],body a[href]').toArray()) {
    const link = detailLink($(a).attr('href'),url.href);
    if (link) candidates.add(link);
  }
  const mapUrl = new URL('/sitemap.xml',url).href;
  let mapsRead = 0;
  const maps = hasPublishedList?[]:[mapUrl];
  for (const map of maps) {
    if (++mapsRead>3) break;
    let xml;
    try { xml=load(await getPage(map),{xmlMode:true}); } catch (error) {
      if (error.message.startsWith('HTTP 404:') || candidates.size) continue;
      throw error;
    }
    for (const element of xml('sitemapindex > sitemap > loc').toArray()) {
      const child = new URL(xml(element).text(),map);
      if (child.origin===url.origin && /job|vacanc|career|position/i.test(child.pathname) && !maps.includes(child.href)) maps.push(child.href);
    }
    for (const element of xml('urlset > url > loc').toArray()) {
      const link = detailLink(xml(element).text(),url.href);
      if (link) candidates.add(link);
    }
  }
  if (!candidates.size) throw Error('0 распознанных вакансий: сайт не опубликовал доступные ссылки на карточки');
  const terms=searchTerms(searches);
  const links=[...candidates].sort((a,b)=>Number(any(b.replace(/[-_/]/g,' '),terms))-Number(any(a.replace(/[-_/]/g,' '),terms))||a.localeCompare(b));
  const start=(source.cursor?.offset||0)%links.length;
  const count=Math.min(8,links.length);
  const jobs=[];
  let firstError;
  for(let i=0;i<count;i++) {
    const page=links[(start+i)%links.length];
    try { jobs.push(...parseHtml(await getPage(page),{...source,url:page,selector:'a:not(*)'})); }
    catch(error) { firstError??=error; }
  }
  if (!jobs.length && firstError) throw firstError;
  return {jobs,complete:false,cursor:{offset:(start+count)%links.length},
    warning:jobs.length?'':'В проверенных карточках нет структурированных вакансий JobPosting'};
}

export async function collectCareerPage(source, searches, getPage, parseHtml) {
  const first = await getPage(source.url);
  const initial = load(first);
  if(source.embedded==='acronis' || source.embedded==='owlcat') {
    if(source.embedded==='acronis') {
      const posts=JSON.parse(initial('#app-state').text()).workday?.items;
      if(!Array.isArray(posts)) throw Error('Неожиданный формат списка Acronis');
      return {jobs:posts.map(j=>normalizeJob({title:j.title,url:j.url,company:source.name,
        location:[j.primaryLocation,...(j.additionalLocations||[])].map(l=>l?.descriptor).filter(Boolean).join('; '),
        publishedAt:j.startDate,description:load(j.jobDescription || '').text()})),complete:false};
    }
    const groups=JSON.parse(initial('#__NEXT_DATA__').text()).props?.pageProps?.initialState?.contentStore?.jobs?.data;
    const posts=groups?.find(g=>g.id===0)?.jobs;
    if(!Array.isArray(posts)) throw Error('Неожиданный формат списка Owlcat');
    return {jobs:posts.map(j=>normalizeJob({title:j.title,url:new URL('/careers/'+encodeURIComponent(j.id),source.url).href,
      company:source.name,publishedAt:j.published,description:j.subtitle})),complete:false};
  }
  const pages = [source.url,...nativeFilterUrls(initial,source.url,searches)];
  const visited = new Set(), jobs = new Map();
  let recognized = false, warning='';
  for (const page of pages) {
    if (visited.has(page)) continue;
    if (visited.size >= 40) return {jobs:[...jobs.values()],complete:false,warning:'Достигнут лимит страниц карьерного сайта'};
    visited.add(page);
    let html=first;
    if (page!==source.url) {
      try { html=await getPage(page); } catch(error) {
        if (!jobs.size || !/^HTTP (400|404|422):/.test(error.message)) throw error;
        warning='Сайт отклонил параметр запроса. Для полученных вакансий использованы локальные фильтры.';
        continue;
      }
    }
    const $ = page===source.url ? initial : load(html);
    const cards = cardJobs($,source,page);
    const structured = parseHtml(html,{...source,url:page,selector:'a:not(*)'});
    for (const job of [...cards,...structured]) jobs.set(job.id,{...job,company:job.company || source.name});
    if ($('body.b-vacancies-page').length && new URL(page).hostname==='jobs.dou.ua' &&
        /немає вакансій|немає відкритих вакансій|нема вакансій|0 вакансій|вакансій немає/i.test($('body').text())) recognized = true;
    if (source.emptySelector && $(source.emptySelector).length) recognized = true;
    const next = $('a[rel~=next],.pagination a.next,.paginator a.next').first().attr('href');
    if (next) {
      const url = new URL(next,page);
      if (url.origin===new URL(page).origin && !visited.has(url.href)) pages.push(url.href);
    }
  }
  if (!jobs.size && !recognized && !source.selector) return discoverDetails(source,initial,searches,getPage,parseHtml);
  if (!jobs.size && !recognized) throw Error('0 распознанных вакансий: проверьте карьерную страницу');
  // HTML can be truncated by a "load more" button or filtered by the site.
  return {jobs:[...jobs.values()],complete:false,warning};
}

export async function collectWorkday(source, searches, post) {
  const root = new URL(source.url);
  const board = root.pathname.split('/').filter(Boolean).at(-1);
  const tenant = root.hostname.split('.')[0];
  const endpoint = new URL(`/wday/cxs/${tenant}/${board}/jobs`,root);
  const terms = searchTerms(searches);
  const jobs = new Map();
  for (const term of terms.length ? terms : ['']) {
    let total;
    for (let offset=0; ; offset+=20) {
      const data = JSON.parse(await post(endpoint.href,{appliedFacets:{},limit:20,offset,searchText:term}));
      if (!Array.isArray(data.jobPostings)) throw Error('Неожиданный формат Workday');
      if (!offset) total = data.total;
      if (!Number.isSafeInteger(total) || total < 0 || (!data.jobPostings.length && offset<total)) throw Error('Неожиданный формат пагинации Workday');
      for (const item of data.jobPostings) {
        if (!item.externalPath?.startsWith('/job/')) throw Error('Неожиданный формат вакансии Workday');
        const url = new URL(root.pathname.replace(/\/$/,'')+item.externalPath,root);
        const job = normalizeJob({title:item.title,url:url.href,company:source.name,location:item.locationsText});
        jobs.set(job.id,job);
      }
      if (offset+data.jobPostings.length>=total) break;
      if (offset>=980 || data.jobPostings.length!==20) return {jobs:[...jobs.values()],complete:false,warning:'Достигнут предел выдачи Workday'};
    }
  }
  return {jobs:[...jobs.values()],complete:!terms.length};
}
