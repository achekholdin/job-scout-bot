const interviews=['technical','interview','final'];
export function funnel(events){
  const count=action=>events.filter(e=>e.action===action).length;
  const attempts=[],latest=new Map(),sources=new Map();
  for(const e of events){
    if(e.action==='applied'){
      const a={start:e.at,source:e.source||'Unknown'};
      attempts.push(a);latest.set(e.id,a);
      sources.set(a.source,(sources.get(a.source)||0)+1);
    }
    const a=latest.get(e.id);
    if(!a) continue;
    if(e.action==='undo_applied') latest.delete(e.id);
    if(interviews.includes(e.action)) a.interview=true;
    if(['offer','accepted','declined'].includes(e.action)) a.offer=true;
    if(a.interview||a.offer||['review','rejected','screen','assignment'].includes(e.action)) a.reply??=e.at;
  }
  const replies=attempts.filter(a=>a.reply!=null);
  const rate=n=>n+' ('+(attempts.length?n*100/attempts.length:0).toFixed(1)+'%)';
  const days=replies.length?(replies.reduce((sum,a)=>sum+a.reply-a.start,0)/86400000/replies.length).toFixed(1):'—';
  return ['Views: '+count('view')+' · Saves: '+count('saved'),'Applications: '+attempts.length,
    'Responses inferred from status: '+rate(replies.length),'Interviews: '+rate(attempts.filter(a=>a.interview).length),
    'Offers: '+rate(attempts.filter(a=>a.offer).length),'Mean days to response: '+days,
    ...[...sources].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,n])=>name+' · '+n)].join('\n');
}
function cell(v){
  const text=String(v??'');
  return '"'+(/^\s*[=+@-]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
}
export function analytics(ui,args){
  const [period='30',format]=args?args.split(' '):[];
  if(!['7','30','90','365'].includes(period)) throw Error('Use /stats 7, 30, 90 or 365');
  const end=Date.now()+1,from=end-period*86400000;
  const events=ui.store.events(from,end);
  if(format==='json') return ui.replies.document('events.json',JSON.stringify(events,null,2),'application/json');
  if(format==='csv'){
    const rows=events.map(e=>[new Date(e.at).toISOString(),e.action,e.id,e.source,e.company,e.title].map(cell).join(','));
    return ui.replies.document('events.csv',['UTC,action,id,source,company,title',...rows].join('\r\n'),'text/csv');
  }
  return ui.replies.send(['Last '+period+' days',funnel(events),'Previous '+period+' days',funnel(ui.store.events(from-period*86400000,from)),
    'Only events since 3.0.29. Each period counts applications started and outcomes recorded within it.',
    '/stats '+period+' csv · /stats '+period+' json'].join('\n\n'));
}
