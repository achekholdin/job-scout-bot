export function pay(s){
  const min=Number.isFinite(s?.min), max=Number.isFinite(s?.max);
  if(!min&&!max) return '';
  const value=min&&max?(s.min===s.max?s.min:s.min+'–'+s.max):min?'from '+s.min:'up to '+s.max;
  return [value,s.currency,s.period&&'/ '+s.period,s.kind&&s.kind!=='unknown'?'('+s.kind+')':''].filter(Boolean).join(' ');
}
export function linkFor(j,limit=1024){
  return [j.applyUrl,j.url].find(url=>url?.startsWith('https://')&&url.length<=limit);
}
export function countries(j){
  return j.remoteCountries?.length?'Remote from: '+j.remoteCountries.join(', ').slice(0,200):'';
}
