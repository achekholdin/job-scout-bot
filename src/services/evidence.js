import {phrase,remoteEligibility} from '../core.js';
import {words,fitLabel,pay} from './listing.js';
import {tr} from './i18n.js';
const groups=[
  ['Requirements','Требования','Изисквания','must have','qualifications','what you bring'],
  ['Responsibilities','Обязанности','Задължения','what you will do','отговорности'],
  ['Nice to have','Будет плюсом','Предимство','preferred qualifications','bonus points'],
  ['Benefits','Условия','Придобивки','what we offer','мы предлагаем','какво предлагаме'],
  ['Hiring process','Этапы отбора','Процес на подбор','interview process'],
  ['About the role','О вакансии','За позицията','about the job']
];
const aliases=new Map(groups.flatMap(g=>g.map(name=>[name.toLowerCase(),g])));
const heading=new RegExp('(?:^|\\n|[.!?] +| +(?=[^:\\n]{2,30}:))('+[...aliases.keys()].sort((a,b)=>b.length-a.length).join('|')+')[ \\t]*(?::|\\r?\\n|$)','giu');
export function sections(text='',lang){
  const found=[...text.matchAll(heading)];
  const blocks=new Map();
  found.forEach((m,i)=>{
    const group=aliases.get(m[1].toLowerCase());
    const body=text.slice(m.index+m[0].length,found[i+1]?.index).trim();
    if(body&&group&&!blocks.has(group)) blocks.set(group,body);
  });
  return groups.filter(g=>blocks.has(g)).map(g=>({label:words(lang,...g),body:blocks.get(g)}));
}
export function clip(text,n){
  if(!text) return '';
  if(text.length<=n) return text;
  return text.slice(0,n-1).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+'…';
}
export function evidence(j,config,fit){
  const {career:p={},language:lang}=config;
  const say=(...a)=>words(lang,...a);
  const required=[...new Set([...(p.skills||[]),...(p.required||[])])];
  const found=required.filter(s=>phrase(j.title+' '+(j.description||''),s));
  const missing=required.filter(s=>!found.includes(s));
  const eligibility=p.country&&j.mode==='remote'?remoteEligibility(j,p.country):undefined;
  const access=eligibility===undefined?'':p.country+' · '+(eligibility===true?
    say('Remote confirmed','Удалёнка подтверждена','Дистанционната работа е потвърдена'):
    eligibility===false?say('Remote restricted','Есть ограничение','Има ограничение'):
    say('Check eligibility','Уточните доступность','Проверете достъпността'));
  const [amount,currency,period,kind]=(p.minimum||p.desired||'').split(' ');
  const detail=[fitLabel(fit,lang),access,
    found.length&&say('Mentioned','Упомянуты','Споменати')+' · '+found.join(', '),
    missing.length&&say('Not mentioned in listing','Не указаны в вакансии','Липсват в обявата')+' · '+missing.join(', '),
    (p.minimum||p.desired)&&say('Target','Ожидания','Очаквания')+' · '+pay({min:+amount,currency,period,kind},lang),
    ...fit.criteria.map(({name,value,weight})=>{
      const result=value==null?say('unknown','нет данных','няма данни'):
        value===0.5&&name==='Salary'?say('partial overlap','частичное совпадение','частично съвпадение'):
        Math.round(value*weight)+' / '+weight;
      return tr(lang,name)+' · '+result;
    }),
    say('Weighted profile criteria. Unknowns earn no points.','Баллы зависят от веса критериев профиля. При нехватке данных баллы не начисляются.','Оценката зависи от тежестта на критериите. При липса на данни няма точки.')];
  return {found,access,detail:detail.filter(Boolean).join('\n')};
}
export function changes(changed,lang){
  const labels={mode:'Format',salary:'Salary',location:'Location',description:'Description',title:'Title',active:'Reopened'};
  return (changed||[]).map(({field,before,after})=>{
    const format=v=>field==='salary'?pay(v,lang)||'—':String(v||'—');
    const label=tr(lang,labels[field]);
    return before||after?label+' · '+format(before)+' → '+format(after):label;
  }).join('\n');
}
