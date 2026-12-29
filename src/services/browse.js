import {countries,pay,mode,fitLabel,state,when,words} from './listing.js';
import {score} from './score.js';
import {evaluate} from '../core.js';
import {tr} from './i18n.js';
import {quick,temporary} from './quick.js';
import {card} from './card.js';

const key=(text,callback_data)=>({text,callback_data});
const home=()=>key('Main menu','menu');
const periods={best:'Best matches',new:'Unviewed jobs',day:'Last 24 hours',week:'Last 7 days',find:'All matches',incomplete:'Missing details'};
const group=(text,cmd)=>key(text,'results '+cmd);
function pageNumber(value) {
  const page=Number(value||1);
  if(!Number.isSafeInteger(page)||page<1||page>10000) throw Error('Enter a page number from 1 to 10000.');
  return page;
}

export function browse(ui,cmd,args,options={}) {
  const {store}=ui;
  const config=store.config();
  const route=cmd==='preview'?'find':cmd;
  const view={route,size:config.display?.size||5,mode:config.display?.view||'list',...options};
  if(route==='saved'||route==='applied'){
    view.page=pageNumber(args);
    view.name=route==='saved'?'Saved jobs':'Applications';
    view.ids=store.trackedJobs(route,1,-1).map(j=>j.id);
  }else{
    if(!args){
      const active=store.all('searches').filter(s=>s.enabled);
      if(!active.length) return ui.showFilters('Enable or create a search.\n\n');
      if(active.length>1) return ui.showControls('Choose a search',{inline_keyboard:[
        ...active.map(s=>[key(s.name,route+' '+s.id)]),[home()]]});
      args=String(active[0].id);
    }
    const [id,...parts]=args.split(/\s+/);
    const search=store.get('searches',id);
    if(!search) return ui.showFilters('Search not found. Choose an available search.\n');
    view.page=pageNumber(/^\d+$/.test(parts[0])?parts.shift():1);
    view.query=parts.join(' ');
    view.searchId=search.id;
    view.name=search.name;
    const rank=route==='best'?{sort:'score'}:{};
    if(view.filters?.sort) rank.sort=view.filters.sort;
    if(view.filters?.min) rank.min=view.filters.min;
    view.ids=store.catalog(temporary(search,view.filters),1,Number.MAX_SAFE_INTEGER,view.query,route==='incomplete'?'incomplete':'match',route,true,rank).jobs.map(j=>j.id);
  }
  view.back='results list';
  ui.session.state={...ui.session.state,browse:view};
  return results(ui,view.mode);
}

export function results(ui,args){
  const view=ui.session.state?.browse;
  if(!view?.route) throw Error('Open /find to start a new list.');
  const {store}=ui,config=store.config(),lang=config.language;
  const say=(...a)=>words(lang,...a);
  const {name,ids,route,size,query,searchId}=view;
  const search=searchId&&store.get('searches',searchId);
  const [action,value]=args.split(' ');
  const refresh=()=>browse(ui,route,searchId?[searchId,1,query].join(' ').trim():'1',{mode:'list',filters:view.filters});
  const show=(text,rows)=>ui.showControls(text,{inline_keyboard:rows},{browse:view});
  if(action==='refresh') return refresh();
  if(action==='cancel') delete view.draftFilters;
  if(action==='apply'){
    view.filters=view.draftFilters||{};
    delete view.draftFilters;
    return refresh();
  }
  if(search&&['quickfilter','mode','pay','min','publishedPay','sort','reset','savecopy'].includes(action)) return quick(ui,view,search,action,value);
  if(action==='page') view.page=pageNumber(value);
  if(action==='menu'){
    const rows=Object.entries(periods).map(([k,label])=>[key(label,searchId?[k,searchId,1,query].join(' ').trim():k)]);
    if(search) rows.push([key('Edit search','filter '+searchId),key('Search diagnostics','diagnose '+searchId)]);
    return show(name,rows.concat([[group('Back','list'),home()]]));
  }
  if(action==='undo'&&view.undo){
    const {id,reverse}=view.undo;
    store.setJobAction(id,reverse);
    delete view.undo;
    return jobCard(ui,'show '+id);
  }
  const pages=Math.max(1,Math.ceil(ids.length/size));
  const offset=(view.page-1)*size;
  if(['cards','quick'].includes(action)&&ids[offset]){
    view.mode=action;
    return jobCard(ui,'show '+ids[offset]);
  }
  view.mode='list';
  const pageIds=ids.slice(offset,offset+size);
  const rows=[],buttons=[],items=[];
  for(const id of pageIds){
    const j=store.getJob(id);
    if(!j) continue;
    const marks=store.marks(id);
    const badges=[marks.includes('saved')?'★':'',marks.includes('applied')?'📨':'',marks.includes('hidden')?'−':''].join('');
    const number=items.length+1;
    const result=search&&evaluate(j,{...temporary(search,view.filters),enabled:true});
    const details=[fitLabel(score(j,config.career),lang),mode(j,lang),pay(j.salary,lang),countries(j,lang),
      state(j,lang),when(j.publishedAt,config),result?.kind==='incomplete'&&result.reasons.join(' · ')].filter(Boolean).join(' · ');
    items.push(number+'. '+badges+j.title.slice(0,90)+'\n'+[j.company?.slice(0,42),j.location?.slice(0,40),details].filter(Boolean).join(' · ').slice(0,size>5?230:380));
    buttons.push(key(String(number),'job show '+id));
  }
  if(buttons.length) rows.push(buttons);
  const nav=[];
  if(view.page>1) nav.push(group('Previous page','page '+(view.page-1)));
  nav.push(group('Refresh results','refresh'));
  if(view.page<pages) nav.push(group('Next page','page '+(view.page+1)));
  rows.push(nav);
  if(items.length) rows.push([group(say('One by one','По одной','Една по една'),'cards'),group(say('Quick review','Быстрый разбор','Бърз преглед'),'quick')]);
  if(route==='saved') rows.push([key('Folders','folder'),key('Compare','folder comparison'),home()]);
  else rows.push([group(say('Filters','Фильтры','Филтри'),search?'quickfilter':'menu'),home()]);
  if(!items.length) items.push(view.page>1?'No matches on this page. Try the previous page.':route==='new'?'No unviewed matches. Open All matches or set up notifications.':route==='saved'?'No saved jobs yet. Open a job and tap Save.':route==='applied'?'No applications yet. Open a job and tap Mark applied after applying.':'No matches on this page. Try Missing details, broaden your search or enable alerts for new jobs.');
  const heading=[view.filters&&Object.values(view.filters).some(Boolean)?'⚙':null,searchId?name:tr(lang,name),tr(lang,periods[route]),query?.slice(0,120),ids.length+' · '+say('page','стр.','стр.')+' '+view.page+'/'+pages].filter(Boolean).join(' · ');
  return show(heading+'\n\n'+items.join('\n\n'),rows);
}

export function jobCard(ui,args) {
  const {store}=ui;
  let [action,id,searchId]=args.split(' ');
  const job=store.getJob(id);
  if(!job) throw Error('Job not found');
  const context=ui.session.state?.browse;
  const page=context?.ids.includes(id)?context:null;
  const search=store.get('searches',searchId||page?.searchId||0);
  if(action==='unsave'){
    const {folders=[],language}=store.config();
    const names=folders.filter(f=>f.ids.includes(id)).map(f=>f.name);
    if(names.length&&!['keep','all'].includes(searchId)){
      return ui.showControls(names.join(', '),{inline_keyboard:[
        [key(words(language,'Keep in folders','Оставить в папках','Остави в папките'),'job unsave '+id+' keep')],
        [key(words(language,'Remove everywhere','Убрать везде','Премахни навсякъде'),'job unsave '+id+' all')],
        [key('Cancel','job show '+id)]]},{browse:page});
    }
    if(searchId==='all') store.patch({folders:folders.map(f=>({...f,ids:f.ids.filter(x=>x!==id)}))});
  }
  const notices={saved:'Job saved.',unsave:'Removed from saved jobs.',applied:'Application recorded.',unapply:'Application mark removed.',hidden:'Job hidden from search.',unhide:'Job restored.'};
  if(page?.size) page.page=Math.floor(page.ids.indexOf(id)/page.size)+1;
  if(action==='next'&&page&&['saved','hidden','applied'].includes(searchId)){
    const next=page.ids[page.ids.indexOf(id)+1];
    if(!store.marks(id).includes(searchId)){
      store.setJobAction(id,searchId);
      page.undo={id,reverse:{saved:'unsave',hidden:'unhide',applied:'unapply'}[searchId]};
    }
    if(next) return jobCard(ui,'show '+next);
    return card(ui,store.getJob(id),page,'show',notices[searchId]);
  }
  if(action==='link') return ui.replies.document('listing.txt',[job.url,job.applyUrl].filter(Boolean).join('\n'));
  if(['more','details','why'].includes(action)||/^full\d+$/.test(action)) return card(ui,job,page,action);
  if(action==='show') {
    store.viewJob(id);
    if(page) page.current=id;
  }
  else if(!Object.hasOwn(notices,action)||!store.setJobAction(id,action)) throw Error('Job not found');
  return card(ui,job,page,action,notices[action],search?.id);
}
