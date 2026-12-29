import {pay,countries,fitLabel,mode,words,state} from './listing.js';
import {score} from './score.js';
const key=(text,callback_data)=>({text,callback_data});
export function organize(ui,args){
  const {store}=ui;
  const [action,id,index]=args.split(' ');
  const {folders=[{name:'Favorites',ids:[]}],comparison=[],career,language}=store.config();
  const job=id&&store.getJob(id);
  const say=(...args)=>words(language,...args);
  const rows=[];
  if(action==='cleanup'){
    const closed=store.trackedIds('saved').filter(x=>store.getJob(x)?.active===false);
    const approved=ui.session.state?.cleanup;
    if(id==='confirm'&&approved){
      const ids=new Set(approved);
      for(const x of closed) if(ids.has(x)) store.setJobAction(x,'unsave');
      return ui.replies.send(say('Saved list updated.','Список обновлён.','Списъкът е обновен.')+' /saved');
    }
    return ui.showControls(say('Remove closed jobs from Saved? Folders and applications stay.',
      'Убрать закрытые из сохранённых? Папки и отклики останутся.','Премахване на затворените от запазени? Папките и кандидатурите остават.')+' · '+closed.length,
      {inline_keyboard:[[key('Confirm deletion','folder cleanup confirm'),key('Cancel','saved')]]},{cleanup:closed});
  }
  if(action==='rename'||action==='delete'){
    const f=folders[Number(id)-1];
    if(!f) throw Error('Open /folder to select a folder.');
    if(action==='rename'){
      const name=args.split(' ').slice(2).join(' ').trim();
      if(!name||name.length>32||folders.some(v=>v.name===name)) throw Error('Choose a unique name, 1–32 characters.');
      f.name=name;
    }else if(index==='confirm'&&ui.session.state?.deleteFolder===f.name) folders.splice(+id-1,1);
    else return ui.showControls(f.name+' · '+say('Delete folder? Saved jobs stay.','Удалить папку? Сохранённые вакансии останутся.','Изтриване на папка? Обявите остават.'),
      {inline_keyboard:[[key('Confirm deletion','folder delete '+id+' confirm'),key('Cancel','folder')]]},{deleteFolder:f.name});
    store.patch({folders});
    return organize(ui,'');
  }
  let text='Folders · /folder create NAME';
  if(action==='create'){
    const name=args.slice(7).trim();
    if(!name||name.length>32||folders.length>=12||folders.some(f=>f.name===name)) throw Error('Choose a unique name up to 32 characters. Limit 12 folders.');
    folders.push({name,ids:[]});
    store.patch({folders});
  }
  if(['compare','comparison','clearComparison'].includes(action)){
    const ids=action==='clearComparison'?[]:action!=='compare'||!job?comparison:
      comparison.includes(id)?comparison.filter(x=>x!==id):[...comparison,id].slice(-3);
    store.patch({comparison:ids});
    const jobs=ids.map(x=>store.getJob(x)).filter(Boolean);
    const blocks=[
      [say('Position','Должность','Позиция'),j=>[j.title,j.company].filter(Boolean).join(' · ')],
      [say('Fit','Совпадение','Съвпадение'),j=>fitLabel(score(j,career),language)],
      [say('Salary','Зарплата','Заплата'),j=>pay(j.salary,language)],
      [say('Location','География','Местоположение'),j=>[j.location,countries(j,language)].filter(Boolean).join(' · ')],
      [say('Work setup','Формат','Формат'),j=>[mode(j,language),j.employmentType].filter(Boolean).join(' · ')],
      [say('Status','Статус','Статус'),j=>state(j,language)]
    ];
    text=jobs.length?blocks.map(([name,value])=>[name,...jobs.map((j,i)=>(i+1)+'. '+(value(j)||'—').slice(0,175))].join('\n')).join('\n\n'):say('Comparison empty','Сравнение пусто','Няма обяви за сравнение');
    if(job) rows.push([key('Return to job','job show '+id)]);
    jobs.forEach((j,i)=>rows.push([key('№ '+(i+1)+' · '+j.title.slice(0,25),'job show '+j.id),key(say('Remove','Убрать','Премахни'),'folder compare '+j.id)]));
    if(jobs.length) rows.push([key('Clear','folder clearComparison')]);
  } else if(action==='delay'&&job){
    if(['2','24','72','0'].includes(index)){
      store.schedule(id,'later',+index?Date.now()+index*3600000:null,'Revisit job');
      text=+index?'Reminder saved. Notification settings apply.':'Reminder removed.';
    }else text='Remind me later';
    if(index!=='0'&&(!store.deliveryEnabled||store.config().paused)){
      text+='\n⚠ '+say('Notifications are off. Enable to receive reminders.','Уведомления выключены. Включите их для доставки напоминания.','Известията са изключени. Включете ги за напомняния.');
      rows.push([key('Notifications','notifications')]);
    }
    rows.push([2,24,72,0].map(n=>key(n?n+'h':'Clear','folder delay '+id+' '+n)),[key('Return to job','job show '+id)]);
  } else if(action==='list'&&folders[+id]){
    const f=folders[+id];
    text=f.name+' · /folder rename '+(+id+1)+' NAME';
    for(const x of f.ids){
      const j=store.getJob(x);
      if(j) rows.push([key(j.title.slice(0,50),'job show '+x)]);
    }
    rows.push([key(say('Delete folder','Удалить папку','Изтрий папката'),'folder delete '+(+id+1)),key('Folders','folder')]);
  } else {
    if(action==='toggle'&&job&&folders[+index]){
      const f=folders[+index];
      if(f.ids.includes(id)) f.ids=f.ids.filter(x=>x!==id);
      else {
        if(f.ids.length>=40) throw Error('Folder full (40 jobs).');
        f.ids.push(id);
        store.setJobAction(id,'saved');
      }
      store.patch({folders});
    }
    folders.forEach((f,i)=>rows.push([key((job&&f.ids.includes(id)?'✓ ':'')+f.name+' · '+f.ids.length,job?'folder toggle '+id+' '+i:'folder list '+i)]));
    if(job) rows.push([key('Return to job','job show '+id)]);
    else rows.push([key('Compare','folder comparison'),key('Saved jobs','saved')]);
  }
  rows.push([key('Main menu','menu')]);
  return ui.showControls(text,{inline_keyboard:rows});
}
