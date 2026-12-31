import {phrase,remoteEligibility,norm} from '../core.js';
import {words,countries,mode,pay,when} from './listing.js';
import {freshness} from './freshness.js';
import {languageEvidence} from './languages.js';
import {score} from './score.js';
import {clip,descriptionSections,changes,evidence} from './evidence.js';
import {tr} from './i18n.js';
import {knownSkills} from './skills.js';

const lines=items=>items.filter(Boolean).join('\n');
const groups=items=>items.filter(Boolean).join('\n\n');
const regionNames=new Map();
const relativeFormats=new Map();
function relative(value,config,now){
  const time=typeof value==='number'?value:Date.parse(value);
  if(!Number.isFinite(time)) return '';
  const lang=config.language||'en';
  const elapsed=now-time;
  if(elapsed<0||elapsed>=30*86400000) return when(value,config);
  if(elapsed<60000) return words(lang,'just now','только что','току-що');
  const [unit,span]=elapsed<3600000?['minute',60000]:elapsed<86400000?['hour',3600000]:['day',86400000];
  if(!relativeFormats.has(lang)) relativeFormats.set(lang,new Intl.RelativeTimeFormat(lang));
  return relativeFormats.get(lang).format(-Math.floor(elapsed/span),unit);
}

export function countryHint(job,country,lang='en'){
  if(!country || !/^[A-Z]{2}$/.test(country) || (job.mode!=='remote'&&!job.remoteCountries?.length)) return '';
  if(!regionNames.has(lang)) regionNames.set(lang,new Intl.DisplayNames(lang,{type:'region'}));
  const name=regionNames.get(lang).of(country);
  const flag=Array.from(country,c=>String.fromCodePoint(127397+c.charCodeAt(0))).join('');
  const allowed=remoteEligibility(job,country);
  const ru=country==='BG'?'из Болгарии':'из страны «'+name+'»';
  const message=allowed===true?
    words(lang,'Remote from '+name+' confirmed','Удалённая работа '+ru+' разрешена','Дистанционната работа от '+name+' е разрешена'):
    allowed===false?
    words(lang,'Remote from '+name+' restricted','Есть ограничение на работу '+ru,'Има ограничение за работа от '+name):
    words(lang,'Check eligibility from '+name,'Работа '+ru+' требует уточнения','Проверете възможността за работа от '+name);
  return flag+' '+message;
}

export function locationText(job){
  const location=job.location?.trim()||'';
  if(job.mode==='remote'&&/^(fully |100% )?remote$/i.test(location)) return '';
  if(job.mode==='hybrid'&&/^hybrid$/i.test(location)) return '';
  if(job.mode==='onsite'&&/^on[- ]?site$/i.test(location)) return '';
  return location;
}

const languageNames={EN:'English',RU:'Russian',BG:'Bulgarian',DE:'German',ES:'Spanish',FR:'French',PL:'Polish',UA:'Ukrainian'};
function languages(items,lang){
  return lines(['required','team','optional'].map(kind=>{
    const sameKind=items.filter(v=>v.kind===kind);
    const labels=sameKind.filter(v=>v.keys.length>1||v.byLanguage[v.keys[0]]||
      !sameKind.some(other=>other!==v&&!other.alternative&&other.keys.includes(v.keys[0])))
      .map(v=>v.label.replace(/\b[A-Z]{2}\b/g,key=>languageNames[key]||key));
    if(!labels.length) return '';
    const prefix=kind==='required'?'':kind==='team'?words(lang,'Team','Язык команды','Език на екипа')+' · ':
      words(lang,'Optional','Желательно','Предимство')+' · ';
    return '🗣 '+prefix+labels.slice(0,3).join(', ');
  }));
}

function employment(job){
  const raw=[job.employmentType].flat().filter(Boolean).join(' · ').replaceAll('_',' ');
  const result=raw.replace(/full[ -]?time/gi,'Full-time').replace(/part[ -]?time/gi,'Part-time');
  const b2b=/\b(?:B2B (?:contract|agreement)|contract(?: type)?\s*[:–-]\s*B2B)\b/i.test(job.description||'');
  return [b2b&&!/\bB2B\b/i.test(result)&&'B2B',result].filter(Boolean).join(' · ');
}

export function statusLine(job,lang,now=Date.now()){
  const key=freshness(job,now);
  const icon={Active:'🟢',Reopened:'🟢',Closed:'🔴',Unverified:'⚪','Possibly expired':'🟠'}[key];
  return icon+' '+tr(lang,key);
}

// Count populated listing fields independently of the user's match score.
function completeness(job,location,salary,contract,language,published){
  const fields=[job.company,location||job.remoteCountries?.length||job.worldwide,
    job.mode&&job.mode!=='unknown',salary,contract,job.level,job.description?.trim(),
    language,published,job.url];
  return Math.round(100*fields.filter(Boolean).length/fields.length);
}

export function vacancyView(job,config={},search,now=Date.now()){
  const lang=config.language||'en', prefs=config.display||{};
  const say=(...a)=>words(lang,...a);
  const title='🔎 '+job.title;
  const country=config.career?.country||search?.remoteFrom;
  const location=locationText(job);
  const access=countryHint(job,country,lang);
  const areas=job.remoteCountries?.length||(!access&&!job.worldwide)?countries(job,lang):'';
  const worldwide=job.worldwide&& !location?say('Worldwide','Весь мир','Цял свят'):'';
  const work=mode(job,lang);
  const onsite=job.mode==='onsite';
  const region=areas&&location===job.remoteCountries?.join('; ')?'':location;
  const employer=lines([job.company&&'🏢 '+job.company,(region||worldwide)&&'🌍 '+(region||worldwide)]);
  const setup=lines([work&&(onsite?'🏢 ':job.mode==='hybrid'?'🔀 ':'🏠 ')+work,access,areas&&'🌐 '+areas,
    job.timezoneRestrictions?.length&&'🕒 UTC · '+clip(job.timezoneRestrictions.join(', '),110)]);
  const salary=pay(job.salary,lang);
  const amount=salary&& !job.salary.period?salary+' · '+say('period unknown','период не указан','неизвестен период'):salary;
  const salaryLine='💰 '+(amount||say('Salary not listed','Зарплата не указана','Заплата не е посочена'));
  const contract=employment(job);
  const description=job.description||'';
  const language=languages(languageEvidence(job),lang);
  const terms=lines([contract&&'📄 '+clip(contract,110),clip(language,200)]);
  const published=relative(job.publishedAt,config,now);
  const checked=relative(job.lastSeenAt,config,now);
  const activity=statusLine(job,lang,now);
  const dates=lines([published&&'📅 '+say('Published ','Опубликована ','Публикувана ')+published,
    checked&&'🔄 '+say('Last seen ','Проверена ','Проверена ')+checked]);
  const seen=new Set([norm(job.company)]);
  const sources=[job.credit,job.source,...(job.listedBy||[])].filter((s,i)=>{
    if(!s||(i>0&&seen.has(norm(s)))) return false;
    seen.add(norm(s));
    return true;
  });
  const source=sources.length?'🔗 '+clip(sources.join(' · '),180):'';
  const fit=score(job,config.career);
  const proof=evidence(job,config,fit);
  const percent=completeness(job,location,salary,contract,language,published);
  const match=fit.label?'🎯 '+say('Match','Совпадение','Съвпадение')+': '+fit.value+'%':'';
  const completenessLine='📊 '+say('Data completeness','Полнота данных','Пълнота на данните')+': '+percent+'%';
  let parsed;
  const changesText=clip(changes(job.changes,lang),300);
  const fullHeading=groups([title,lines([employer,setup]),lines([salaryLine,terms])]);
  const open=job.active!==false&&!(job.expiresAt<=now);
  const closedStatus=open?'':activity;

  function summary(compact=false,reason=''){
    const detailed=prefs.density==='detailed'&&!compact;
    const matched=proof.found.slice(0,6);
    const missing=proof.missing.slice(0,4);
    const stack=!matched.length&&!missing.length&&prefs.skills!==false?
      knownSkills.filter(s=>phrase(job.title+' '+description,s)).slice(0,6):[];
    const skills=lines([matched.length&&'✅ '+matched.join(' · '),
      !compact&&description&&missing.length&&'⚠️ '+say('Not mentioned','Не указано','Не са посочени')+': '+missing.join(' · '),
      stack.length&&'🛠 '+stack.join(' · ')]);
    let preview;
    if(detailed){
      parsed??=descriptionSections(description,lang);
      preview=parsed.blocks.find(b=>['Responsibilities','Requirements','About the role'].includes(b.kind))?.body||parsed.intro;
    }
    return groups([title,lines([employer,prefs.mode!==false&&setup]),
      lines([prefs.pay!==false&&salaryLine,terms]),reason&&'ℹ️ '+clip(reason,200),
      prefs.score!==false&&lines([open&&match,!compact&&completenessLine]),
      prefs.skills!==false&&skills,detailed&&clip(preview,400),detailed&&changesText,
      lines([activity,prefs.date!==false&&dates,(job.credit||prefs.source!==false)&&source])]);
  }

  function details(){
    const {intro,blocks}=parsed??=descriptionSections(description,lang);
    const icons={'About the role':'📌',Requirements:'✅',Responsibilities:'🛠','Nice to have':'➕',Benefits:'🎁','Hiring process':'👥'};
    const about=blocks.find(b=>b.kind==='About the role');
    const sections=blocks.filter(b=>b!==about);
    const lead=about?.body||intro;
    const content=description?groups([
      lead&&(about?'📌 '+about.label+'\n':'')+clip(lead,sections.length?300:650),
      ...sections.map(b=>icons[b.kind]+' '+b.label+'\n'+clip(b.body,240))
    ]):'ℹ️ '+say('No description from the source.','Источник не передал описание.','Източникът не предоставя описание.');
    const footer=lines([activity,dates,source,changesText]);
    const head=lines([fullHeading,job.level&&!job.title.toLowerCase().includes(job.level.toLowerCase())&&job.level]);
    const note=open?tr(lang,'Mark applied records your application here. It does not send a résumé.'):'';
    return groups([head,clip(content,3900-head.length-footer.length-note.length),footer,note]);
  }
  return {summary,details,proof,fullHeading,closedStatus,open,title,match,completenessLine};
}
