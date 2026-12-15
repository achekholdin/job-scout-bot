import { load as html } from 'cheerio';
import { normalizeJob } from './core.js';
import { searchTerms } from './career-sites.js';

async function fetchPage(source,term,page,offset,read,readHtml) {
  const origin=new URL(source.url).origin;
  const hosts=new Set([new URL(origin).hostname]);
  if(source.type==='successfactors') {
    const body={keywords:term,locale:'en_US',location:'',pageNumber:page,sortBy:'recent'};
    const data=JSON.parse(await read(origin+'/services/recruiting/v1/jobs',5000000,hosts,body));
    if(!Array.isArray(data.jobSearchResult)) throw Error('Неожиданный формат SuccessFactors');
    return {total:data.totalJobs,jobs:data.jobSearchResult.map(({response:j})=>{
      if(!j?.id) throw Error('Неожиданный формат вакансии SuccessFactors');
      return normalizeJob({title:j.unifiedStandardTitle,company:source.name,
        url:new URL('/job/'+encodeURIComponent(j.unifiedStandardTitle)+'/'+encodeURIComponent(j.id)+'-en_US',origin).href,
        location:html((j.jobLocationShort || j.sfstd_jobLocation_obj || []).join('; ')).text() || j.custprimecity,
        countries:j.jobLocationCountry || j.custCountryRegion || []});
    })};
  }
  if(source.type==='sea') {
    const url=new URL('/api/user/job/list',origin);
    url.search=new URLSearchParams({external_entity_id:'3',post_type:'1',limit:'20',offset:String(offset)});
    if(term) url.searchParams.set('search_content',term);
    const data=JSON.parse(await readHtml(url.href,hosts));
    const items=data.data?.job_list ?? (data.data?.total_count===0?[]:null);
    if(data.code!==0||!Array.isArray(items)) throw Error('Неожиданный формат Sea');
    return {total:data.data.total_count,jobs:items.map(j=>{
      if(!j.job_id) throw Error('Неожиданный формат вакансии Sea');
      return normalizeJob({url:new URL('/position/'+encodeURIComponent(j.job_id),origin).href,title:j.job_name,company:source.name,
        description:html([j.job_description,j.requirements].filter(Boolean).join(' ')).text()});
    })};
  }
  const url=new URL('/rcrt/loadJobList.do',origin);
  url.search=new URLSearchParams({sw:term,firstIndex:String(offset)});
  const data=JSON.parse(await readHtml(url.href,hosts));
  if(!Array.isArray(data.list)) throw Error('Неожиданный формат Naver');
  return {total:Number(data.totalSize),jobs:data.list.map(j=>normalizeJob({url:j.jobDetailLink,title:j.annoSubject,company:source.name,
    description:j.annoKeyword,employmentType:j.empTypeCdNm,publishedAt:j.staYmdTime}))};
}

export async function collectPagedCareers(source,searches,read,readHtml) {
  const terms=searchTerms(searches);
  const jobs=new Map();
  let warning='';
  for(const term of terms.length?terms:['']) {
    const seen=new Set();
    let offset=0;
    for(let page=0; ;page++) {
      const {total,jobs:items}=await fetchPage(source,term,page,offset,read,readHtml);
      if(!Number.isSafeInteger(total)||total<0) throw Error('Неожиданный формат счётчика вакансий');
      const previousSize=seen.size;
      for(const job of items) {
        seen.add(job.id);
        jobs.set(job.id,job);
      }
      offset+=items.length;
      if(seen.size===total && offset===total) break;
      if(offset>=total || previousSize===seen.size || page>=39) {
        warning='Получена часть выдачи: список изменился или достигнут лимит страниц карьерного сайта';
        break;
      }
    }
  }
  return {jobs:[...jobs.values()],complete:!terms.length&&!warning,warning};
}
