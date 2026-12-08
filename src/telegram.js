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
export const menu={inline_keyboard:[[{text:'Мои поиски',callback_data:'searches'},{text:'Источники',callback_data:'sources'}],[{text:'Фильтры',callback_data:'filters'},{text:'Статус',callback_data:'status'}],[{text:'Проверить',callback_data:'scan'},{text:'Пауза / запуск',callback_data:'toggle'}],[{text:'Добавить поиск',callback_data:'add'},{text:'Помощь',callback_data:'help'}]]};
export function jobMessage(j,hits,ai='') {
  const s=j.salary;
  const salary=s?`${s.max??'?'} ${s.currency||''} / ${s.period||'?'} (${s.kind||'unknown'})`:'не указана';
  return `🔎 ${j.title}\nКомпания: ${j.company||'не указана'}\nЛокация: ${j.location||'не указана'}\nФормат: ${j.mode||'не указан'}\nЗарплата: ${salary}\nИсточник: ${j.source}\nПоиски: ${hits.join(', ')}${j.email?'\nИз email-уведомления: описание и дополнительные поля могут отсутствовать.':''}${ai?'\n\n'+ai:''}\n\n${j.url}`.slice(0,3900);
}
