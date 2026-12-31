import {linkFor,mode,words,reasonText} from './listing.js';
import {tr} from './i18n.js';
import {languageSummary} from './languages.js';
import {vacancyView} from './vacancy-view.js';
import {evaluate} from '../core.js';
import {clip} from './evidence.js';
import {temporary} from './quick.js';
const key=(text,callback_data)=>({text,callback_data});
const lines=items=>items.filter(Boolean).join('\n');
export function card(ui,job,page,action,notice,searchId){
  const {store}=ui,id=job.id,config=store.config(),lang=config.language;
  const say=(...args)=>words(lang,...args);
  const marks=store.marks(id);
  const applied=marks.includes('applied'),hidden=marks.includes('hidden'),saved=marks.includes('saved');
  const search=store.get('searches',searchId||page?.searchId||0);
  const view=vacancyView(job,config,search);
  const {open,title,proof,closedStatus}=view;
  const button=(text,cmd)=>key(text,'job '+cmd+' '+id);
  const back=button('View job','show');
  const show=(text,rows)=>{
    const result=ui.showControls(text,{inline_keyboard:rows},{browse:page});
    // Descriptions, employer names and the candidate's text must survive localization unchanged.
    ui.replies.items.at(-1).verbatim=true;
    return result;
  };
  const employer=[job.company,job.location,mode(job,lang)].filter(Boolean).join(' · ');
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
    const evaluation=search&&evaluate(job,{...temporary(search,page?.filters),enabled:true});
    return show(lines([view.fullHeading,closedStatus,clip(languageSummary(job,lang,true),650),proof.detail,search?.name,evaluation&&reasonText(evaluation.reasons,lang)]),[[key('My profile','career')],[back]]);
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
      return show(lines([title,closedStatus,Array.from(desc).slice((num-1)*1650,num*1650).join('')]),[...rows,[back]]);
    }
    if(desc) rows.push([button(say('Full description','Полное описание','Цялото описание'),'full1')]);
    if(open) rows.push([job.url?.startsWith('https://')&&job.url.length<=1024?
      {text:'Open job',url:job.url}:button('Original link','link')]);
    return show(view.details(),[...rows,[why,more],[back]]);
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
  const review=search&&evaluate(job,{...temporary(search,page?.filters),enabled:true});
  const compact=config.display?.density==='compact'||page?.mode==='quick';
  const text=lines([view.summary(compact,review?.kind==='incomplete'&&reasonText(review.reasons,lang)),
    [saved&&'★',applied&&'📨',hidden&&tr(lang,'Hidden'),page&&((index+1)+' / '+page.ids.length)].filter(Boolean).join(' · '),
    tr(lang,notice),action==='applied'&&tr(lang,'Mark applied records your application here. It does not send a résumé.')]);
  return show(text,rows);
}
