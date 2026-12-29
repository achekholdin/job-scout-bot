import {Worker} from 'node:worker_threads';
import {phrase} from '../core.js';
const known=['SQL','Java','JavaScript','Python','Playwright','Selenium','Postman','REST API','Docker','Kubernetes','TypeScript','React','Excel','AWS','C#','C++','Jira','Git'];
export function extractCV(data){
  return new Promise(resolve=>{
    const worker=new Worker(new URL('./cv-worker.js',import.meta.url),{workerData:data,resourceLimits:{maxOldGenerationSizeMb:128}});
    const finish=value=>{clearTimeout(timer);worker.terminate();resolve(value);};
    const timer=setTimeout(()=>finish(''),12000);
    worker.once('message',finish);
    worker.once('error',()=>finish(''));
  });
}
async function download(tg,file){
  try{
    if(!file?.file_id||!(file.file_size<=2000000)) return '';
    return await extractCV(await tg.download(file.file_id));
  }catch{return '';}
}
export function cv(ui,args,validation,msg,tg){
  const [action,name,...rest]=args.split(/\s+/);
  const {store,replies}=ui;
  const config=store.config();
  const versions=config.resumes||[];
  const item=versions.find(v=>v.name===name);
  if(['add','import'].includes(action)){
    if(!/^[a-zA-Z0-9_-]{1,24}$/.test(name||'')||item||versions.length>=5)
      throw Error('Use a unique version name (1–24 letters or digits). Maximum five versions.');
    if(action==='import'&&!validation) return {defer:()=>download(tg,msg.document)};
    const text=action==='import'?validation.response:args.slice(args.indexOf(name,action.length)+name.length).trim();
    if(!text||text.length>6000) throw Error('Use text up to 6000 characters or a text-based PDF/DOCX up to 2 MB. No OCR.');
    versions.push({name,text});
    store.patch({resumes:versions});
    const skills=known.filter(s=>phrase(text,s));
    return replies.send('Saved '+name+' · '+text.length+' characters. Review with /cv export '+name+
      '\nDetected skills: '+skills.join(', ')+(skills.length?'\nConfirm adding skills with /cv skills '+name:''));
  }
  if(action==='job'){
    const job=store.getJob(name);
    if(!job) throw Error('Job unavailable');
    const words=[...new Set([...known,...(config.career?.skills||[])])].filter(s=>phrase(job.title+' '+job.description,s));
    const ranked=versions.map(v=>({...v,hits:words.filter(w=>phrase(v.text,w))})).sort((a,b)=>b.hits.length-a.hits.length);
    const rows=ranked.map(v=>[{text:v.name+' · '+v.hits.length+'/'+words.length,callback_data:'cv adapt '+v.name+' '+name},
      {text:'Letter',callback_data:'cv letter '+v.name+' '+name}]);
    rows.push([{text:'Manage CVs',callback_data:'cv'}]);
    return ui.showControls('CV matches · '+job.title+'\n'+words.join(', ')+'\nChoose a version for a tailored draft or Letter. Review before sharing.',{inline_keyboard:rows});
  }
  if(action&& !item) throw Error('Choose a version with /cv.');
  if(action==='delete'&&rest[0]==='confirm'){
    store.patch({resumes:versions.filter(v=>v!==item)});
    return replies.send('CV removed from bot settings.');
  }
  if(action==='skills'){
    const skills=[...new Set([...(config.career?.skills||[]),...known.filter(s=>phrase(item.text,s))])];
    store.patch({career:{...config.career,skills:skills.slice(0,20)}});
    return replies.send('Profile updated. /career');
  }
  if(action==='export') return replies.document(name+'.txt',item.text);
  if(['adapt','letter'].includes(action)){
    const job=store.getJob(rest[0]);
    if(!job) throw Error('Choose CV tools on a job.');
    const words=known.filter(w=>phrase(job.title+' '+job.description,w));
    const hits=words.filter(w=>phrase(item.text,w));
    if(store.role==='owner'&&config.ai){
      if(!validation) return {defer:()=>ui.engine.delivery.ai.assess(job,{...config,profile:'Language: '+(config.language||'en')+'\n'+item.text},store,action)};
      return replies.send(validation.response);
    }
    const language=config.language||'en';
    if(action==='letter'&&language==='ru') return replies.send('Здравствуйте!\n\nМеня заинтересовала вакансия «'+job.title+'».'+(hits.length?' В моём резюме указаны навыки, которые вы ищете: '+hits.join(', ')+'.':'')+' Предлагаю обсудить задачи команды и мой опыт.\n\nСпасибо за внимание!');
    if(action==='letter'&&language==='bg') return replies.send('Здравейте!\n\nКандидатствам за позицията „'+job.title+'“.'+(hits.length?' В автобиографията ми ще намерите следните умения за ролята: '+hits.join(', ')+'.':'')+' Предлагам да обсъдим задачите на екипа и опита си.\n\nБлагодаря!');
    const intro='Dear hiring team,\n\nI am applying for '+job.title+(job.company?' at '+job.company:'')+'. ';
    const body=hits.length?'I would welcome a conversation about '+hits.join(', ')+' and your team’s priorities.':'I would like to discuss how my experience could support your team.';
    if(action==='letter') return replies.send(intro+body+'\n\nThank you for considering my application.');
    const proof=item.text.split(/[\n.]+/).filter(s=>hits.some(w=>phrase(s,w))).slice(0,6);
    return replies.document(name+'-tailored.txt',[job.title,'Relevant excerpts',...proof,'Original CV',item.text].join('\n\n'));
  }
  return replies.send(['CV versions · '+versions.map(v=>v.name).join(', '),
    'Stored in SQLite and backups. Omit sensitive information. Extracted files are limited to the first 6000 characters.',
    '/cv add NAME TEXT','Attach a PDF or DOCX with caption /cv import NAME','/cv export NAME','/cv delete NAME confirm','Open CV tools on a job to compare versions.'].join('\n'));
}
