import * as cheerio from 'cheerio';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { getHtml, getText } from './net.js';
import { normalizeJob } from './core.js';
export const plain = s => cheerio.load(String(s||'')).text().replace(/\s+/g,' ').trim();
const dedupe = jobs => [...new Map(jobs.map(j=>[j.id,j])).values()];
function safeJob(j) { try {return normalizeJob(j);} catch {return null;} }
function walkLD(value, out) {
  if(Array.isArray(value)) value.forEach(v=>walkLD(v,out));
  else if(value && typeof value==='object') {
    if([value['@type']].flat().includes('JobPosting')) out.push(value);
    if(value['@graph']) walkLD(value['@graph'],out);
    if(value.itemListElement) walkLD(value.itemListElement,out);
    if(value.item) walkLD(value.item,out);
  }
}
export function parseHtml(html, source) {
  const $=cheerio.load(html), ld=[];
  $('script[type="application/ld+json"]').each((_,e)=>{try{walkLD(JSON.parse($(e).text()),ld);}catch{}});
  let jobs=ld.map(j=>{
    const addresses=[j.jobLocation].flat().filter(Boolean).map(l=>l.address||{});
    const loc=addresses.map(address=>Object.values(address).filter(v=>typeof v==='string' && v!=='PostalAddress').join(', ')).join('; ');
    const countries=addresses.map(({addressCountry:country})=>typeof country==='string'?country:country?.name).filter(Boolean);
    const sal=j.baseSalary, value=sal?.value;
    return safeJob({title:j.title,url:j.url||source.url,company:j.hiringOrganization?.name,description:plain(j.description),location:loc,...(countries.length?{countries}:{}),mode:j.jobLocationType==='TELECOMMUTE'?'remote':'',salary:sal&&value?{max:Number(value.maxValue??value.value??value.minValue),currency:sal.currency,period:({MONTH:'month',YEAR:'year',HOUR:'hour'})[value.unitText],kind:'unknown'}:null});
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
      const j=safeJob({title,url,description:'',location:'',company:''}); if(j) jobs.push(j);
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
  for(const key of ['IMAP_HOST','IMAP_USER','IMAP_PASSWORD']) if(!process.env[key]) throw Error(`${key} не задан в .env`);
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
        if(msg.size>3000000) throw Error('Письмо более 3 МБ: переместите его из JobAlerts');
        const p=await simpleParser(msg.source,{skipHtmlToText:true,skipTextToHtml:true});
        const found=parseEmail(typeof p.html==='string'?p.html:'',p.text||'',source);
        if(!found.length) unparsed++;
        jobs.push(...found); last=Math.max(last,msg.uid);
      }
      return {jobs:dedupe(jobs),cursor:{validity,uid:last},warning:unparsed?`${unparsed} писем без распознанных вакансий. Проверьте формат ссылок/названий.`:''};
    } finally{lock.release();}
  } finally {await c.logout().catch(()=>c.close());}
}
export async function collect(source) {
  if(source.type==='email') return email(source);
  let jobs=[];
  if(source.type==='greenhouse') {
    const data=JSON.parse(await getText(`https://boards-api.greenhouse.io/v1/boards/${source.board}/jobs?content=true`));
    if(!Array.isArray(data.jobs)) throw Error('Неожиданный формат Greenhouse');
    jobs=data.jobs.map(j=>safeJob({title:j.title,url:j.absolute_url,description:plain(j.content),location:j.location?.name,company:source.board})).filter(Boolean);
  } else if(source.type==='lever') {
    let done=false;
    for(let skip=0;skip<10000;skip+=100) {
      const host=source.region==='eu'?'api.eu.lever.co':'api.lever.co';
      const data=JSON.parse(await getText(`https://${host}/v0/postings/${source.board}?mode=json&skip=${skip}&limit=100`));
      if(!Array.isArray(data)) throw Error('Неожиданный формат Lever');
      jobs.push(...data.map(j=>safeJob({title:j.text,url:j.hostedUrl,description:plain(j.description)+' '+(j.lists||[]).map(l=>plain(l.content)).join(' '),location:j.categories?.location,company:source.board,mode:({remote:'remote',hybrid:'hybrid',onsite:'onsite','on-site':'onsite'})[j.workplaceType]||'',salary:j.salaryRange?{max:j.salaryRange.max,currency:j.salaryRange.currency,period:({per_year:'year',per_month:'month',per_hour:'hour',year:'year',month:'month',hour:'hour'})[j.salaryRange.interval],kind:'unknown'}:null})).filter(Boolean));
      if(data.length<100){done=true;break;}
    }
    if(!done) throw Error('Слишком много вакансий Lever: достигнут лимит пагинации');
  } else if(['devbg','html'].includes(source.type)) {
    const url=source.type==='devbg'?'https://dev.bg/company/jobs/quality-assurance/':source.url;
    jobs=parseHtml(await getHtml(url),{...source,url});
    if(!jobs.length) throw Error('0 распознанных вакансий: проверьте страницу и CSS-селектор');
  } else throw Error('Неизвестный тип источника');
  return {jobs:dedupe(jobs).map(j=>({...j,source:source.name,sourceId:source.id}))};
}
