import {countries,pay,linkFor,mode,fitLabel,when,words,state,reasonText} from './listing.js';
import {tr} from './i18n.js';
import {languageSummary} from './languages.js';
import {score} from './score.js';
import {evaluate} from '../core.js';
import {sections,clip,evidence,changes} from './evidence.js';
import {temporary} from './quick.js';
const key=(text,callback_data)=>({text,callback_data});
const lines=items=>items.filter(Boolean).join('\n');
export function card(ui,job,page,action,notice,searchId){
  const {store}=ui,id=job.id,config=store.config(),lang=config.language;
  const say=(...args)=>words(lang,...args);
  const marks=store.marks(id);
  const applied=marks.includes('applied'),hidden=marks.includes('hidden'),saved=marks.includes('saved');
  const fit=score(job,config.career);
  const open=job.active!==false;
  const proof=evidence(job,config,fit);
  const blocks=sections(job.description,lang);
  const button=(text,cmd)=>key(text,'job '+cmd+' '+id);
  const back=button('View job','show');
  const show=(text,rows)=>{
    const result=ui.showControls(text,{inline_keyboard:rows},{browse:page});
    // Descriptions, employer names and the candidate's text must survive localization unchanged.
    ui.replies.items.at(-1).verbatim=true;
    return result;
  };
  const title='🔎 '+job.title;
  const employer=[job.company,job.location,mode(job,lang)].filter(Boolean).join(' · ');
  const country=[proof.access,(!proof.access||job.remoteCountries?.length)&&countries(job,lang)].filter(Boolean).join('\n');
  const salary=pay(job.salary,lang)||say('Salary not listed','Зарплата не указана','Заплата не е посочена');
  const sources=[...new Set([job.credit,job.source].filter(Boolean))];
  const source=[...sources.filter(name=>name!==job.company||name===job.credit),
    job.lastSeenAt&&say('Last seen ','Проверено ','Проверено ')+when(job.lastSeenAt,config)].filter(Boolean).join(' · ');
  const zones=job.timezoneRestrictions?.length?'UTC · '+job.timezoneRestrictions.join(', '):'';
  const heading=lines([title,employer,country,zones,salary]);
  const index=page?.ids.indexOf(id);
  const move=(label,step)=>key(label,'job show '+page.ids[index+step]);
  const more=button(say('More','Ещё','Още'),'more');
  const why=button(say('Why this match?','Почему подходит?','Защо съвпада?'),'why');
  const history=key('Manage application','track '+id);
  if(action==='tools') return show(title,[
    [key('Analyze fit','coach analyze '+id),key('Prepare interview','coach practice '+id)],
    [why,key('Check availability','availability '+id)],[more,back]]);
  if(action==='employer') return show(employer,[
    [key('Company','follow info '+id),key('Follow company','follow add '+id)],
    [key('Similar jobs','follow similar '+id)],[more,back]]);
  if(action==='more'||action==='hidden'){
    const rows=[
      [key('Folders','folder edit '+id),key('Compare','folder compare '+id),key('Later','folder delay '+id)],
      [key('CV tools','cv job '+id),button(say('Fit and preparation','Оценка и подготовка','Оценка и подготовка'),'tools')]];
    if(job.company) rows.push([button('Company','employer')]);
    if(applied) rows.push([history,button('✓ Undo applied','unapply')]);
    if(page&&page.mode!=='quick'&&index<page.ids.length-1&&open) rows.push(['saved','hidden','applied'].map((a,i)=>key(['Save & next','Hide & next','Applied & next'][i],'job next '+id+' '+a)));
    if(hidden) rows.push(['role','country','mode'].map((v,i)=>key(['Different role','Country','Work setup'][i],'feedback '+v+' '+id)));
    rows.push([button(hidden?'Undo hide':'Not interested',hidden?'unhide':'hidden'),...(job.company?[key('Exclude company','companies block '+id)]:[])],[back,key('Main menu','menu')]);
    return show(lines([title,tr(lang,notice)]),rows);
  }
  if(action==='why'){
    const search=store.get('searches',page?.searchId||0);
    const evaluation=search&&evaluate(job,{...temporary(search,page?.filters),enabled:true});
    return show(lines([heading,clip(languageSummary(job,lang,true),650),proof.detail,search?.name,evaluation&&reasonText(evaluation.reasons,lang)]),[[key('My profile','career')],[back]]);
  }
  if(action==='details'||action.startsWith('full')){
    const num=Number(action.slice(4))||0;
    const desc=job.description||'';
    const rows=[];
    if(num>0) {
      const nav=[];
      if(num>1) nav.push(button('Previous page','full'+(num-1)));
      if(Array.from(desc).length>num*1650) nav.push(button('Next page','full'+(num+1)));
      if(nav.length) rows.push(nav);
      if(store.role==='owner'&&config.ai) rows.push([key(say('Translate page','Перевести страницу','Преведи страницата'),'coach translate '+id+' '+num)]);
      return show(lines([title,Array.from(desc).slice((num-1)*1650,num*1650).join('')]),[...rows,[back]]);
    }
    if(desc.length>650||blocks.length||(desc&&config.ai&&store.role==='owner')) rows.push([button(say('Full description','Полное описание','Цялото описание'),'full1')]);
    const otherSources=job.listedBy?.filter(name=>name!==job.company&&!sources.includes(name)).join(', ');
    const summary=blocks.length?blocks.map(b=>b.label+'\n'+clip(b.body,245)).join('\n\n'):clip(desc,650);
    return show([lines([heading,clip(languageSummary(job,lang),220),job.level,job.employmentType,source,
      clip(otherSources,160),clip(changes(job.changes,lang),400)]),summary,
      tr(lang,'Mark applied records your application here. It does not send a résumé.')].filter(Boolean).join('\n\n'),[...rows,[why,more],[back]]);
  }
  const link=linkFor(job);
  const rows=[];
  if(open) rows.push([link?{text:'Open job',url:link}:button('Original link','link')]);
  const save=button(saved?'✓ Unsave':'Save',saved?'unsave':'saved');
  rows.push([save,...(applied?[history]:open?[button('Mark applied','applied')]:[key('Similar jobs','follow similar '+id)])]);
  rows.push([button(say('Details','Подробнее','Подробности'),'details'),more]);
  if(page?.mode==='quick'&&open){
    rows.splice(1,1,['saved','hidden','applied'].map((a,i)=>key(['Save & next','Hide & next','Applied & next'][i],'job next '+id+' '+a)));
  }
  if(page?.undo) rows.push([key(say('Undo last action','Отменить действие','Отмени действието'),'results undo')]);
  const nav=[];
  if(page&&index>0) nav.push(move('Previous job',-1));
  nav.push(key(page?'Back to results':'Find jobs',page?.back||'find'));
  if(page&&index<page.ids.length-1) nav.push(move('Next job',1));
  rows.push(nav);
  const search=store.get('searches',searchId||page?.searchId||0);
  const review=search&&evaluate(job,{...temporary(search,page?.filters),enabled:true});
  const prefs=config.display||{};
  const compact=prefs.density==='compact'||page?.mode==='quick';
  const detailed=prefs.density==='detailed'&&!compact;
  const limit=detailed?440:145;
  const missing=config.career?.skills?.filter(s=>!proof.found.includes(s)).slice(0,3);
  const text=lines([title,!open&&'🔴 '+state(job,lang),
    [job.company,job.location,prefs.mode!==false&&mode(job,lang)].filter(Boolean).join(' · '),
    country,zones,prefs.pay!==false&&salary,clip(languageSummary(job,lang),compact?75:220),
    review?.kind==='incomplete'&&clip(reasonText(review.reasons,lang),200),
    open&&prefs.score!==false&&fitLabel(fit,lang),
    !compact&&[job.level,job.employmentType].filter(Boolean).join(' · '),
    prefs.skills!==false&&proof.found.length>0&&'✓ '+proof.found.slice(0,5).join(' · '),
    !compact&&prefs.skills!==false&&missing?.length>0&&say('Not mentioned · ','Не указаны · ','Не са посочени · ')+missing.join(' · '),
    !compact&&clip(blocks[0]?.body||job.description,limit),
    detailed&&clip(changes(job.changes,lang),350),
    [open&&state(job,lang),(job.credit||prefs.source!==false)&&source].filter(Boolean).join(' · '),
    prefs.date!==false&&when(job.publishedAt,config)&&tr(lang,'Published')+' · '+when(job.publishedAt,config),
    [saved&&'★',applied&&'📨',hidden&&tr(lang,'Hidden'),page&&((index+1)+' / '+page.ids.length)].filter(Boolean).join(' · '),
    tr(lang,notice),action==='applied'&&tr(lang,'Mark applied records your application here. It does not send a résumé.')]);
  return show(text,rows);
}
