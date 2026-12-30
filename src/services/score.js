import {languageFit} from './languages.js';
import {words} from './listing.js';
import {tr} from './i18n.js';
import {phrase,any,remoteEligibility} from '../core.js';

function restrictions(job,p){
  const body=job.title+' '+(job.description||'');
  const gaps=(p.required||[]).filter(skill=>!phrase(body,skill));
  const avoid=(p.avoid||[]).filter(skill=>phrase(body,skill));
  const conflict=p.country&&(job.mode==='remote'||job.remoteCountries?.length)&&remoteEligibility(job,p.country)===false;
  return {body,gaps,avoid,conflict,blocked:Boolean(gaps.length||avoid.length||conflict)};
}
export function blockedByProfile(job,p){
  if(!p?.required?.length&&!p?.avoid?.length&&!p?.country) return false;
  return restrictions(job,p).blocked;
}
export function score(job,p={}){
  const {body,gaps,avoid,conflict,blocked}=restrictions(job,p);
  const lines=[],criteria=[];
  if(conflict) lines.push('Remote unavailable from '+p.country);
  if(gaps.length) lines.push('Required skills not found: '+gaps.join(', '));
  if(avoid.length) lines.push('Avoid: '+avoid.join(', '));
  let total=0,known=0,points=0;
  function add(name,weight,value){
    criteria.push({name:name.startsWith('Skills ')?'Skills':name.split(' · ')[0],weight,value});
    total+=weight;
    if(value!=null){known+=weight;points+=weight*Number(value);}
    lines.push(name+' · '+(value==null?'unknown':Math.round(weight*value)+'/'+weight));
  }
  if(p.profession) add('Title',25,phrase(job.title,p.profession));
  if(p.skills?.length) {
    const found=p.skills.filter(s=>phrase(body,s));
    add('Skills '+found.join(', '),25,job.description||found.length?found.length/p.skills.length:null);
  }
  if(p.location||p.regions?.length){
    const from=job.mode==='remote'||job.remoteCountries?.length;
    const location=from&& (p.country||job.remoteCountries?.length)
      ? (p.country?remoteEligibility(job,p.country):null)
      : job.location?any(job.location,[p.location,...(p.regions||[])].filter(Boolean)):null;
    add('Location',15,location);
  }
  if(p.mode?.length) add('Format',10,job.mode&&job.mode!=='unknown'?any(job.mode,p.mode):null);
  if(p.level?.length) add('Level',10,job.level?any(job.level,p.level):null);
  if(p.languages?.length) add('Languages',5,languageFit(job,p.languages));
  if(p.minimum||p.desired){
    const [amount,currency,period,kind]=(p.minimum||p.desired).split(' ');
    const s=job.salary;
    const comparable=s?.currency===currency&&s.period===period&&s.kind===kind;
    const points=!comparable?null:Number.isFinite(s.min)&&s.min>=+amount?1:
      !Number.isFinite(s.max)?null:s.max<+amount?0:0.5;
    add(points===0.5?'Salary · partial':'Salary',10,points);
  }
  const value=total?Math.round(points*100/total):null;
  const label=conflict||job.active===false||value===null?'':value+'% match · '+Math.round(known*100/total)+'% data';
  return {value,blocked,label,lines,criteria};
}
export function fits(result,minimum){
  return !result.blocked&&(!minimum||result.value>=minimum);
}
export function ranking(ui,args){
  if(args){
    const [sort,min,alert,...extra]=args.split(/\s+/);
    if(!['score','skills','recent','published','company','salary'].includes(sort)||extra.length||![min,alert].every(v=>/^(100|\d{1,2})$/.test(v)))
      throw Error('Example: /rank score 40 75');
    if((+min||+alert)&&score({title:''},ui.store.config().career).value===null)
      throw Error('Add a scoring field first, e.g. /career skills SQL');
    ui.store.patch({rank:{sort,min:+min,alert:+alert}});
  }
  const config=ui.store.config(),r=config.rank||{};
  const lang=config.language,say=(...a)=>words(lang,...a);
  const sort=r.sort||'skills',min=r.min||0,alert=r.alert||0;
  const key=(text,callback_data)=>({text,callback_data});
  const update=(label,m,a)=>key(label,'rank '+sort+' '+Math.min(100,Math.max(0,m))+' '+Math.min(100,Math.max(0,a)));
  const names={score:'Ranking',recent:'Discovered',published:'Published',company:'Company',salary:'Salary',skills:'Preferred skills'};
  const choices=Object.entries(names).map(([v,name])=>key((v===sort?'✓ ':'')+tr(lang,name),'rank '+v+' '+min+' '+alert));
  const rows=[choices.slice(0,3),choices.slice(3),
    [update('−5',min-5,alert),update(say('Results','Выдача','Резултати')+' '+min+'%',min,alert),update('+5',min+5,alert)],
    [update('−5',min,alert-5),update(tr(lang,'Notifications')+' '+alert+'%',min,alert),update('+5',min,alert+5)],
    [key(say('Reset','Сбросить','Нулирай'),'rank skills 0 0'),key('My profile','career')],[key('Main menu','menu')]];
  return ui.showControls([tr(lang,'Ranking')+' · '+tr(lang,names[sort]),
    say('Changes are saved immediately. Salary order groups like currencies, periods and tax bases.','Изменения сохраняются сразу. Зарплаты сгруппированы по валюте, периоду и налоговой базе.','Промените се запазват веднага. Заплатите са групирани по валута, период и данъчна основа.'),
    '/rank score 40 75'].join('\n'),{inline_keyboard:rows});
}
