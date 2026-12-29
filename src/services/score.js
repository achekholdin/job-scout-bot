import {phrase,any} from '../core.js';

export function score(job,p={}){
  const body=job.title+' '+(job.description||'');
  const gaps=(p.required||[]).filter(skill=>!phrase(body,skill));
  const avoid=(p.avoid||[]).filter(skill=>phrase(body,skill));
  const blocked=Boolean(gaps.length||avoid.length);
  const lines=[];
  if(gaps.length) lines.push('Required skills not found: '+gaps.join(', '));
  if(avoid.length) lines.push('Avoid: '+avoid.join(', '));
  let total=0,known=0,points=0;
  function add(name,weight,value){
    total+=weight;
    if(value!=null){known+=weight;points+=weight*Number(value);}
    lines.push(name+' · '+(value==null?'unknown':Math.round(weight*value)+'/'+weight));
  }
  if(p.profession) add('Title',25,phrase(job.title,p.profession));
  if(p.skills?.length) {
    const found=p.skills.filter(s=>phrase(body,s));
    add('Skills '+found.join(', '),25,job.description||found.length?found.length/p.skills.length:null);
  }
  if(p.location||p.regions?.length) add('Location',15,job.location?any(job.location,[p.location,...(p.regions||[])].filter(Boolean)):null);
  if(p.mode?.length) add('Format',10,job.mode&&job.mode!=='unknown'?any(job.mode,p.mode):null);
  if(p.level?.length) add('Level',10,job.level?any(job.level,p.level):null);
  if(p.languages?.length) add('Languages',5,job.description?any(job.description,p.languages):null);
  if(p.minimum||p.desired){
    const [amount,currency,period,kind]=(p.minimum||p.desired).split(' ');
    const s=job.salary;
    add('Salary',10,s?.currency===currency&&s.period===period&&s.kind===kind&&Number.isFinite(s.max)?s.max>=Number(amount):null);
  }
  const value=total?Math.round(points*100/total):null;
  const label=value===null?'':value+'% match · '+Math.round(known*100/total)+'% data';
  return {value,blocked,label,lines};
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
  const r=ui.store.config().rank||{};
  return ui.replies.send('Sort: '+(r.sort||'skills')+' · minimum '+(r.min||0)+'% · alerts '+(r.alert||0)+'%\n/rank score 40 75\nSort by score, skills, recent, published, company or salary. Set up /career first. Reset with /rank skills 0 0.');
}
