import {countries,pay,mode,fitLabel,when,words,reasonText} from './listing.js';
import {countryHint,locationText,statusLine} from './vacancy-view.js';
import {score} from './score.js';
import {evaluate} from '../core.js';
import {tr} from './i18n.js';
import {clip} from './evidence.js';
import {quick,temporary,activeFilters} from './quick.js';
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
    view.ids=store.trackedIds(route);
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
  if(action==='resume'&&view.current&&store.getJob(view.current)) return jobCard(ui,'show '+view.current);
  if(action==='refresh') return refresh();
  if(action==='cancel') delete view.draftFilters;
  if(action==='apply'){
    view.filters=view.draftFilters||{};
    delete view.draftFilters;
    return refresh();
  }
  if(search&&['quickfilter','advanced','count','amount','mode','pay','min','publishedPay','sort','reset','savecopy'].includes(action)) return quick(ui,view,search,action,value);
  if(action==='page') view.page=pageNumber(value);
  if(action==='period'&&search&&Object.hasOwn(periods,value))
    return browse(ui,value,[searchId,1,query].join(' ').trim(),{mode:'list',filters:view.draftFilters||view.filters});
  if(action==='menu'){
    const rows=Object.entries(periods).map(([k,label])=>[search?group(label,'period '+k):key(label,k)]);
    if(search) rows.push([key('Edit search','filter '+searchId),key('Search diagnostics','diagnose '+searchId)]);
    return show(name,rows.concat([[group('Back','list'),home()]]));
  }
  if(action==='undo'&&view.undo){
    const {id,reverse,mark}=view.undo;
    if(mark&&view.totals?.[mark]) view.totals[mark]--;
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
  delete view.current;
  delete view.undo;
  const pageIds=ids.slice(offset,offset+size);
  const rows=[],buttons=[],items=[];
  const prefs=config.display||{},compact=prefs.density==='compact';
  for(const id of pageIds){
    const j=store.getJob(id);
    if(!j) continue;
    const marks=store.marks(id);
    const badges=[marks.includes('saved')?'★':'',marks.includes('applied')?'📨':'',marks.includes('hidden')?'−':''].join('');
    const number=items.length+1;
    const result=search&&evaluate(j,{...temporary(search,view.filters),enabled:true});
    const salary=pay(j.salary,lang)||(!compact&&say('Salary not listed','Зарплата не указана','Заплата не е посочена'));
    const offer=[prefs.pay!==false&&salary&&'💰 '+salary,
      statusLine(j,lang),prefs.score!==false&&fitLabel(score(j,config.career),lang),
      prefs.date!==false&&!compact&&when(j.publishedAt,config)&&tr(lang,'Published')+' · '+when(j.publishedAt,config),
      prefs.source!==false&&prefs.density==='detailed'&&j.source,
      result?.kind==='incomplete'&&reasonText(result.reasons,lang)].filter(Boolean).join(' · ');
    const company=[j.company&&'🏢 '+clip(j.company,34),!compact&&clip(locationText(j),30),prefs.mode!==false&&mode(j,lang)].filter(Boolean).join(' · ');
    const eligibility=prefs.mode!==false&&[countryHint(j,config.career?.country||search?.remoteFrom,lang),
      (j.remoteCountries?.length||(!config.career?.country&&!search?.remoteFrom&&!j.worldwide))&&clip(countries(j,lang),85)].filter(Boolean).join(' · ');
    const details=[j.credit,company,eligibility,offer].filter(Boolean).join(compact?' · ':'\n');
    items.push(number+'. '+badges+clip(j.title,compact?55:90)+'\n'+clip(details,size>5?230:compact?185:380));
    buttons.push(key(String(number),'job show '+id));
  }
  for(let i=0;i<buttons.length;i+=5) rows.push(buttons.slice(i,i+5));
  const nav=[];
  if(view.page>1) nav.push(group('Previous page','page '+(view.page-1)));
  nav.push(group('Refresh results','refresh'));
  if(view.page<pages) nav.push(group('Next page','page '+(view.page+1)));
  rows.push(nav);
  if(items.length) rows.push([group(say('One by one','По одной','Една по една'),'cards'),group(say('Quick review','Быстрый разбор','Бърз преглед'),'quick')]);
  if(route==='saved'){
    rows.push([key('Folders','folder'),key('Compare','folder comparison'),home()]);
    if(pageIds.some(id=>store.getJob(id)?.active===false)) rows.push([key(say('Remove closed listings','Убрать закрытые','Премахни затворените'),'folder cleanup')]);
  }
  else rows.push([group(say('Filters','Фильтры','Филтри'),search?'quickfilter':'menu'),home()]);
  if(!items.length) items.push(view.page>1?'No matches on this page. Try the previous page.':route==='new'?'No unviewed matches. Open All matches or set up notifications.':route==='saved'?'No saved jobs yet. Open a job and tap Save.':route==='applied'?'No applications yet. Open a job and tap Mark applied after applying.':'No matches on this page. Try Missing details, broaden your search or enable alerts for new jobs.');
  if(!buttons.length&&search) rows.unshift([key('Search diagnostics','diagnose '+searchId),key('Missing details','incomplete '+searchId)]);
  const period=route==='day'?say('Found in 24h','Найдены за сутки','Намерени за 24 часа'):
    route==='week'?say('Found in 7 days','Найдены за 7 дней','Намерени за 7 дни'):tr(lang,periods[route]);
  const heading=[searchId?name:tr(lang,name),period,query?.slice(0,120),ids.length+' · '+say('page','стр.','стр.')+' '+view.page+'/'+pages].filter(Boolean).join(' · ');
  const summary=clip(activeFilters(search,view.filters,lang),160);
  const screen=show(heading+(summary?'\n⚙ '+summary:'')+'\n\n'+items.map(item=>items.length===1&&!buttons.length?tr(lang,item):item).join('\n\n'),rows);
  ui.replies.items.at(-1).verbatim=true;
  return screen;
}

export function jobCard(ui,args) {
  const {store}=ui;
  const [action,id,searchId]=args.split(' ');
  const job=store.getJob(id);
  if(!job) throw Error('Job not found');
  const context=ui.session.state?.browse;
  const page=context?.ids.includes(id)?context:null;
  const searchIdForCard=page?.searchId||searchId;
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
      page.totals??={saved:0,hidden:0,applied:0};
      page.totals[searchId]++;
      page.undo={id,mark:searchId,reverse:{saved:'unsave',hidden:'unhide',applied:'unapply'}[searchId]};
    }
    if(next) return jobCard(ui,'show '+next);
    const {language}=store.config();
    const say=(...a)=>words(language,...a),counts=page.totals;
    const rows=[];
    if(page.undo) rows.push([group(say('Undo last action','Отменить действие','Отмени действието'),'undo')]);
    rows.push([key('Saved jobs','saved'),group('Back to results','list')],[home()]);
    return ui.showControls([say('Review complete','Разбор завершён','Прегледът приключи'),
      counts&&say('Actions in this list','Действия в этом списке','Действия в списъка'),
      counts&&('★ '+counts.saved+' · '+say('Hidden','Скрыто','Скрити')+' '+counts.hidden+' · '+say('Marked applied','Отмечено откликов','Отбелязани кандидатури')+' '+counts.applied),
      searchId==='applied'&&tr(language,'Mark applied records your application here. It does not send a résumé.')].filter(Boolean).join('\n'),
      {inline_keyboard:rows},{browse:page});
  }
  if(action==='link') return ui.replies.document('listing.txt',[job.url,job.applyUrl].filter(Boolean).join('\n'));
  if(['more','details','why','tools','employer'].includes(action)||/^full\d+$/.test(action)) return card(ui,job,page,action);
  if(action==='show') {
    if(page?.current!==id||!page) store.viewJob(id);
    if(page) page.current=id;
  }
  else if(!Object.hasOwn(notices,action)||!store.setJobAction(id,action)) throw Error('Job not found');
  return card(ui,job,page,action,notices[action],searchIdForCard);
}
