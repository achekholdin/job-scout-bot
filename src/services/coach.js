import {phrase} from '../core.js';
export function coach(ui,args,validation){
  const [task,id,page]=args.split(' ');
  const job=ui.store.getJob(id);
  if(!job||!['practice','analyze','translate'].includes(task)) throw Error('Choose a job first.');
  const config=ui.store.config();
  if(task==='translate'){
    if(ui.store.role!=='owner'||!config.ai||!ui.engine?.delivery?.ai) throw Error('Enable local AI first.');
    const n=Number(page);
    if(!Number.isInteger(n)||n<1||n>9) throw Error('Invalid page');
    const description=Array.from(job.description||'').slice((n-1)*1650,n*1650).join('');
    if(!description) throw Error('Description unavailable.');
    if(!validation) return {defer:()=>ui.engine.delivery.ai.assess({...job,description},
      {ai:true,profile:({ru:'Russian',bg:'Bulgarian'})[config.language]||'English'},ui.store,'translate')};
    return ui.replies.send('AI · '+job.title+' · '+n+'\n'+validation.response);
  }
  const profile=config.profile||JSON.stringify(config.career||{});
  if(ui.store.role==='owner'&&config.ai&&ui.engine?.delivery?.ai){
    if(!validation) return {defer:()=>ui.engine.delivery.ai.assess(job,{...config,profile},ui.store,task)};
    return ui.replies.send(validation.response);
  }
  const skills=[...new Set([...(config.career?.skills||[]),...(config.career?.required||[])])];
  const found=skills.filter(k=>phrase(job.title+' '+job.description,k));
  const evidence=(job.description||'').split(/[.!?\n]/).filter(s=>/required|experience|must|years|language|visa|remote/i.test(s)).slice(0,4);
  const lines=task==='practice'?[
    'Which project best demonstrates your fit for '+job.title+'?',
    ...found.slice(0,4).map(s=>'Describe a difficult problem you solved with '+s+'. How did you measure the result?'),
    'Prepare a short demonstration for one requirement below.',
    'Ask the team what success looks like after 90 days.'
  ]:['Skills mentioned: '+(found.join(', ')||'—'),'Not found: '+(skills.filter(s=>!found.includes(s)).join(', ')||'—')];
  return ui.replies.send([job.title,...lines,'Listing excerpts:',...evidence.map(s=>s.trim().slice(0,260))].join('\n'));
}
