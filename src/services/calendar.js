import {words} from './listing.js';
const stamp=ms=>new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z/,'Z');
function escaped(text){
  return text.replace(/\\/g,'\\\\').replace(/[\r\n]+/g,'\\n').replace(/[,;]/g,'\\$&');
}
function fold(line){
  let out='',length=0;
  for(const char of line){
    const n=Buffer.byteLength(char);
    if(length+n>74){out+='\r\n ';length=1;}
    out+=char;length+=n;
  }
  return out;
}
export function ics(events){
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Job Scout//Interviews//EN',
    ...events.flatMap(e=>['BEGIN:VEVENT','UID:'+e.id+'-'+e.start+'@jobscout','DTSTAMP:'+stamp(Date.now()),
      'DTSTART:'+stamp(e.start),'DTEND:'+stamp(e.start+e.minutes*60000),
      'SUMMARY:'+escaped(e.title),'DESCRIPTION:'+escaped(e.details),'END:VEVENT']),
    'END:VCALENDAR',''].map(fold).join('\r\n');
}
export function calendar(ui,args){
  const {store}=ui;
  const [action,id,date,duration,...details]=args.split(/\s+/);
  const zone=store.config().timezone;
  const example='/calendar add JOB_ID 2027-01-21T14:00+02:00 60 Technical interview';
  if(action==='auto'){
    if(!['on','off'].includes(id)) throw Error('Use /calendar auto on or off');
    store.patch({autoFollow:id==='on'});
  }else if(action==='add'||action==='cancel'){
    if(!store.application(id)) throw Error('Choose an application in /track.');
    if(action==='cancel') store.meeting(id,null);
    else {
      const start=Date.parse(date);
      if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(Z|[+-]\d\d:\d\d)$/.test(date)||!(start>Date.now())||
        new Date(date.slice(0,16)+'Z').toISOString().slice(0,16)!==date.slice(0,16)||
        !Number.isInteger(+duration)||duration<1||duration>480||details.join(' ').length>450) throw Error(example);
      store.meeting(id,{start,minutes:+duration,details:details.join(' ')});
    }
  }else if(action&&action!=='export'&&action!=='page') throw Error(example);
  const events=store.meetings();
  if(action==='export'&&events.length) return ui.replies.document('interviews.ics',ics(events),'text/calendar');
  const fmt=new Intl.DateTimeFormat(store.config().language||'en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'});
  const say=(...a)=>words(store.config().language,...a);
  const page=action==='page'?Math.max(1,+id||1):1;
  const visible=events.slice((page-1)*5,page*5);
  const lines=visible.map(e=>fmt.format(e.start)+' · '+e.minutes+' min · '+e.title.slice(0,120)+'\n'+e.details);
  const off=events.length&&(!store.deliveryEnabled||store.config().paused);
  const text=[say('Calendar','Календарь','Календар')+' · '+zone,lines.join('\n\n')||'No upcoming interviews.',
    say('Auto follow-up','Автонапоминания','Автоматични напомняния')+' · '+(store.config().autoFollow?'✓':'—'),off&&say('Notifications are off or paused.','Уведомления выключены или приостановлены.','Известията са изключени или спрени.')].filter(Boolean).join('\n\n');
  if(!ui.showControls) return ui.replies.send(text);
  const key=(text,callback_data)=>({text,callback_data});
  const rows=visible.map(e=>[key(fmt.format(e.start)+' · '+e.title.slice(0,28),'track '+e.id)]);
  if(page>1) rows.push([key('Previous page','calendar page '+(page-1))]);
  if(events.length>page*5) rows.push([key('Next page','calendar page '+(page+1))]);
  if(off) rows.push([key('Notifications','notifications')]);
  if(events.length) rows.push([key('ICS ↓','calendar export')]);
  rows.push([key(say('Toggle auto follow-up','Переключить автонапоминания','Промени напомнянията'),'calendar auto '+(store.config().autoFollow?'off':'on'))],
    [key('Applications','track'),key('Main menu','menu')]);
  return ui.showControls(text,{inline_keyboard:rows});
}

// Resolve a local wall time with the offsets either side of a possible DST change.
export function localTime(date,hour,zone){
  const wanted=Date.parse(date+'T'+hour+':00Z');
  const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'short',hourCycle:'h23'});
  const wall=t=>Date.parse(fmt.format(t).replace(' ','T')+':00Z');
  const times=new Set();
  for(const delta of [-86400000,0,86400000]){
    const anchor=wanted+delta;
    const candidate=wanted+anchor-wall(anchor);
    if(wall(candidate)===wanted) times.add(candidate);
  }
  return times.size===1?[...times][0]:null;
}

export function picker(store,id,value,track,display){
  const {timezone,language}=store.config();
  const say=(...a)=>words(language,...a);
  const [date,hour,duration,confirm]=(value||'').split('_');
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,dateStyle:'short'}).format(Date.now());
  const rows=[];
  const add=buttons=>{for(let i=0;i<buttons.length;i+=3) rows.push(buttons.slice(i,i+3));};
  const label=say('Interview','Собеседование','Интервю')+' · '+timezone;
  if(date==='remove'){
    if(hour==='yes'){store.meeting(id,null);return;}
    return display(label,[[track('Confirm deletion','meeting remove_yes'),track('Back')]]);
  }
  if(!date||date.startsWith('p')){
    const offset=Number(date?.slice(1)||0);
    add(Array.from({length:9},(_,i)=>{
      const day=new Date(Date.parse(today)+(i+offset)*86400000);
      return track(day.toLocaleDateString(language||'en-GB',{timeZone:'UTC',day:'numeric',month:'short',weekday:'short'}),'meeting '+day.toISOString().slice(0,10));
    }));
    rows.push([...(offset?[track('Previous page','meeting p'+(offset-9))]:[]),track('Next page','meeting p'+(offset+9))]);
    if(store.meetings().some(e=>e.id===id)) rows.push([track(say('Cancel interview','Отменить интервью','Отмени интервюто'),'meeting remove')]);
  }else if(!hour){
    add(Array.from({length:24},(_,i)=>String(8+Math.floor(i/2)).padStart(2,'0')+(i%2?':30':':00'))
      .filter(h=>localTime(date,h,timezone)>Date.now()).map(h=>track(h,'meeting '+date+'_'+h)));
  }else if(!duration){
    add([30,45,60,90,120].map(n=>track(n+' min','meeting '+value+'_'+n)));
  }else{
    const start=localTime(date,hour,timezone);
    if(!(start>Date.now())) throw Error('Choose a future time.');
    if(confirm==='yes'){
      store.meeting(id,{start,minutes:+duration,details:'Interview'});
      return;
    }
    rows.push([track(say('Confirm','Подтвердить','Потвърди'),'meeting '+value+'_yes')]);
  }
  rows.push([track('Back',duration?'meeting '+date+'_'+hour:hour?'meeting '+date:date&&!date.startsWith('p')?'meeting':'')]);
  return display([label,store.getJob(id).title,date?.startsWith('p')?'':date,hour,duration&&duration+' min',
    !hour&&date&&!rows[0]?.[0]?.text?.includes(':')&&!date.startsWith('p')&&say('No times left today','Сегодня свободного времени нет','Няма часове за днес')].filter(Boolean).join('\n'),rows);
}
