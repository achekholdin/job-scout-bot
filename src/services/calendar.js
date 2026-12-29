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
        !Number.isInteger(+duration)||duration<1||duration>480||details.join(' ').length>450) throw Error(example);
      store.meeting(id,{start,minutes:+duration,details:details.join(' ')});
    }
  }else if(action&&action!=='export') throw Error(example);
  const events=store.meetings();
  if(action==='export'&&events.length) return ui.replies.document('interviews.ics',ics(events),'text/calendar');
  const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'});
  const lines=events.map(e=>fmt.format(e.start)+' · '+e.minutes+' min · '+e.title+'\n'+e.details+'\n/calendar cancel '+e.id);
  return ui.replies.send(('Calendar · '+zone+'\n'+(lines.join('\n\n')||'No upcoming interviews.')+
    '\n\n/calendar export · /track to schedule\nAuto follow-up: '+(store.config().autoFollow?'on':'off')+' · /calendar auto on or off').slice(0,3900));
}
