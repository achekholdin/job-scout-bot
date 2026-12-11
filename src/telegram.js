export class Telegram {
  constructor(token,fetcher=fetch) {this.token=token;this.fetcher=fetcher;}
  async call(method,data={}) {
    let r;
    if(method==='getUpdates') this.pollController=new AbortController();
    const timeout=AbortSignal.timeout(method==='getUpdates'?40000:20000);
    const signal=method==='getUpdates'?AbortSignal.any([timeout,this.pollController.signal]):timeout;
    try {r=await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});}
    catch {throw Error('Telegram: ошибка сети или таймаут');}
    let body;try{body=await r.json();}catch{throw Error('Telegram: некорректный ответ');}
    if(!body.ok) {const e=Error(`Telegram API ${body.error_code||r.status}`); e.retryAfter=body.parameters?.retry_after;throw e;}
    return body.result;
  }
  abortPolling() {this.pollController?.abort();}
  send(chat,text,markup) {return this.call('sendMessage',{chat_id:chat,text:text.slice(0,4000),link_preview_options:{is_disabled:true},...(markup?{reply_markup:markup}:{})});}
}
export const menu={inline_keyboard:[[{text:'Мои поиски',callback_data:'searches'},{text:'Источники',callback_data:'sources'}],[{text:'Фильтры',callback_data:'filters'},{text:'Статус',callback_data:'status'}],[{text:'Принудительный запуск',callback_data:'scan'},{text:'Пауза / запуск',callback_data:'toggle'}],[{text:'Добавить поиск',callback_data:'add'},{text:'Помощь',callback_data:'help'}]]};
export const jobActions = j => ({inline_keyboard:[[
  {text:'Сохранить',callback_data:`job saved ${j.id}`},
  {text:'Откликнулся',callback_data:`job applied ${j.id}`},
  {text:'Не подходит',callback_data:`job hidden ${j.id}`}
]]});
export function jobMessage(j,hits,ai='') {
  const s=j.salary;
  const salary=Number.isFinite(s?.max)
    ? `${Number.isFinite(s.min)&&s.min!==s.max?`${s.min}–`:''}${s.max}${s.currency?` ${s.currency}`:''}${s.period?` / ${s.period}`:''}${s.kind&&s.kind!=='unknown'?` (${s.kind})`:''}`
    : '';
  const lines=[`🔎 ${j.title}`];
  if(j.company?.trim()) lines.push(`Компания: ${j.company}`);
  if(j.location?.trim()) lines.push(`Локация: ${j.location}`);
  if(j.mode?.trim()&&j.mode!=='unknown') lines.push(`Формат: ${j.mode}`);
  if(salary) lines.push(`Зарплата: ${salary}`);
  if(j.source) lines.push(`Источник: ${j.source}`);
  if(hits.length) lines.push(`Поиски: ${hits.join(', ')}`);
  if(j.email) lines.push('Из email-уведомления: описание и дополнительные поля могут отсутствовать.');
  if(ai) lines.push('',ai);
  lines.push('',j.applyUrl||j.url);
  return lines.join('\n').slice(0,3900);
}
