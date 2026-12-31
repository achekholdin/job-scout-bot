import {phrase} from '../core.js';
import {words,fitLabel,pay,accessLabel} from './listing.js';
import {tr} from './i18n.js';
const groups=[
  ['Requirements','Требования','Изисквания','must have','qualifications','what you bring','your profile',
    'what we expect','what we expect from you','required skills','minimum qualifications','what you need','what you will need','your qualifications','что мы ожидаем','мы ожидаем'],
  ['Responsibilities','Обязанности','Задължения','what you will do','отговорности','your responsibilities',
    'key responsibilities','you will be','you will',"what you'll do",'what you’ll do','your daily tasks','задачи','чем предстоит заниматься'],
  ['Nice to have','Будет плюсом','Предимство','preferred qualifications','bonus points','nice-to-have','nice to haves','будет преимуществом'],
  ['Benefits','Условия','Придобивки','what we offer','мы предлагаем','какво предлагаме','perks and benefits','what we offer you','что мы предлагаем'],
  ['Hiring process','Этапы отбора','Процес на подбор','interview process','recruitment process','our hiring process','этапы собеседования'],
  ['About the role','О вакансии','За позицията','about the job','about project','about the project','о проекте','за проекта']
];
const aliases=new Map(groups.flatMap(g=>g.map(name=>[name.toLowerCase(),g])));
const heading=new RegExp('(?:^|\\n|[.!?] +| +(?=[^:\\n]{2,30}:))('+[...aliases.keys()].sort((a,b)=>b.length-a.length).join('|')+')[ \\t]*(?::|\\r?\\n|$)','giu');
export function descriptionSections(text='',lang){
  const found=[...text.matchAll(heading)];
  const blocks=new Map();
  found.forEach((m,i)=>{
    const group=aliases.get(m[1].toLowerCase());
    const body=text.slice(m.index+m[0].length,found[i+1]?.index).trim();
    if(body&&group) blocks.set(group,[blocks.get(group),body].filter(Boolean).join('\n'));
  });
  const intro=found.length?text.slice(0,found[0].index).trim():text;
  return {intro,blocks:groups.filter(g=>blocks.has(g)).map(g=>({
    kind:g[0],label:words(lang,...g),body:blocks.get(g)
  }))};
}
export function sections(text,lang){
  return descriptionSections(text,lang).blocks;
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
  const access=accessLabel(j,p.country,lang);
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
  return {found,missing,access,detail:detail.filter(Boolean).join('\n')};
}
export function changes(changed,lang){
  const labels={mode:'Format',salary:'Salary',location:'Location',description:'Description',title:'Title',active:'Reopened'};
  return (changed||[]).map(({field,before,after})=>{
    const format=v=>field==='salary'?pay(v,lang)||'—':String(v||'—');
    const label=tr(lang,labels[field]);
    return before||after?label+' · '+format(before)+' → '+format(after):label;
  }).join('\n');
}
