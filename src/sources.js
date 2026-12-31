import {rssJob,himalayas,teamtailor} from './services/europe-feeds.js';
import * as cheerio from 'cheerio';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { getHtml, getText } from './net.js';
import { normalizeJob, idFor, sleep, qaTitles, any } from './core.js';
import { collectCareerPage, collectWorkday } from './career-sites.js';
import { collectQueryPages, queryTerms } from './services/query-pages.js';
import { sharedReader } from './services/request-policy.js';
import { isPrivateSource } from './services/visibility.js';
import { collectPagedCareers } from './paged-careers.js';
import { descriptionText } from './services/description.js';
export const plain = s => descriptionText(s).trim();
const dedupe = jobs => [...new Map(jobs.map(j=>[j.id,j])).values()];
function safeJob(j) { try {return normalizeJob(j);} catch {return null;} }

export function parseAshby(data, source) {
  if (!Array.isArray(data?.jobs)) throw Error('Unexpected format Ashby');
  const jobs = data.jobs.filter(post => post?.isListed !== false).map(post => {
    const countries = [post?.address?.postalAddress?.addressCountry,
      ...(post?.secondaryLocations || []).map(location => location.address?.addressCountry)].filter(Boolean);
    const salaries = (post?.compensation?.summaryComponents || []).filter(component => component.compensationType === 'Salary');
    const [base] = salaries;
    const period = {'1 YEAR':'year','1 MONTH':'month','1 HOUR':'hour'}[base?.interval];
    const salary = salaries.length === 1 && period && base.currencyCode && (Number.isFinite(base.maxValue)||Number.isFinite(base.minValue))
      ? {min:base.minValue,max:base.maxValue,currency:base.currencyCode,period,kind:'unknown'} : null;
    return safeJob({
      title:post?.title,url:post?.jobUrl,applyUrl:post?.applyUrl,company:source.board,
      description:post?.descriptionPlain || plain(post?.descriptionHtml),
      location:[post?.location,...(post?.secondaryLocations || []).map(location => location.location)].filter(Boolean).join('; '),
      countries,mode:({Remote:'remote',Hybrid:'hybrid',OnSite:'onsite'})[post?.workplaceType] || '',
      publishedAt:post?.publishedAt,employmentType:post?.employmentType,salary
    });
  });
  if (jobs.some(job => !job)) throw Error('Unexpected format for job listing on Ashby');
  return jobs;
}
function walkLD(value, out) {
  if(Array.isArray(value)) value.forEach(v=>walkLD(v,out));
  else if(value && typeof value==='object') {
    if([value['@type']].flat().includes('JobPosting')) out.push(value);
    if(value['@graph']) walkLD(value['@graph'],out);
    if(value.itemListElement) walkLD(value.itemListElement,out);
    if(value.item) walkLD(value.item,out);
  }
}
function amount(value){
  if(typeof value!=='number'&&typeof value!=='string') return;
  if(String(value).trim()&&Number.isFinite(+value)&&+value>=0) return +value;
}
export function parseHtml(html, source) {
  const $=cheerio.load(html), ld=[];
  $('script[type="application/ld+json"]').each((_,e)=>{try{walkLD(JSON.parse($(e).text()),ld);}catch{}});
  let jobs=ld.map(j=>{
    const addresses=[j.jobLocation].flat().filter(Boolean).map(l=>l.address||{});
    const loc=addresses.map(address=>Object.values(address).filter(v=>typeof v==='string' && v!=='PostalAddress').join(', ')).join('; ');
    const countries=addresses.map(({addressCountry:country})=>typeof country==='string'?country:country?.name).filter(Boolean);
    const sal=j.baseSalary, value=sal?.value;
    const remoteCountries=[j.applicantLocationRequirements].flat().filter(requirement=>requirement?.['@type']==='Country').map(requirement=>requirement.name).filter(Boolean);
    let url; try {url=new URL(j.url||source.url,source.url).href;} catch {return null;}
    return safeJob({title:j.title,url,company:j.hiringOrganization?.name,description:plain(j.description),location:loc,countries,remoteCountries,publishedAt:j.datePosted,employmentType:j.employmentType,mode:j.jobLocationType==='TELECOMMUTE'?'remote':'',salary:sal&&value?{min:amount(value.minValue??value.value),max:amount(value.maxValue??value.value),currency:sal.currency,period:({MONTH:'month',YEAR:'year',HOUR:'hour'})[value.unitText],kind:'unknown'}:null});
  }).filter(Boolean);
  if(!jobs.length) {
    const selector=source.type==='devbg'?'a[href*="/company/jobads/"]':source.selector;
    $(selector).each((_,e)=>{
      const a=$(e).is('a')?$(e):$(e).find('a[href]').first();
      let title=a.find('h1,h2,h3,h4,.job-title').first().text() || a.text() || a.attr('title');
      // DEV.BG often uses a full-card overlay link. Prefer the card's explicit heading.
      const card=a.closest('.job-list-item,.job-listing,.job-item,article');
      if(source.type==='devbg' && card.length) title=card.find('.job-title,h2,h3,h4').first().text()||title;
      let url; try{url=new URL(a.attr('href'),source.url).href;}catch{return;}
      const meta=source.type==='devbg'?card.find('.badge,.location,.job-location,.tags-wrap,.job-tags').text():'';
      const mode=/\bhybrid\b|хибрид/i.test(meta)?'hybrid':/fully remote|изцяло дистанцион/i.test(meta)?'remote':'';
      const j=safeJob({title,url,description:'',location:'',mode,company:'',countries:source.type==='devbg'?['BG']:[]}); if(j) jobs.push(j);
    });
  }
  return dedupe(jobs).map(j=>({...j,source:source.name,sourceId:source.id}));
}
export function parseEmail(html, text, source) {
  const $=cheerio.load(html||''), jobs=[];
  const take=(raw,title)=>{
    try {
      const u=new URL(raw);
      const host=u.hostname.toLowerCase();
      const accepted=(/(^|\.)linkedin\.com$/.test(host)&&/\/jobs\/view\//.test(u.pathname)) ||
        (/(^|\.)jobs\.bg$/.test(host)&&(/\/job\//.test(u.pathname)||u.pathname==='/job.php'||u.pathname==='/front_job_search.php'&&u.searchParams.has('job_sid'))) ||
        (host==='dev.bg'&&u.pathname.startsWith('/company/jobads/'));
      if(!accepted) return;
      const label=plain(title).trim();
      if(label.length<3||/^(view job|see job|apply|apply now|виж|кандидатствай|https?:)/i.test(label)) return;
      const j=safeJob({title:label,url:u.href,source:source.name,sourceId:source.id,description:'',company:'',location:'',email:true});
      if(j) jobs.push(j);
    }catch{}
  };
  $('a[href]').each((_,a)=>take($(a).attr('href'),$(a).text()));
  // Plain-text messages: job title immediately before its URL.
  const lines=(text||'').split('\n').map(s=>s.trim()).filter(Boolean);
  for(let i=1;i<lines.length;i++){ const url=lines[i].match(/^https:\/\/\S+/)?.[0]; if(url) take(url,lines[i-1]); }
  return dedupe(jobs);
}
async function email(source) {
  for(const key of ['IMAP_HOST','IMAP_USER','IMAP_PASSWORD']) if(!process.env[key]) throw Error(`${key} missing from .env`);
  const c=new ImapFlow({host:process.env.IMAP_HOST,port:Number(process.env.IMAP_PORT||993),secure:true,auth:{user:process.env.IMAP_USER,pass:process.env.IMAP_PASSWORD},logger:false,connectionTimeout:20000,greetingTimeout:20000,socketTimeout:45000});
  await c.connect();
  try {
    const lock=await c.getMailboxLock(process.env.IMAP_FOLDER||'JobAlerts',{readOnly:true});
    try {
      const validity=String(c.mailbox.uidValidity);
      const old=source.cursor?.validity===validity?source.cursor.uid:0;
      const query=old?{uid:`${old+1}:*`}:{since:new Date(Date.now()-7*86400000)};
      const ids=(await c.search(query,{uid:true})).filter(id=>id>old).sort((a,b)=>a-b).slice(0,50);
      let last=old, jobs=[], unparsed=0;
      if(ids.length) for await(const msg of c.fetch(ids,{source:true,size:true},{uid:true})) {
        if(msg.size>3000000) throw Error('Message exceeds 3 MB. Move it out of JobAlerts');
        const p=await simpleParser(msg.source,{skipHtmlToText:true,skipTextToHtml:true});
        const found=parseEmail(typeof p.html==='string'?p.html:'',p.text||'',source);
        if(!found.length) unparsed++;
        jobs.push(...found); last=Math.max(last,msg.uid);
      }
      return {jobs:dedupe(jobs),cursor:{validity,uid:last},warning:unparsed?`${unparsed} messages with no recognized jobs. Check link format/titles.`:''};
    } finally{lock.release();}
  } finally {await c.logout().catch(()=>c.close());}
}
const detailsCache=new Map();
async function enrichDevBg(jobs,loadHtml) {
  let requests=0;
  for(const [url,entry] of detailsCache) if(entry.expires<Date.now()) detailsCache.delete(url);
  for(const [index,job] of jobs.entries()) {
    const url=new URL(job.url);
    if((job.mode&&job.description)||url.origin!=='https://dev.bg'||!url.pathname.startsWith('/company/jobads/')||!any(job.title,[...qaTitles,'Tester','Test Engineer'])) continue;
    if(!detailsCache.has(job.url)&&requests<3) {
      if(requests++) await sleep(500);
      let detail=null, ttl=86400000;
      try {
        const html=await loadHtml(job.url);
        detail=parseHtml(html,{type:'devbg',url:job.url}).find(item=>item.id===job.id);
      } catch {ttl=3600000;}
      detailsCache.set(job.url,{detail,fetched:Date.now(),expires:Date.now()+ttl});
    }
    const entry=detailsCache.get(job.url),detail=entry?.detail;
    if(detail&&(detail.description||detail.mode||detail.company||detail.location)) jobs[index]={...job,detailFetched:entry.fetched,description:detail.description||job.description,mode:detail.mode||job.mode,
      location:detail.location||job.location,company:detail.company||job.company,countries:detail.countries?.length?detail.countries:job.countries,
      remoteCountries:detail.remoteCountries||job.remoteCountries,salary:detail.salary||job.salary,
      publishedAt:detail.publishedAt||job.publishedAt,employmentType:detail.employmentType||job.employmentType};
  }
}

async function postingDetail(source,job,load,loadHtml){
  if(source.type==='smartrecruiters'){
    const company=encodeURIComponent(source.board);
    const id=new URL(job.url).pathname.split('/').at(-1);
    if(!id||!job.url.startsWith('https://jobs.smartrecruiters.com/'+company+'/')) return;
    const url='https://api.smartrecruiters.com/v1/companies/'+company+'/postings/'+id;
    const data=JSON.parse(await load(url,2000000,new Set(['api.smartrecruiters.com'])));
    if(![data.id,data.uuid].some(v=>v!=null&&encodeURIComponent(v)===id)) return;
    const parts=data.jobAd?.sections;
    if(!parts) return;
    const description=['jobDescription','qualifications','additionalInformation','companyDescription']
      .map(key=>parts[key]).filter(part=>part?.text)
      .map(part=>[plain(part.title),plain(part.text)].filter(Boolean).join('\n')).join('\n');
    return normalizeJob({...job,description,employmentType:data.typeOfEmployment?.label||job.employmentType});
  }
  const origin=new URL(source.url);
  if(new URL(job.url).origin!==origin.origin) return;
  const html=await loadHtml(job.url,new Set([origin.hostname]),2000000);
  const details=parseHtml(html,{url:job.url});
  const sameTitle=title=>title.replace(/\s+/g,' ').trim().toLowerCase()===job.title.toLowerCase();
  const structured=details.find(item=>item.id===job.id&&sameTitle(item.title));
  if(structured?.description||details.length>1) return structured;
  const $=cheerio.load(html);
  if(!sameTitle($('h1').first().text())) return structured;
  const body=$('[itemprop="description"],.jobdescription,.job-description').first();
  if(!body.length) return structured;
  return normalizeJob({...job,...structured,description:body.html()});
}

// Keep summary pagination independent of optional detail requests. Only use
// public job identifiers, never the reader's profile, when retrieving a posting.
export async function collectForScan(source,searches,userId,load=getText,loadHtml=getHtml){
  const result=await collect(source,load,loadHtml,searches,userId);
  if(isPrivateSource(source)||!['smartrecruiters','successfactors'].includes(source.type)) return result;
  const terms=queryTerms(searches).filter(Boolean);
  if(!terms.length) return result;
  const now=Date.now();
  for(const [key,entry] of detailsCache) if(entry.expires<=now) detailsCache.delete(key);
  let budget=3;
  for(const job of result.jobs){
    if(job.description||!any(job.title,terms)) continue;
    const key=job.url+'\n'+job.title;
    let entry=detailsCache.get(key);
    if(!entry&&budget>0){
      budget--;
      let detail;
      try {
        detail=await postingDetail(source,job,load,loadHtml);
      } catch(error) {
        if(error.retryAt||error.status===429) budget=0;
      }
      const fetched=Date.now();
      entry={detail,fetched,expires:fetched+(detail?.description?86400000:3600000)};
      detailsCache.set(key,entry);
    }
    if(!entry?.detail?.description) continue;
    const detail=entry.detail;
    job.description=detail.description;
    job.detailFetched=entry.fetched;
    for(const field of ['employmentType','mode','location','publishedAt','salary','remoteCountries']){
      if(!job[field]&&detail[field]) job[field]=detail[field];
    }
  }
  return result;
}

export async function collect(source, load=getText, loadHtml=getHtml, searches=[], userId) {
  if(!isPrivateSource(source)) {
    load=sharedReader(load);
    loadHtml=sharedReader(loadHtml,true);
  }
  if(source.type==='email') {
    if(!source.private || !userId || userId!==process.env.TELEGRAM_OWNER_ID) {
      throw Error('IMAP available only to the owner in single-user mode');
    }
    return email(source);
  }
  let jobs=[], complete=false, cursor;
  let warning='';
  if(source.type==='himalayas'){
    ({jobs,cursor}=await himalayas(source,load,plain));
  } else if(source.type==='rss'&&source.feed==='teamtailor'){
    ({jobs,complete,warning}=await teamtailor(source,loadHtml,plain));
  } else if(source.type==='career') {
    const hosts=new Set([new URL(source.url).hostname]);
    ({jobs,complete,warning,cursor}=await collectCareerPage(source,searches,url=>loadHtml(url,hosts,source.maxBytes),parseHtml));
  } else if(['rss','personio','breezy','bamboohr'].includes(source.type)) {
    const url=new URL(source.url);
    const body=await loadHtml(url.href,new Set([url.hostname]));
    if(source.type==='rss' || source.type==='personio') {
      const $=cheerio.load(body,{xmlMode:true});
      const rss=source.type==='rss';
      if(!$(rss?'rss > channel':'workzag-jobs').length) throw Error('Unexpected format XML jobs');
      jobs=$(rss?'channel > item':'workzag-jobs > position').toArray().map(el=>{
        if(rss) return rssJob($,el,source,plain);
        const field=key=>$(el).children(key).first().text().trim();
        return normalizeJob({title:field('name'),url:new URL('/job/'+field('id'),url).href,
          description:plain($(el).find('jobDescription value').text()),
          company:source.name,location:field('office'),publishedAt:field('pubDate')});
      });
      complete=!rss;
    } else {
      const data=JSON.parse(body);
      if(source.type==='breezy') {
        if(!Array.isArray(data)) throw Error('Unexpected format Breezy');
        jobs=data.map(j=>normalizeJob({title:j.name,url:j.url,company:source.name,description:plain(j.description),
          location:[j.location?.city,j.location?.country?.name].filter(Boolean).join(', '),mode:j.location?.is_remote?'remote':'',publishedAt:j.published_date}));
        complete=true;
      } else {
        if(!Array.isArray(data.result)) throw Error('Unexpected format BambooHR');
        jobs=data.result.map(j=>normalizeJob({title:j.jobOpeningName,url:new URL('/careers/'+encodeURIComponent(j.id),url).href,
          company:source.name,location:[j.atsLocation?.city||j.location?.city,j.atsLocation?.country].filter(Boolean).join(', '),
          mode:j.isRemote===true?'remote':'',employmentType:j.employmentStatusLabel}));
        complete=data.meta?.totalCount===jobs.length;
      }
    }
  } else if(['naver','sea','successfactors'].includes(source.type)) {
    ({jobs,complete,warning,cursor}=await collectPagedCareers(source,searches,load,loadHtml));
  } else if(source.type==='zerodha') {
    const url=new URL('/api/jobs',source.url);
    const data=JSON.parse(await loadHtml(url.href,new Set([url.hostname])));
    if(data.success!==true||!Array.isArray(data.data)) throw Error('Unexpected format Zerodha');
    jobs=data.data.map(j=>{
      if(!j.name) throw Error('Unexpected job format Zerodha');
      const job=normalizeJob({title:j.job_title,url:source.url,company:source.name,location:j.location,
        mode:({Onsite:'onsite',Remote:'remote',Hybrid:'hybrid'})[j.location_type],description:plain(j.description)});
      // The board opens individual jobs in a dialog at a shared URL.
      job.id=idFor(new URL('?job='+encodeURIComponent(j.name),source.url).href);
      return job;
    });
    complete=jobs.length===data.count;
  } else if(source.type==='workday') {
    const hosts=new Set([new URL(source.url).hostname]);
    ({jobs,complete,warning,cursor}=await collectWorkday(source,searches,(url,body)=>load(url,5000000,hosts,body)));
  } else if(source.type==='gem') {
    const url=new URL(`/job_board/v0/${encodeURIComponent(source.board)}/job_posts/`,'https://api.gem.com');
    const data=JSON.parse(await load(url.href,5000000,new Set([url.hostname])));
    if(!Array.isArray(data)) throw Error('Unexpected format Gem');
    jobs=data.map(j=>normalizeJob({title:j.title,url:j.absolute_url,company:source.name,
      location:j.location?.name,description:j.content_plain||plain(j.content),publishedAt:j.first_published_at}));
    complete=true;
  } else if(source.type==='workable') {
    const url=`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(source.board)}?details=true`;
    const data=JSON.parse(await load(url,16000000,new Set(['apply.workable.com'])));
    if(!Array.isArray(data.jobs)) throw Error('Unexpected format Workable');
    jobs=data.jobs.map(j=>normalizeJob({title:j.title,url:j.url,applyUrl:j.application_url,company:source.name,
      location:[j.city,j.state,j.country].filter(Boolean).join(', '),mode:j.telecommuting?'remote':'',
      description:plain(j.description),publishedAt:j.published_on,employmentType:j.employment_type}));
    complete=true;
  } else if(source.type==='recruitee') {
    const url=new URL('/api/offers/',source.url);
    const data=JSON.parse(await load(url.href,10000000,new Set([url.hostname])));
    if(!Array.isArray(data.offers)) throw Error('Unexpected format Recruitee');
    jobs=data.offers.map(j=>normalizeJob({title:j.title,url:j.careers_url,company:source.name,location:j.location,
      description:plain(j.description),mode:j.remote?'remote':'',publishedAt:j.published_at}));
    complete=true;
  } else if(source.type==='ashby') {
    const url=`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(source.board)}?includeCompensation=true`;
    jobs=parseAshby(JSON.parse(await load(url,source.catalog?24000000:5000000)),source);
    complete=true;
  } else if(source.type==='adzuna') {
    const {ADZUNA_APP_ID,ADZUNA_APP_KEY}=process.env;
    if(!ADZUNA_APP_ID||!ADZUNA_APP_KEY) throw Error('ADZUNA_APP_ID and ADZUNA_APP_KEY required in .env');
    const url=new URL(`https://api.adzuna.com/v1/api/jobs/${encodeURIComponent(source.market)}/search/1`);
    url.search=new URLSearchParams({app_id:ADZUNA_APP_ID,app_key:ADZUNA_APP_KEY,what:source.query,results_per_page:'50',sort_by:'date'});
    const pageLimit=Math.max(1,Math.min(5,Number(source.pages)||1));
    const posts=[];
    for(let page=1;page<=pageLimit;page++) {
      url.pathname=`/v1/api/jobs/${encodeURIComponent(source.market)}/search/${page}`;
      const data=JSON.parse(await load(url.href));
      if(!Array.isArray(data?.results)) throw Error('Unexpected format Adzuna');
      posts.push(...data.results);
      if(data.results.length<50) break;
      const lastDate=Date.parse(data.results.at(-1)?.created);
      if(source.cursor?.latestAt&&lastDate<Date.parse(source.cursor.latestAt)&&posts.some(post=>post.id&&String(post.id)===source.cursor.latest)) break;
    }
    if(posts[0]?.id) cursor={latest:String(posts[0].id),latestAt:posts[0].created};
    jobs=posts.map(post=>safeJob({
      title:post.title,url:post.redirect_url?.replace(/^http:/i,'https:'),applyUrl:post.redirect_url?.replace(/^http:/i,'https:'),company:post.company?.display_name,
      location:post.location?.display_name,countries:[source.market.toUpperCase()],
      description:plain(post.description),publishedAt:post.created,employmentType:post.contract_type,
      salary:Number.isFinite(post.salary_max)&&String(post.salary_is_predicted)==='0'
        ? {min:post.salary_min,max:post.salary_max,kind:'unknown'} : null
    })).filter(Boolean);
  } else if(source.type==='smartrecruiters') {
    const company=encodeURIComponent(source.board);
    const terms=source.catalog ? queryTerms(searches) : [''];
    ({jobs,complete,warning,cursor}=await collectQueryPages(source,terms,100,async (term,page,offset)=>{
      const items=[];
      const url=new URL(`https://api.smartrecruiters.com/v1/companies/${company}/postings?limit=100&offset=${offset}`);
      if(term) url.searchParams.set('q',term);
      const data=JSON.parse(await load(url.href));
      if(!Array.isArray(data.content)||!Number.isSafeInteger(data.totalFound)||data.totalFound<0) throw Error('Unexpected format SmartRecruiters');
      for(const post of data.content) {
        if(!post.id||!post.name) throw Error('Unexpected format for job listing on SmartRecruiters');
        const loc=post.location||{};
        items.push(normalizeJob({url:`https://jobs.smartrecruiters.com/${company}/${encodeURIComponent(post.id)}`,
          title:post.name,company:post.company?.name||source.board,location:loc.fullLocation||[loc.city,loc.country].filter(Boolean).join(', '),
          countries:loc.country?[loc.country]:[],mode:loc.remote===true?'remote':'',publishedAt:post.releasedDate}));
      }
      return {jobs:items,total:data.totalFound};
    }));
  } else if(source.type==='greenhouse') {
    const url=`https://boards-api.greenhouse.io/v1/boards/${source.board}/jobs`;
    const data=JSON.parse(await load(source.boardTitles?url:url+'?content=true',source.catalog?24000000:5000000));
    if(!Array.isArray(data.jobs)) throw Error('Unexpected format Greenhouse');
    const posts=source.boardTitles?data.jobs.filter(j=>any(j.title,source.boardTitles)):data.jobs;
    jobs=posts.map(j=>safeJob({title:j.title,url:j.absolute_url,description:j.content,location:j.location?.name,company:source.board})).filter(Boolean);
    complete=jobs.length===posts.length;
  } else if(source.type==='lever') {
    let done=false, received=0;
    for(let skip=0;skip<10000;skip+=100) {
      const host=source.region==='eu'?'api.eu.lever.co':'api.lever.co';
      const data=JSON.parse(await load(`https://${host}/v0/postings/${source.board}?mode=json&skip=${skip}&limit=100`));
      if(!Array.isArray(data)) throw Error('Unexpected format Lever');
      received+=data.length;
      jobs.push(...data.map(j=>safeJob({title:j.text,url:j.hostedUrl,applyUrl:j.applyUrl,
        description:[plain(j.description),...(j.lists||[]).flatMap(l=>[plain(l.text),plain(l.content)]),plain(j.additional)].filter(Boolean).join('\n'),
        location:(j.categories?.allLocations||[]).join('; ')||j.categories?.location,company:source.board,
        employmentType:j.categories?.commitment,
        mode:({remote:'remote',hybrid:'hybrid',onsite:'onsite','on-site':'onsite'})[j.workplaceType]||'',
        salary:j.salaryRange?{min:j.salaryRange.min,max:j.salaryRange.max,currency:j.salaryRange.currency,period:({per_year:'year',per_month:'month',per_hour:'hour',year:'year',month:'month',hour:'hour'})[j.salaryRange.interval],kind:'unknown'}:null})).filter(Boolean));
      if(data.length<100){done=true;break;}
    }
    if(!done) throw Error('Too many jobs Lever: page limit reached');
    complete=jobs.length===received;
  } else if(['devbg','html'].includes(source.type)) {
    const url=source.type==='devbg'?'https://dev.bg/company/jobs/quality-assurance/':source.url;
    jobs=parseHtml(await loadHtml(url),{...source,url});
    if(!jobs.length) throw Error('0 recognized jobs. Check page and CSS-selector');
    if(source.type==='devbg') await enrichDevBg(jobs,loadHtml);
  } else throw Error('Unknown source type');
  return {jobs:dedupe(jobs).map(j=>({...j,...(source.catalog?{company:source.name}:{}),source:source.name,sourceId:source.id})),complete,...(warning?{warning}:{}),...(cursor!==undefined?{cursor}:{})};
}
