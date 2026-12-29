import {words} from './listing.js';
import {picker} from './calendar.js';
import {tr} from './i18n.js';
import {defaultSearch,norm,phrase} from '../core.js';

const button=(text,callback_data)=>({text,callback_data});
const home=()=>button('Main menu','menu');
const keyboard=(...rows)=>({inline_keyboard:rows});
const stages={sent:'Sent',review:'In review',interview:'Interview',offer:'Offer',rejected:'Rejected',archived:'Archived',screen:'Recruiter screening',technical:'Technical interview',assignment:'Test assignment',final:'Final interview',accepted:'Accepted',withdrawn:'Withdrawn',silent:'No response',declined:'Offer declined'};
const stamp=(time,zone)=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(time);
const size=5;
const pageOf=value=>/^\d{1,6}$/.test(value)&&Number(value)>0?Number(value):1;

export function tracker(ui,args) {
  const {store}=ui;
  const [id,action,value]=args.split(' ');
  const say=(...a)=>words(store.config().language,...a);
  if(id==='attention'){
    const page=pageOf(action),all=store.agenda();
    const rows=all.slice((page-1)*5,page*5).map(j=>[button((j.reminder==='pending'&&j.due<=Date.now()?'⏰ ':'7+ · ')+j.title.slice(0,48),'track '+j.id)]);
    if(page>1) rows.push([button('Previous page','track attention '+(page-1))]);
    if(page*5<all.length) rows.push([button('Next page','track attention '+(page+1))]);
    rows.push([button('Applications','track'),home()]);
    return ui.showControls(say('Overdue reminders and applications still marked sent after 7 days',
      'Просроченные напоминания и отклики без изменения статуса от 7 дней',
      'Просрочени напомняния и изпратени кандидатури без промяна от 7 дни'),keyboard(...rows),{trackBack:'track attention '+page});
  }
  if(!id) {
    const counts=store.applicationCounts();
    const total=Object.values(counts).reduce((a,b)=>a+b,0);
    const rows=Object.entries(stages).filter(([k])=>counts[k]).map(([key,title])=>button(title+' · '+(counts[key]||0),'track list '+key));
    const groups=[];
    const due=store.agenda().length;
    if(due) groups.push([button(say('Needs attention','Требуют внимания','Изискват внимание')+' · '+due,'track attention')]);
    for(let i=0;i<rows.length;i+=2) groups.push(rows.slice(i,i+2));
    return ui.showControls(total?'Applications · '+total:'No applications yet. Open a job and tap Mark applied after applying.',
      keyboard([button('All applications','track list all'),button('Calendar','calendar')],...groups,[button('Find jobs','find'),home()]));
  }
  if(id==='list') {
    if(action!=='all'&&!Object.hasOwn(stages,action)) throw Error('Unknown application status.');
    const page=pageOf(value);
    const jobs=store.applicationList(action,page);
    const rows=jobs.slice(0,size).map(j=>[button((j.company?j.company.slice(0,22)+' · ':'')+j.title.slice(0,38),'track '+j.id)]);
    const nav=[];
    if(page>1) nav.push(button('Previous page','track list '+action+' '+(page-1)));
    if(jobs.length>size) nav.push(button('Next page','track list '+action+' '+(page+1)));
    if(nav.length) rows.push(nav);
    const summary=jobs.slice(0,size).map(j=>stages[j.stage]+' · '+j.title).join('\n')||'No applications here yet.';
    return ui.showControls(summary,keyboard(...rows,[button('Applications','track'),home()]),{trackBack:'track '+args});
  }
  const job=store.getJob(id);
  if(!job||!store.application(id)) throw Error('Application not found. Open Applications to choose a job.');
  const track=(title,command='')=>button(title,'track '+id+' '+command);
  const back=ui.session.state?.trackBack||'track';
  const display=(text,rows)=>ui.showControls(text,keyboard(...rows),{trackBack:back});
  if(action==='meeting'){
    const screen=picker(store,id,value,track,display);
    if(screen) return screen;
  }
  if(action==='manage') return display(job.title,[[track('Start over','fresh')],[track('Back')]]);
  if(action==='fresh'){
    if(value!=='confirm') return display('Start over? This permanently clears the previous status history, note, contact and meeting.',[[track('Start new application','fresh confirm')],[track('Keep current application')]]);
    store.freshApplication(id);
  }
  if(action==='status') {
    if(!value) return display('Select the new status for '+job.title,
      [...Object.entries(stages).map(([k,label])=>[track(label,'status '+k)]),[track('Back'),home()]]);
    if(!Object.hasOwn(stages,value)) throw Error('Unknown application status.');
    store.updateApplication(id,{stage:value});
  }
  if(action==='note'||action==='contact') {
    const prompt=ui.replies.send('Reply with a '+(action==='note'?'note':'recruiter contact')+
      ' (up to 600 characters). Send - to clear or /cancel to go back. Saved in the bot database.',{force_reply:true});
    ui.session.save({trackBack:back,applicationInput:{id,field:action,messageId:prompt.message_id}});
    return;
  }
  if(action==='remind') {
    if(!value) return display('Choose a follow-up delay. Enable notifications to receive reminders. Quiet hours, pauses and weekday settings apply.',[
      [track('In 1 hour','remind 1'),track('In 1 day','remind 24')],[track('In 3 days','remind 72'),track('In 1 week','remind 168')],
      [track('Clear reminder','remind 0')],[track('Back'),home()]]);
    if(!['0','1','24','72','168'].includes(value)) throw Error('Choose a reminder time.');
    store.updateApplication(id,{due:Number(value)?Date.now()+Number(value)*3600000:null});
  }
  const item=store.application(id);
  const zone=store.config().timezone;
  const history=[{stage:'sent',at:item.appliedAt},...item.history].reverse();
  if(action==='history') {
    const page=pageOf(value),offset=(page-1)*10;
    const nav=[];
    if(page>1) nav.push(track('Newer','history '+(page-1)));
    if(offset+10<history.length) nav.push(track('Older','history '+(page+1)));
    return display(history.slice(offset,offset+10).map(h=>stamp(h.at,zone)+' · '+stages[h.stage]).join('\n')||'No history here.',
      [...(nav.length?[nav]:[]),[track('Back'),home()]]);
  }
  const event=store.meetings().find(e=>e.id===id);
  const lines=[job.title,job.company,event&&'📅 '+stamp(event.start,zone)+' · '+zone+' · '+event.minutes+' min',tr(store.config().language,stages[item.stage]) +say(' · marked applied ',' · отклик отмечен ',' · изпратено ')+stamp(item.appliedAt,zone),
    item.note&&'Note: '+item.note,item.contact&&'Contact: '+item.contact,
    item.due&&'Reminder: '+stamp(item.due,zone)+' · '+item.reminder,
    (event||item.reminder==='pending')&&(!store.deliveryEnabled||store.config().paused)&&'Notifications are off or paused. Enable them to receive your reminder.'];
  return display(lines.filter(Boolean).join('\n'),[
    [track('Schedule interview','meeting'),track('Settings','manage')],
    [track('Change status','status'),track('History','history')],
    [track('Edit note','note'),track('Edit contact','contact')],
    [track('Reminder','remind'),button('View job','job show '+id)],
    [button('Notifications','notifications'),button('Back',back),home()]]);
}

export function companies(ui,args) {
  const {store}=ui;
  const [what,id]=args.split(' ');
  let names=store.config().blockedCompanies||[];
  if(what==='block'||what==='confirm') {
    const name=store.getJob(id)?.company?.trim();
    if(!name) throw Error('Company unavailable.');
    if(what==='block') return ui.showControls('Exclude '+name+' from your searches and future alerts? Saved jobs and applications will stay available.',
      keyboard([button('Exclude company','companies confirm '+id)],[button('Cancel','job show '+id)]));
    if(!store.blockedCompanies().has(norm(name))) {
      if(names.length>=100) throw Error('You can exclude up to 100 companies. Restore one first.');
      names=[...names,name];
      store.patch({blockedCompanies:names});
    }
  } else if(what==='restore') {
    const name=decodeURIComponent(id);
    names=names.filter(company=>company!==name);
    store.patch({blockedCompanies:names});
  }
  const page=Math.min(pageOf(id),Math.ceil(names.length/size)||1);
  const rows=names.slice((page-1)*size,page*size).map(name=>[button('Restore '+name.slice(0,42),'companies restore '+encodeURIComponent(name))]);
  const nav=[];
  if(page>1) nav.push(button('Previous page','companies list '+(page-1)));
  if(names.length>page*size) nav.push(button('Next page','companies list '+(page+1)));
  if(nav.length) rows.push(nav);
  return ui.showControls('Excluded companies · '+names.length+'\n'+(names.length?'Choose a company to restore it.':'Use Exclude company on a job card.'),
    keyboard(...rows,[button('Find jobs','find'),home()]));
}

export function weekly(ui,args) {
  const {store}=ui;
  const data=store.weeklyStats();
  const [action,id,word]=args.split(' ');
  const ignored=store.config().ignoredSuggestions||[];
  const term=['Senior','Junior','Lead','Manager','Automation','Manual','Intern'].find(term=>
    !ignored.includes(term)&&data.titles.filter(title=>phrase(title,term)).length>=3);
  const rows=[];
  const lines=['📊 Your last 7 days','Jobs opened: '+data.viewed,
    'Saved: '+(data.saved||0),'Applications marked: '+(data.applied||0),
    'Moved to interview: '+data.interviews,'Hidden: '+(data.hidden||0),
    'Matches queued this week and delivered: '+data.notices];
  if(data.top) lines.push('Top search: '+data.top.name+' · '+data.top.n+' delivered');
  if(term&&word===term&&action==='dismiss') {
    store.patch({ignoredSuggestions:[...ignored,term]});
    lines.push('Suggestion dismissed.');
  } else if(term&&word===term&&action==='exclude') {
    const search=store.get('searches',id);
    if(!search) throw Error('Search no longer available.');
    if(!search.exclude.some(x=>norm(x)===norm(term))) {
      if(search.exclude.length>=30) throw Error('Remove an exclusion before adding another.');
      search.exclude.push(term);
      store.put('searches',search.id,search);
    }
    lines.push('Excluded '+term+' from '+search.name+'.');
    rows.push([button('Edit search','filter '+search.id)]);
  } else if(term) {
    lines.push('You hid at least three '+term+' jobs for a different role. Exclude this word from a search?');
    for(const search of store.all('searches')) {
      if(!search.exclude.some(x=>norm(x)===norm(term)))
        rows.push([button('Exclude from '+search.name.slice(0,38),'weekly exclude '+search.id+' '+term)]);
    }
    rows.push([button('Stop suggesting '+term,'weekly dismiss 0 '+term)]);
  } else lines.push('Tip: use New jobs to see matches you have not opened.');
  rows.push([button('New jobs','new'),button('Applications','track')],[home()]);
  return ui.showControls(lines.join('\n'),keyboard(...rows));
}

export function follow(ui,args){
  const {store}=ui;
  const [action,id]=args.split(' ');
  const searches=store.all('searches');
  if(['add','similar','info'].includes(action)){
    const job=store.getJob(id);
    const company=job?.company?.trim();
    if(!company) throw Error('Company unavailable.');
    const filter={...defaultSearch,company,keywords:[],name:company.slice(0,70)};
    if(action==='info'){
      const jobs=store.catalog(filter,1,Number.MAX_SAFE_INTEGER,'','match','find',true).jobs;
      const marked=state=>store.trackedJobs(state,1,-1).filter(j=>norm(j.company)===norm(company)).length;
      const rows=jobs.slice(0,8).map(j=>[button(store.getJob(j.id).title.slice(0,50),'job show '+j.id)]);
      return ui.showControls([company,'All matches: '+jobs.length,'Saved: '+marked('saved'),'Applications: '+marked('applied')].join('\n'),
        keyboard(...rows,[button('Follow company','follow add '+id),button('Back','job show '+id)]));
    }
    if(action==='similar'){
      const jobs=store.catalog({...filter,keywords:[job.title]},1,10,'','match').jobs.filter(j=>j.id!==id);
      return ui.showControls('Other listings with a similar title at '+company+' · '+jobs.length,
        keyboard(...jobs.map(j=>[button((j.location||j.title).slice(0,40),'job show '+j.id)]),[button('Back','job show '+id)]));
    }
    const existing=searches.find(s=>norm(s.company)===norm(company));
    if(!existing){
      if(searches.length>=20) throw Error('Limit: 20 searches');
      const searchId=store.add('searches',filter);
      searches.push({...filter,id:searchId});
    }
  }
  if(['on','off'].includes(action)) store.patch({watchChanges:action==='on'});
  const watch=store.config().watchChanges;
  const rows=searches.filter(s=>s.company).map(s=>[button(s.company.slice(0,40),'find '+s.id),button('Edit','filter '+s.id)]);
  rows.push([button(watch?'Stop saved job updates':'Notify on saved job changes','follow '+(watch?'off':'on'))],[home()]);
  return ui.showControls('Followed companies · '+(rows.length-2)+'\nEach company is a search. Edit filters or delete it in Searches.',keyboard(...rows));
}
