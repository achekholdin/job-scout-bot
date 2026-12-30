import {load as xml} from 'cheerio';
import {normalizeJob} from '../core.js';

export function europeSource(type,args){
  if(type==='dou'){
    if(args.length) throw Error('Use /source dou');
    return {type:'rss',feed:'dou',name:'DOU QA Abroad',url:'https://jobs.dou.ua/vacancies/feeds/?category=QA&city=abroad'};
  }
  if(type==='teamtailor'){
    const slug=args[0]?.toLowerCase();
    if(args.length!==1||!/^[a-z0-9][a-z0-9-]{0,61}$/.test(slug)) throw Error('Use /source teamtailor company');
    return {type:'rss',feed:'teamtailor',name:slug,url:'https://'+slug+'.teamtailor.com/jobs.rss'};
  }
  const [code,...words]=args,query=words.join(' '),market=code?.toUpperCase();
  if(!/^[A-Z]{2}$/.test(market)||market==='ZZ'||!new Intl.DisplayNames('en',{type:'region',fallback:'none'}).of(market)||!query||query.length>100)
    throw Error('Use /source himalayas BG QA');
  return {type:'himalayas',query,market,name:'Himalayas '+market+' · '+query};
}

export function rssJob($,el,source,plain){
  const field=key=>$(el).children(key).first().text().trim();
  const job={url:field('link'),title:field('title'),description:plain(field('description')),
    company:source.name,publishedAt:field('pubDate'),location:field('tt\\:location')};
  if(source.feed==='dou'){
    const parts=plain(job.title).match(/^(.+)\s+[ву]\s+([^,]+)(?:,\s*(.*))?$/u);
    if(parts) [,job.title,job.company,job.location]=parts;
    else job.company='';
    if(/віддалено|remote/i.test(job.location)) job.mode='remote';
  }else if(source.feed==='teamtailor'){
    const places=$(el).find('tt\\:locations > tt\\:location').toArray();
    const values=key=>[...new Set(places.map(p=>$(p).children('tt\\:'+key).text().trim()).filter(Boolean))];
    job.location=values('name').join('; ')||job.location;
    job.countries=values('country');
    job.mode=({fully:'remote',hybrid:'hybrid',none:'onsite'})[field('remoteStatus')];
  }
  return normalizeJob(job);
}

export async function himalayas(source,read,plain){
  const jobs=[];
  // Always refresh the first page, then rotate one historical page per scan.
  let page=Math.max(2,Number(source.cursor?.page)||2),nextPage=2;
  for(const n of [1,page]){
    const url=new URL('https://himalayas.app/jobs/api/search');
    url.search=new URLSearchParams({country:source.market,q:source.query,sort:'recent',page:n});
    const data=JSON.parse(await read(url.href,5000000,new Set([url.hostname])));
    if(!Array.isArray(data.jobs)||!Number.isInteger(data.totalCount)||!(data.limit>0)) throw Error('Unexpected Himalayas response');
    for(const j of data.jobs){
      const expiresAt=Number(j.expiryDate)*1000;
      if(!Number.isFinite(expiresAt)||expiresAt<=Date.now()) continue;
      const restrictions=Array.isArray(j.locationRestrictions)?j.locationRestrictions.filter(v=>typeof v==='string'&&v):[];
      const timezones=Array.isArray(j.timezoneRestrictions)?j.timezoneRestrictions:[];
      const job=normalizeJob({title:j.title,url:j.guid,applyUrl:j.applicationLink,company:j.companyName,
        mode:'remote',remoteCountries:restrictions,worldwide:Array.isArray(j.locationRestrictions)&&!j.locationRestrictions.length,
        location:restrictions.join('; ')||(Array.isArray(j.locationRestrictions)?'Worldwide':''),
        description:plain(j.description||j.excerpt),publishedAt:new Date(j.pubDate*1000).toISOString(),
        employmentType:j.employmentType,expiresAt,credit:'https://himalayas.app',
        timezoneRestrictions:timezones.length<25?timezones:[],
        salary:j.currency&&(Number.isFinite(j.minSalary)||Number.isFinite(j.maxSalary))?
          {min:j.minSalary,max:j.maxSalary,currency:j.currency,kind:'unknown',
            period:({annual:'year',monthly:'month',hourly:'hour'})[j.salaryPeriod]}:null});
      if(!job.applyUrl||new URL(job.url).hostname!=='himalayas.app') throw Error('Invalid Himalayas link');
      jobs.push(job);
    }
    const pages=Math.ceil(data.totalCount/data.limit);
    if(pages<=1||page>pages) break;
    if(n===page&&page<pages) nextPage=page+1;
  }
  return {jobs,cursor:{page:nextPage}};
}

export async function teamtailor(source,read,plain){
  const jobs=[],seen=new Set(),url=new URL(source.url);
  for(let page=0;page<5;page++){
    if(page) url.searchParams.set('offset',String(jobs.length));
    const $=xml(await read(url.href,new Set([url.hostname])),{xmlMode:true});
    if(!$('rss > channel').length) throw Error('Unexpected Teamtailor RSS');
    const items=$('channel > item').toArray();
    for(const el of items){
      const job=rssJob($,el,source,plain);
      if(seen.has(job.id)) return {jobs,complete:false,warning:'Repeated Teamtailor entry'};
      seen.add(job.id);jobs.push(job);
    }
    if(items.length<100) return {jobs,complete:true};
  }
  return {jobs,complete:false,warning:'Teamtailor page limit'};
}
