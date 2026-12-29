import {tr} from './i18n.js';
import {freshness} from './freshness.js';

export function words(lang,en,ru,bg){
  return lang==='ru'?ru:lang==='bg'?bg:en;
}
export function pay(s,lang='en'){
  const min=Number.isFinite(s?.min), max=Number.isFinite(s?.max);
  if(!min&&!max) return '';
  const n=amount=>new Intl.NumberFormat(lang,{maximumFractionDigits:2}).format(amount);
  const value=min&&max?(s.min===s.max?n(s.min):n(s.min)+'–'+n(s.max)):
    min?words(lang,'from ','от ','от ')+n(s.min):words(lang,'up to ','до ','до ')+n(s.max);
  const period={year:words(lang,'year','год','година'),month:words(lang,'month','месяц','месец'),hour:words(lang,'hour','час','час')}[s.period];
  const kind={net:words(lang,'net','на руки','нето'),gross:words(lang,'gross','до налогов','бруто')}[s.kind];
  return [value,s.currency,period&&'/ '+period,kind&&'('+kind+')'].filter(Boolean).join(' ');
}
export function linkFor(j,limit=1024){
  return [j.applyUrl,j.url].find(url=>url?.startsWith('https://')&&url.length<=limit);
}
export function countries(j,lang='en'){
  if(j.remoteCountries?.length){
    const names=new Intl.DisplayNames(lang,{type:'region'});
    const labels=j.remoteCountries.map(c=>lang!=='en'&&/^[A-Z]{2}$/.test(c)?names.of(c):c);
    return words(lang,'Remote from: ','Удалённо из стран: ','Дистанционно от: ')+labels.join(', ').slice(0,200);
  }
  return j.mode==='remote'?words(lang,'Eligible countries unknown','Страны удалённой работы не указаны','Няма данни за разрешените държави'):'';
}
export const mode=(j,lang)=>tr(lang,{remote:'Remote',hybrid:'Hybrid',onsite:'On-site'}[j.mode]||'');
export const state=(j,lang)=>tr(lang,freshness(j));
export function when(value,config){
  const time=typeof value==='number'?value:Date.parse(value);
  return Number.isFinite(time)?new Intl.DateTimeFormat(config.language||'en-GB',{dateStyle:'medium',timeZone:config.timezone||'UTC'}).format(time):'';
}
export function fitLabel(fit,lang){
  if(!fit.label) return '';
  return fit.label.replace('% match',words(lang,'% match','% совпадения','% съвпадение')).replace('% data',words(lang,'% data','% данных','% данни'));
}
