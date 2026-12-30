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
  if(action==='amount'){
    const prompt=ui.replies.send(say('Reply with the minimum salary','Ответьте суммой минимальной зарплаты','Въведете минимална заплата')+
      ' · '+search.salaryCurrency+' · /cancel',{force_reply:true,input_field_placeholder:'3500'});
    ui.session.save({browse:view,filterInput:{id:search.id,field:'quickSalary',messageId:prompt.message_id}});
    return;
  }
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
  const apply=key(say('Show results','Показать','Покажи'),'apply');
  if(['advanced','sort','min'].includes(action)){
    return ui.showControls([tr(lang,'Ranking'),activeFilters(search,draft,lang)].join('\n'),
      {inline_keyboard:[choices('min'),order.slice(0,3),order.slice(3),[key('Back','quickfilter'),apply]]},{browse:view});
  }
  const total=action==='count'?ui.store.catalog(temporary(search,draft),1,Number.MAX_SAFE_INTEGER,view.query,
    view.route==='incomplete'?'incomplete':'match',view.route,true,draft.min?{min:draft.min}:{}).jobs.length:null;
  const rows=[choices('mode'),choices('pay'),[key((view.draftFilters.publishedPay?'✓ ':'')+say('Salary listed','С зарплатой','Със заплата'),'publishedPay'),key(say('Custom amount','Своя сумма','Друга сума'),'amount')],
    [key(tr(lang,'Ranking'),'advanced'),key(say('Count matches','Сколько вакансий','Брой обяви'),'count')],
    [apply,key(say('Reset','Сбросить','Нулирай'),'reset')],
    [key(say('Save search fields as copy','Сохранить поля поиска в копию','Запази филтрите в копие'),'savecopy')],
    [key(say('Period','Период','Период'),'menu'),key('Back','cancel')]];
  const text=[search.name,say('Temporary filters','Временные фильтры','Временни филтри'),
    activeFilters(search,view.draftFilters,lang),
    total!==null&&say('Matches','Найдено','Резултати')+' · '+total,
    [tr(lang,'Minimum salary'),search.salaryCurrency,
      ({month:say('monthly','в месяц','месечно'),year:say('yearly','в год','годишно'),hour:say('hourly','в час','на час')})[search.salaryPeriod],
      search.salaryKind==='net'?say('net','на руки','нето'):say('gross','до налогов','бруто')].join(' · '),
    say('Score and sorting apply only to this view. Copies start disabled.','Оценка и сортировка действуют в этой выдаче. Копия поиска выключена.','Оценката и редът важат само тук. Копието е изключено.')];
  return ui.showControls(text.filter(Boolean).join('\n'),{inline_keyboard:rows},{browse:view});
}
