import {pay,linkFor,countries} from './services/listing.js';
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
    try {r=await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`,{method:'POST',...(data instanceof FormData?{body:data}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}),signal});}
    catch {throw Object.assign(Error('Telegram: network error or timeout'),{uncertain:true});}
    let body;try{body=await r.json();}catch{throw Object.assign(Error('Telegram: invalid response'),{uncertain:true});}
    if(!body.ok) {
      const status=body.error_code||r.status;
      throw Object.assign(Error(`Telegram API ${status}`),{status,retryAfter:body.parameters?.retry_after});
    }
    return body.result;
  }
  async download(id){
    const file=await this.call('getFile',{file_id:id});
    if(!file.file_path||file.file_size>2000000) throw Error('File unavailable');
    const response=await this.fetcher('https://api.telegram.org/file/bot'+this.token+'/'+file.file_path,
      {redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok) throw Error('Download failed');
    let size=0;
    const chunks=[];
    for await(const chunk of response.body){
      size+=chunk.length;
      if(size>2000000) throw Error('File too large');
      chunks.push(chunk);
    }
    return new Uint8Array(Buffer.concat(chunks));
  }
  document(chat,{name,content,type}) {
    const body=new FormData();
    body.append('chat_id',String(chat));
    body.append('document',new Blob([content],{type}),name);
    return this.call('sendDocument',body);
  }
  abortPolling() {this.pollController?.abort();}
  send(chat,text,markup) {return this.call('sendMessage',{chat_id:chat,text:text.slice(0,4000),link_preview_options:{is_disabled:true},...(markup?{reply_markup:markup}:{})});}
}
const key=(text,callback_data)=>({text,callback_data});
const personalRows=[
  [key('Find jobs','find'),key('New jobs','new')],
  [key('Saved jobs','saved'),key('Applications','track')],
  [key('Searches','filters'),key('Create search','setup')],
  [key('Statistics','stats'),key('CVs','cv')],
  [key('My week','weekly'),key('Excluded companies','companies')],
  [key('Followed companies','follow'),key('Calendar','calendar')],
  [key('My profile','career'),key('Folders','folder')],
  [key('Notifications','notifications'),key('Help','help'),key('Language','language')],
];
export const memberMenu={inline_keyboard:personalRows};
export const menu={inline_keyboard:[...personalRows,[key('Manage bot','admin')]]};
export const adminMenu={inline_keyboard:[
  [key('Sources','sources'),key('Add company','addcompany')],
  [key('Scan now','scan'),key('Weekly stats','coverage')],
  [key('Members','users'),key('Monitoring','metrics')],
  [key('Source health','status'),key('Main menu','menu')],
]};
export function jobActions(j,marks=[]) {
  const saved=marks.includes('saved'), applied=marks.includes('applied');
  const link=linkFor(j);
  if(j.active===false) return {inline_keyboard:[[key(saved?'✓ Unsave':'Save',`job ${saved?'unsave':'saved'} ${j.id}`)]]};
  const rows=[];
  if(link?.startsWith('https://') && link.length<=1024) rows.push([{text:'Open job',url:link}]);
  rows.push([
    key(saved?'✓ Unsave':'Save',`job ${saved?'unsave':'saved'} ${j.id}`),
    key(applied?'✓ Undo applied':'Mark applied',`job ${applied?'unapply':'applied'} ${j.id}`),
  ],[marks.includes('hidden')?key('Undo hide',`job unhide ${j.id}`):key('Not interested',`job hidden ${j.id}`)]);
  return {inline_keyboard:rows};
}
export function jobMessage(j,hits,ai='',details=false) {
  const salary=pay(j.salary);
  const lines=[`🔎 ${j.title}`];
  if(j.company?.trim()) lines.push(`Company: ${j.company}`);
  if(j.location?.trim()) lines.push(`Location: ${j.location}`);
  if(j.mode?.trim()&&j.mode!=='unknown') lines.push('Format: '+({remote:'Remote',hybrid:'Hybrid',onsite:'On-site'}[j.mode]||j.mode));
  if(countries(j)) lines.push(countries(j));
  if(salary) lines.push(`Salary: ${salary}`);
  if(j.source) lines.push(`Source: ${j.source}`);
  if(hits.length) lines.push(`Searches: ${hits.join(', ')}`);
  if(j.email) lines.push('From an email alert. Description and other fields may be missing.');
  if(ai) lines.push('',ai);
  if(details) {
    if(j.active===false) lines.push('This listing has closed.');
    if(j.publishedAt && Number.isFinite(Date.parse(j.publishedAt))) lines.push('Published '+new Date(j.publishedAt).toISOString().slice(0,10));
    if(j.description) lines.push('',j.description.slice(0,650)+(j.description.length>650?'…':''));
    lines.push('','Mark applied records your application here. It does not send a résumé.');
  }
  const link=j.active!==false&&(!details||!linkFor(j))&&linkFor(j,3700);
  const suffix=link?'\n\n'+link:'';
  return lines.join('\n').slice(0,3900-suffix.length)+suffix;
}
