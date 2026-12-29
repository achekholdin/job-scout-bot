import {countries,pay,linkFor,mode,fitLabel} from './listing.js';
import {score} from './score.js';
import {freshness} from './freshness.js';
import {evaluate} from '../core.js';
import {jobActions,jobMessage} from '../telegram.js';

const key=(text,callback_data)=>({text,callback_data});
const home=()=>key('Main menu','menu');
const periods={new:'Unviewed jobs',day:'Last 24 hours',week:'Last 7 days',find:'All matches',incomplete:'Missing details'};
const summary=(j,lang)=>[j.company,j.location,mode(j,lang),countries(j,lang),pay(j.salary,lang)].filter(Boolean).join(' · ');
const label=(j,i)=>`${i+1}. ${j.company?j.company.slice(0,20)+' · ':''}${j.title.slice(0,40)}`;
function pageNumber(value) {
  const page=Number(value||1);
  if(!Number.isSafeInteger(page)||page<1||page>10000) throw Error('Enter a page number from 1 to 10000.');
  return page;
}

// Page context is held in the existing per-chat session. Long queries and
// lists of job IDs never have to fit in the Telegram callback payload.
export function browse(ui,cmd,args) {
  const {store}=ui;
  const tracked=cmd==='saved'||cmd==='applied';
  const route=cmd==='preview'?'find':cmd;
  let unread,search,page,jobs,hasMore,heading,link;
  const rows=[];
  if(tracked) {
    page=pageNumber(args);
    jobs=store.trackedJobs(cmd,page,5);
    hasMore=jobs.length===5&&store.trackedJobs(cmd,page+1,5).length>0;
    heading=cmd==='saved'?'Saved jobs':'Applications';
    link=n=>cmd+' '+n;
  } else {
    if(!args) {
      const active=store.all('searches').filter(s=>s.enabled);
      if(!active.length) return ui.showFilters('Enable or create a search.\n\n');
      if(active.length>1) return ui.showControls('Choose a search',{inline_keyboard:[
        ...active.map(s=>[key(s.name,route+' '+s.id)]),[home()]]});
      args=String(active[0].id);
    }
    const [id,...parts]=args.split(/\s+/);
    search=store.get('searches',id);
    if(!search) return ui.showFilters('Search not found. Choose an available search.\n');
    page=pageNumber(/^\d+$/.test(parts[0])?parts.shift():1);
    const query=parts.join(' ');
    const target=(action,n)=>[action,search.id,n,query].join(' ').trim();
    link=n=>target(route,n);
    const partial=route==='incomplete';
    if(route==='new') {
      unread=ui.session.state?.browse?.unread||[];
      rows.push([key('Refresh results','refreshnew '+id+' 1 '+query)]);
    }
    ({jobs,hasMore}=store.catalog(search,page,5,query,partial?'incomplete':'match',unread?{unread}:route));
    heading=search.name+' · '+periods[route]+(query?' · '+query.slice(0,120):'');
    if(store.role==='owner') {
      const last=Math.max(0,...store.all('sources').filter(s=>s.enabled).map(s=>s.lastSuccess||0));
      if(last) heading+='\nLast source update: '+new Intl.DateTimeFormat('en-GB',{dateStyle:'short',timeStyle:'short',timeZone:store.config().timezone}).format(last);
    }
    const choices=Object.entries(periods).filter(([k])=>k!==route).map(([k,name])=>key(name,target(k,1)));
    rows.push([key('Search diagnostics','diagnose '+id)]);
    rows.push(choices.slice(0,2),choices.slice(2),[key('Edit search','filter '+search.id),key('Notifications','notifications')]);
  }
  const lines=jobs.map((j,i)=>{
    const date=j.publishedAt&&Number.isFinite(Date.parse(j.publishedAt))?new Date(j.publishedAt).toISOString().slice(0,10):'';
    const details=[summary(j,store.config().language),freshness(j),date,j.source?.startsWith('Adzuna ')?'Adzuna':'',j.evaluation?.reasons.join(' · ')].filter(Boolean);
    return [`${i+1}. ${j.title}${j.active===false?' (closed)':''}`,details.join(' · ').slice(0,320)].join('\n');
  });
  const nav=[];
  if(page>1) nav.push(key('Previous page',link(page-1)));
  if(hasMore&&page<10000) nav.push(key('Next page',link(page+1)));
  if(nav.length) rows.unshift(nav);
  rows.unshift(...jobs.map((j,i)=>[key(label(j,i),'job show '+j.id)]));
  if(!jobs.length) {
    if(page>1) lines.push('No matches on this page. Try the previous page.');
    else if(tracked) lines.push(cmd==='saved'?'No saved jobs yet. Open a job and tap Save.':'No applications yet. Open a job and tap Mark applied after applying.');
    else if(route==='new') lines.push('No unviewed matches. Open All matches or set up notifications.');
    else if(route==='incomplete') lines.push('No jobs with missing details match this search.');
    else lines.push('No matches on this page. Try Missing details, broaden your search or enable alerts for new jobs.');
  }
  rows.push([key(tracked?'Find jobs':'Searches',tracked?'find':'filters'),home()]);
  return ui.showControls(heading+' · page '+page+'\n\n'+lines.join('\n\n'),{inline_keyboard:rows},
    {browse:{unread,ids:jobs.map(j=>j.id),back:link(page),searchId:search?.id}});
}

export function jobCard(ui,args) {
  const {store}=ui;
  const [action,id,searchId]=args.split(' ');
  const job=store.getJob(id);
  if(!job) throw Error('Job not found');
  const context=ui.session.state?.browse;
  const page=context?.ids.includes(id)?context:null;
  const search=store.get('searches',searchId||page?.searchId||0);
  const notices={saved:'Job saved.',unsave:'Removed from saved jobs.',applied:'Application recorded.',unapply:'Application mark removed.',hidden:'Job hidden from search.',unhide:'Job restored.'};
  if(action==='next'&&page&&['saved','hidden','applied'].includes(searchId)){
    const next=page.ids[page.ids.indexOf(id)+1];
    if(next){
      store.setJobAction(id,searchId);
      return jobCard(ui,'show '+next);
    }
  }
  if(action==='link') return ui.replies.document('listing.txt',[job.url,job.applyUrl].filter(Boolean).join('\n'));
  if(action==='show') {
    store.viewJob(id);
    if(page?.unread&&!page.unread.includes(id)) page.unread.push(id);
  }
  else if(!Object.hasOwn(notices,action)||!store.setJobAction(id,action)) throw Error('Job not found');
  const why=search&&evaluate(job,{...search,enabled:true});
  const match=why&&why.kind!=='excluded';
  const marks=store.marks(id);
  const buttons=jobActions(job,marks);
  const rows=buttons.inline_keyboard;
  if(marks.includes('applied')) rows.push([key('Manage application','track '+id)]);
  rows.push([key('CV tools','cv job '+id)]);
  rows.push([key('Analyze fit','coach analyze '+id),key('Prepare interview','coach practice '+id)]);
  rows.push([key('Folders','folder edit '+id),key('Compare','folder compare '+id),key('Later','folder delay '+id)]);
  rows.push([key('Check availability','availability '+id)]);
  if(job.company?.trim()) rows.push([key('Follow company','follow add '+id),key('Similar jobs','follow similar '+id),key('Exclude company','companies block '+id)]);
  if(action==='hidden') rows.push(['role','country','mode'].map((value,i)=>key(['Different role','Country','Work setup'][i],'feedback '+value+' '+id)));
  if(page) {
    const index=page.ids.indexOf(id);
    const navigate=[];
    if(index) navigate.push(key('Previous job','job show '+page.ids[index-1]));
    if(index<page.ids.length-1) navigate.push(key('Next job','job show '+page.ids[index+1]));
    if(job.active!==false&&index<page.ids.length-1) rows.push([key('Save & next','job next '+id+' saved'),key('Hide & next','job next '+id+' hidden'),key('Applied & next','job next '+id+' applied')]);
    if(navigate.length) rows.push(navigate);
  }
  rows.push([key(page?'Back to results':'Find jobs',page?.back||'find'),home()]);
  const fit=score(job,store.config().career);
  if(job.active!==false&&!linkFor(job)) rows.push([key('Original link','job link '+id)]);
  const text=[job.listedBy?.length>1?'Also listed by: '+job.listedBy.join(', '):'',job.latestChange&&'Last change · '+job.latestChange,fitLabel(fit,store.config().language),...fit.lines,jobMessage(job,match?[search.name]:[],match?why.reasons.join(' · '):why?'Search settings have changed.':'',true,store.config().language)].filter(Boolean).join('\n');
  return ui.showControls((notices[action]?notices[action]+'\n':'')+'Status: '+freshness(job)+(job.lastSeenAt?' · last seen '+new Date(job.lastSeenAt).toISOString().slice(0,10):'')+'\n'+text,buttons,{browse:page});
}
