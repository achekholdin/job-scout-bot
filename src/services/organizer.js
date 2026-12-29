import {pay,countries,fitLabel,mode} from './listing.js';
import {score} from './score.js';
const key=(text,callback_data)=>({text,callback_data});
export function organize(ui,args){
  const {store}=ui;
  const [action,id,index]=args.split(' ');
  const {folders=[{name:'Favorites',ids:[]}],comparison=[],career,language}=store.config();
  const job=id&&store.getJob(id);
  const rows=[];
  let text='Folders · /folder create NAME';
  if(action==='create'){
    const name=args.slice(7).trim();
    if(!name||name.length>32||folders.length>=12||folders.some(f=>f.name===name)) throw Error('Choose a unique name up to 32 characters. Limit 12 folders.');
    folders.push({name,ids:[]});
    store.patch({folders});
  }
  if(action==='compare'&&job){
    const ids=comparison.includes(id)?comparison.filter(x=>x!==id):[...comparison,id].slice(-3);
    store.patch({comparison:ids});
    text=ids.map(x=>store.getJob(x)).filter(Boolean).map(j=>[
      j.title,j.company,fitLabel(score(j,career),language),j.location,mode(j,language),j.employmentType,
      countries(j,language),pay(j.salary,language)||'Salary unknown'
    ].filter(Boolean).join('\n')).join('\n\n')||'Comparison cleared.';
    rows.push([key('Return to job','job show '+id)]);
    for(const x of ids) rows.push([key('Remove '+store.getJob(x)?.title,'folder compare '+x)]);
  } else if(action==='delay'&&job){
    if(['2','24','72','0'].includes(index)){
      store.schedule(id,'later',+index?Date.now()+index*3600000:null,'Revisit job');
      text=+index?'Reminder saved. Notification settings apply.':'Reminder removed.';
    }else text='Remind me later';
    rows.push([2,24,72,0].map(n=>key(n?n+'h':'Clear','folder delay '+id+' '+n)),[key('Return to job','job show '+id)]);
  } else if(action==='list'&&folders[+id]){
    const f=folders[+id];
    text=f.name;
    for(const x of f.ids){
      const j=store.getJob(x);
      if(j) rows.push([key(j.title.slice(0,50),'job show '+x)]);
    }
    rows.push([key('Folders','folder')]);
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
  }
  rows.push([key('Main menu','menu')]);
  return ui.showControls(text,{inline_keyboard:rows});
}
