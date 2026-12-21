export class Telegram {
  constructor(token,fetcher=fetch,metrics) {this.token=token;this.fetcher=fetcher;this.metrics=metrics;}
  async call(method,data={}) {
    try {
      const result=await this.request(method,data);
      if (this.metrics) this.metrics.telegram.calls++;
      return result;
    } catch (error) {
      if (this.metrics && !(method==='getUpdates' && this.pollController?.signal.aborted)) {
        this.metrics.telegram.calls++;
        this.metrics.telegram.errors++;
        if (error.status===429) this.metrics.telegram.limited++;
      }
      throw error;
    }
  }
  async request(method,data) {
    let r;
    if(method==='getUpdates') this.pollController=new AbortController();
    const timeout=AbortSignal.timeout(method==='getUpdates'?40000:20000);
    const signal=method==='getUpdates'?AbortSignal.any([timeout,this.pollController.signal]):timeout;
    try {r=await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});}
    catch {throw Object.assign(Error('Telegram: ошибка сети или таймаут'),{uncertain:true});}
    let body;try{body=await r.json();}catch{throw Object.assign(Error('Telegram: некорректный ответ'),{uncertain:true});}
    if(!body.ok) {
      const status=body.error_code||r.status;
      throw Object.assign(Error(`Telegram API ${status}`),{status,retryAfter:body.parameters?.retry_after});
    }
    return body.result;
  }
  abortPolling() {this.pollController?.abort();}
  send(chat,text,markup) {return this.call('sendMessage',{chat_id:chat,text:text.slice(0,4000),link_preview_options:{is_disabled:true},...(markup?{reply_markup:markup}:{})});}
}
const personalRows=[
  [{text:'Найти вакансии',callback_data:'find'}],
  [{text:'Сохранённые',callback_data:'saved'},{text:'Мои отклики',callback_data:'applied'}],
  [{text:'Фильтры',callback_data:'filters'},{text:'Добавить поиск',callback_data:'add'}],
];
export const memberMenu={inline_keyboard:[
  ...personalRows,
  [{text:'Уведомления',callback_data:'notifications'}],
  [{text:'Помощь',callback_data:'help'}]
]};
export const menu={inline_keyboard:[
  ...personalRows,
  [{text:'Источники',callback_data:'sources'},{text:'Статус',callback_data:'status'}],
  [{text:'Добавить компанию',callback_data:'addcompany'},{text:'Статистика за неделю',callback_data:'coverage'}],
  [{text:'Проверить сейчас',callback_data:'scan'},{text:'Пауза / запуск',callback_data:'toggle'}],
  [{text:'Мониторинг',callback_data:'metrics'},{text:'Помощь',callback_data:'help'}]
]};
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
