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
    catch {throw Object.assign(Error('Telegram: network error or timeout'),{uncertain:true});}
    let body;try{body=await r.json();}catch{throw Object.assign(Error('Telegram: invalid response'),{uncertain:true});}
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
  [{text:'Find jobs',callback_data:'find'}],
  [{text:'Saved jobs',callback_data:'saved'},{text:'Applications',callback_data:'applied'}],
  [{text:'Searches',callback_data:'filters'},{text:'Create search',callback_data:'add'}],
];
export const memberMenu={inline_keyboard:[
  ...personalRows,
  [{text:'Notifications',callback_data:'notifications'}],
  [{text:'Help',callback_data:'help'}]
]};
export const menu={inline_keyboard:[
  ...personalRows,
  [{text:'Sources',callback_data:'sources'},{text:'Status',callback_data:'status'}],
  [{text:'Add company',callback_data:'addcompany'},{text:'Weekly stats',callback_data:'coverage'}],
  [{text:'Scan now',callback_data:'scan'},{text:'Pause / resume',callback_data:'toggle'}],
  [{text:'Monitoring',callback_data:'metrics'},{text:'Help',callback_data:'help'}]
]};
export const jobActions = j => ({inline_keyboard:[[
  {text:'Save',callback_data:`job saved ${j.id}`},
  {text:'Mark applied',callback_data:`job applied ${j.id}`},
  {text:'Not interested',callback_data:`job hidden ${j.id}`}
]]});
export function jobMessage(j,hits,ai='') {
  const s=j.salary;
  const salary=Number.isFinite(s?.max)
    ? `${Number.isFinite(s.min)&&s.min!==s.max?`${s.min}–`:''}${s.max}${s.currency?` ${s.currency}`:''}${s.period?` / ${s.period}`:''}${s.kind&&s.kind!=='unknown'?` (${s.kind})`:''}`
    : '';
  const lines=[`🔎 ${j.title}`];
  if(j.company?.trim()) lines.push(`Company: ${j.company}`);
  if(j.location?.trim()) lines.push(`Location: ${j.location}`);
  if(j.mode?.trim()&&j.mode!=='unknown') lines.push(`Format: ${j.mode}`);
  if(salary) lines.push(`Salary: ${salary}`);
  if(j.source) lines.push(`Source: ${j.source}`);
  if(hits.length) lines.push(`Searches: ${hits.join(', ')}`);
  if(j.email) lines.push('From an email alert. Description and other fields may be missing.');
  if(ai) lines.push('',ai);
  lines.push('',j.applyUrl||j.url);
  return lines.join('\n').slice(0,3900);
}
