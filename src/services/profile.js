const fields=['profession','experience','country','level','location','regions','mode','minimum','desired','languages','skills','required','avoid','authorization','visa','relocation','timezone','availability','contract','years'];
const lists=['skills','required','avoid','languages','regions','mode','level','contract'];
export function editCareer(profile,args){
  if(args==='clear confirm') return {};
  const [field,...parts]=args.split(/\s+/);
  const value=parts.join(' ').trim();
  if(!fields.includes(field)||!value||value.length>160) throw Error('Use /career FIELD VALUE (up to 160 characters), or - to clear a field.');
  const result={...profile};
  if(value==='-') delete result[field];
  else if(field==='country'){
    if(!/^[A-Z]{2}$/.test(value)||value==='ZZ'||!new Intl.DisplayNames('en',{type:'region',fallback:'none'}).of(value)) throw Error('Use /career country BG');
    result.country=value;
  }
  else if(lists.includes(field)){
    const terms=[...new Set(value.split(',').map(s=>s.trim()).filter(Boolean))];
    if(!terms.length||terms.length>20) throw Error('Enter 1–20 comma-separated values.');
    result[field]=terms;
  } else {
    if(['minimum','desired'].includes(field)&&!/^\d{1,8} [A-Z]{3} (month|year|hour) (gross|net)$/.test(value))
      throw Error('Example: /career minimum 2800 EUR month net');
    result[field]=value;
  }
  return result;
}
export function career(ui,args){
  let profile=ui.store.config().career||{};
  if(args){
    profile=editCareer(profile,args);
    const rank=ui.store.config().rank;
    const scorable=['profession','skills','location','regions','mode','level','languages','minimum','desired'].some(k=>profile[k]);
    ui.store.patch({career:profile,...(!scorable&&rank?{rank:{...rank,min:0,alert:0}}:{})});
  }
  const lines=fields.map(k=>k+' · '+([profile[k]].flat().filter(Boolean).join(', ')||'—'));
  return ui.showControls(['My professional profile',...lines,'',
    '/career profession QA Engineer','/career skills Java, SQL','/career minimum 2800 EUR month net',
    'Send /career FIELD - to clear one field or /career clear confirm to clear all. Stored locally.'].join('\n'),
    {inline_keyboard:[[{text:'Ranking',callback_data:'rank'}],[{text:'Searches',callback_data:'filters'},{text:'Main menu',callback_data:'menu'}]]});
}
