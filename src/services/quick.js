import {score} from './score.js';
import {words,pay,mode} from './listing.js';
import {tr} from './i18n.js';
export function temporary(search,filters={}){
  const next={...search};
  if(filters.mode) next.modes=[filters.mode];
  if(filters.pay){
    next.salaryMin=filters.pay;
    next.missing={...search.missing,salary:'reject'};
  }
  if(filters.publishedPay) next.requirePay=true;
  return next;
}
const names={remote:'Remote',hybrid:'Hybrid',onsite:'On-site',score:'Ranking',recent:'Discovered',published:'Published',company:'Company',salary:'Salary',skills:'Preferred skills'};
export function activeFilters(search,f={},lang){
  if(!search) return '';
  const effective=temporary(search,f);
  const modes=effective.modes?.length?effective.modes:[effective.mode].filter(v=>v&&v!=='any');
  return [modes.map(m=>mode({mode:m},lang)).join(' / '),effective.remoteFrom,
    effective.salaryMin?pay({min:effective.salaryMin,currency:effective.salaryCurrency,period:effective.salaryPeriod,kind:effective.salaryKind},lang)
      :effective.requirePay&&words(lang,'Salary listed','С зарплатой','Със заплата'),
    f.min&&f.min+'%+',f.sort&&tr(lang,names[f.sort])].filter(Boolean).join(' · ');
}
export function quick(ui,view,search,action,value){
  const config=ui.store.config(),lang=config.language;
  const say=(...v)=>words(lang,...v);
  const draft=view.draftFilters??={...view.filters};
  const key=(text,cmd)=>({text,callback_data:'results '+cmd});
  const options={mode:['remote','hybrid','onsite'],sort:['score','recent','published','company','salary','skills'],min:[70,80,90],pay:[2500,3000,4000]};
  if(action==='reset') view.draftFilters={};
  if(Object.hasOwn(options,action)){
    const selected=options[action].find(v=>String(v)===value);
    if(selected===undefined) throw Error('Unknown option');
    if(draft[action]===selected) delete draft[action];
    else draft[action]=selected;
  }
  if(action==='min'&&draft.min&&score({title:''},config.career).value===null){
    delete draft.min;
    throw Error(words(lang,'Set up /career first','Сначала заполните /career','Първо попълнете /career'));
  }
  if(action==='publishedPay') draft.publishedPay=!draft.publishedPay;
  if(action==='savecopy'){
    if(ui.store.all('searches').length>=20) throw Error('Limit: 20 searches');
    const copy=temporary(search,draft);
    copy.enabled=false;
    copy.name=(search.name.slice(0,68)+' · copy');
    delete copy.id;
    const id=ui.store.add('searches',copy);
    return ui.showFilter(ui.store.get('searches',id),'Search saved. /searches\n');
  }
  const choices=field=>options[field].map(v=>key((view.draftFilters[field]===v?'✓ ':'')+(names[v]?tr(lang,names[v]):v+(field==='min'?'%+':'')),field+' '+v));
  const order=choices('sort');
  const rows=[choices('mode'),choices('pay'),[key((view.draftFilters.publishedPay?'✓ ':'')+say('Salary listed','С зарплатой','Със заплата'),'publishedPay')],
    choices('min'),order.slice(0,3),order.slice(3),
    [key(say('Show results','Показать','Покажи'),'apply'),key(say('Reset','Сбросить','Нулирай'),'reset')],
    [key(say('Save search fields as copy','Сохранить поля поиска в копию','Запази филтрите в копие'),'savecopy')],
    [key(say('Period','Период','Период'),'menu'),key('Back','cancel')]];
  const text=[search.name,say('Temporary filters','Временные фильтры','Временни филтри'),
    [tr(lang,'Minimum salary'),search.salaryCurrency,search.salaryPeriod,search.salaryKind].join(' · '),
    say('Score and sorting apply only to this view. Copies start disabled.','Оценка и сортировка действуют в этой выдаче. Копия поиска выключена.','Оценката и редът важат само тук. Копието е изключено.')];
  return ui.showControls(text.join('\n'),{inline_keyboard:rows},{browse:view});
}
