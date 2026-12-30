import {sourceHealth} from './services/freshness.js';
import {europeSource} from './services/europe-feeds.js';
import { Replies, confirmReply, sendReply } from './services/replies.js';
import { duration, metricsReport } from './services/metrics.js';
import { dialogAction, dialogKeyboard } from './services/dialogs.js';
import { resolveUser, permitted, manageAccess } from './services/access.js';
import { defaultSearch, qaTitles, list, evaluate, matches } from './core.js';
import { boards, boardFromUrl, validBoard, careerSite, sameSource } from './boards.js';
import build from '../package.json' with { type: 'json' };
import { checkUrl } from './net.js';
import {displaySettings} from './services/display.js';
import {dashboard} from './services/dashboard.js';
import {words} from './services/listing.js';
import {localize,tr,localizedHelp} from './services/i18n.js';
import {cv} from './services/cv.js';
import {coach} from './services/coach.js';
import {analytics} from './services/analytics.js';
import {calendar} from './services/calendar.js';
import {organize} from './services/organizer.js';
import {parseRules} from './services/intelligence.js';
import {ranking} from './services/score.js';
import {career} from './services/profile.js';
import {checkListing} from './services/freshness.js';
import {follow,companies,tracker,weekly} from './services/personal.js';
import {browse,jobCard,results} from './services/browse.js';
import { menu, memberMenu, adminMenu } from './telegram.js';
const memberIntro='Search public jobs and set up alerts. When alerts are enabled, employers’ sites may receive your search terms.';
const templates={
  qa:['QA and testing',[]],dev:['Software development',['Developer','Software Engineer','Programmer']],
  data:['Data and analytics',['Analyst','Data Engineer','Data Scientist']],
  ops:['DevOps',['DevOps','SRE','Platform Engineer']],design:['Design',['Designer','UX','UI']],
  custom:['Other',[]],
};
const memberHelp=`${memberIntro}

/display — viewing preferences
/language — English, Русский, Български
/stats — activity and exports
/calendar — interviews
/cv — resume tools
/folder — organize jobs
/rank — sort and filter by fit
/follow — followed companies
/diagnose ID — explain results
/menu — main menu
/find — find jobs
/new — jobs you have not opened
/day and /week — recently added jobs
/setup — start with a profession
/searches — list your searches and IDs
/filters — edit searches
/add — create a search
/set ID field value — edit a search
/remove ID — delete a search
/saved — saved jobs
/applied — marked jobs
/career — professional profile
/track — manage applications, notes and reminders
/companies — restore excluded employers
/weekly — personal stats and suggestions
/cancel — cancel input
/version — bot version
/notifications — alert settings and queue
/delivery instant or /delivery daily — choose frequency
/pause and /resume — pause or enable alerts
/quiet 22:00-08:00 or /quiet off
/timezone Europe/Sofia — set time zone`;
export const help=`${memberHelp}

/allow ID — grant access and pause mailbox collection
/revoke ID — revoke access
/users — list members
/sources [page] — list sources
/source devbg
/source email
/source greenhouse board_token
/source lever company_slug [eu]
/source ashby company_slug
/source https://jobs.ashbyhq.com/company
/source smartrecruiters company
/source pages ID 3 — Adzuna pages per scan (1–5)
/coverage [issues] [page] — weekly source stats
/source adzuna gb QA Engineer
/source himalayas BG QA
/source dou
/source teamtailor utorg
/source html Name | https://host/path | a.job-link
/source enable ID / disable ID / remove ID
/interval 60 — scan interval in minutes (30–1440)
/scan — scan now, observing retry delays
/status [page] — sources and errors
/metrics — latency, queues and resources
/find ID [page] [words]
/preview ID — first page
/profile text — profile for local AI
/ai on or /ai off

/set fields include keywords, skills, exclude, locations, regions, remoteFrom, mobility, levels, mode, scope, salary, unknown, enabled, name.
/set 1 keywords QA Engineer, Manual QA
/set 1 salary 2800 EUR month net`;

const textFields = {
  name: {label:'Name', example:'QA Sofia'},
  keywords: {label:'Keywords', example:'QA Engineer, Manual QA'},
  skills: {label:'Preferred skills', example:'Playwright, SQL',clear:'-'},
  exclude: {label:'Exclude', example:'Automation, Lead', clear:'-'},
  locations: {label:'Locations', example:'Sofia, London', clear:'-'},
  remoteFrom: {label:'Work remotely from', example:'BG', clear:'-'},
  levels: {label:'Seniority', example:'junior, middle, senior', clear:'-'},
  salary: {label:'Minimum salary', example:'2800 EUR month net', clear:'off'}
};
const choiceFields = {
  role: {label:'Profession',values:{any:'Any',qa:'QA and testing'}},
  mobility: {label:'Relocation and visas', values:{any:'No restrictions',relocation:'Relocation support',visa:'Visa sponsorship'}},
  mode: {label:'Work setup', values:{any:'Any', remote:'Remote', hybrid:'Hybrid', onsite:'On-site'}},
  scope: {label:'Search in', values:{title:'Title', all:'Title and description'}},
  unknown: {label:'Missing details', values:{allow:'Review', reject:'Skip'}},
  enabled: {label:'Search status', values:{on:'Enabled', off:'Disabled'}}
};
const button = (text, callback_data) => ({text,callback_data});
const keyboard = (...rows) => ({inline_keyboard:rows});
function notificationPanel(user,replies) {
  const c=user.config();
  const enabled=user.deliveryEnabled && !c.paused;
  const mode=c.deliveryMode==='daily'?'daily from '+(c.digestTime||'09:00'):'instant';
  const state=!user.deliveryEnabled?'off':c.paused?'paused':mode;
  const lines=[`Notifications: ${state}`,...(!enabled?['Frequency: '+mode]:[]),`Time zone: ${c.timezone}`,`Quiet hours: ${c.quiet}`,
    `Jobs waiting: ${user.stats().pending}`];
  const oldest=user.oldestPending();
  if(c.weekdaysOnly) lines.push('Alerts on weekdays only.');
  if(oldest!=null) lines.push('Oldest job waiting '+duration(Date.now()-oldest)+'.');
  if(user.role==='member') {
    const {used,limit}=user.usage();
    lines.push(`Daily catalog requests: ${used}/${limit}. Resets at 00:00 UTC.`);
  }
  if(!user.deliveryEnabled) lines.push('Enable to receive up to 10 recent matches, then new jobs. Your keywords may be sent to employer sites.');
  if(c.deliveryError==='blocked') lines.push('Telegram blocked delivery. To restart use /resume.');
  if(c.deliveryError==='rejected') lines.push('Telegram rejected a message. Check jobs with /find.');
  if(c.nextDelivery>Date.now()) lines.push('Delivery delayed. We will retry automatically.');
  const uncertain=user.uncertainCount();
  if(uncertain) lines.push(`Unconfirmed deliveries: ${uncertain}. Check /find. Automatic retry is off to prevent duplicates.`);
  return replies.send(lines.join('\n'),keyboard(
    [button('Instant','delivery instant'),button('Daily','delivery daily')],
    [button('Digest time','schedule digest'),button('Quiet hours','schedule quiet')],
    [button('Time zone','schedule zone'),button(c.weekdaysOnly?'Allow weekends':'Weekdays only','schedule weekdays')],
    [enabled?button('Pause','pause'):button('Enable','resume'),button('Main menu','menu')]
  ));
}
const backToSearch = id => button('Back to search settings', `filter ${id}`);
const regions = {eu:'Europe',bulgaria:'Bulgaria',worldwide:'Worldwide',eea:'EU/EEA'};
const workModes = {remote:'Remote',hybrid:'Hybrid',onsite:'On-site'};
function toggleChoice(values,key) {
  if(values.includes(key)) return values.filter(value=>value!==key);
  if(key==='worldwide') return [key];
  return [...values.filter(value=>value!=='worldwide'),key];
}
const labels = (values,options) => values.map(value=>options[value]).join(', ');

function sourcePage(store,args,command,format) {
  const issues=command==='coverage'&&/^issues(?: |$)/.test(args);
  if(issues) args=args.slice(6).trim();
  const page=args?Number(args):1;
  const size=8;
  const sources=store.all('sources').filter(s=>!issues||!['Updated','No new jobs','Disabled'].includes(sourceHealth(s)));
  if(issues&&!sources.length) return 'No source issues detected.';
  if(issues) command+=' issues';
  if(!Number.isSafeInteger(page)||page<1||page>Math.max(1,Math.ceil(sources.length/size))) throw Error('Source page not found.');
  const rows=sources.slice((page-1)*size,page*size).map(format);
  if(page*size<sources.length) rows.push(`Next: /${command} ${page+1}`);
  if(page>1) rows.push(`Back: /${command} ${page-1}`);
  return rows.join('\n');
}

function filterValue(search, field) {
  if(field==='enabled') return choiceFields.enabled.values[search.enabled?'on':'off'];
  if(field==='locations'&&search.regions?.length) return labels(search.regions,regions);
  if(field==='mode'&&search.modes?.length) return labels(search.modes,workModes);
  if(field==='keywords'&&!search.keywords.length) return 'No restrictions';
  if(field==='salary') {
    return search.salaryMin ? `${search.salaryMin} ${search.salaryCurrency} / ${search.salaryPeriod} (${search.salaryKind})${search.salaryEquivalent?' · month/year':''}` : 'No restrictions';
  }
  if(Object.hasOwn(choiceFields,field)) return choiceFields[field].values[search[field]??'any'];
  return Array.isArray(search[field]) ? search[field].join(', ') || (field==='exclude'?'None':'Any') : search[field];
}

export function setField(s,field,value) {
  if(['keywords','skills','exclude','locations','levels'].includes(field)) {const v=list(value==='-'?'':value);if(field==='keywords'&&!v.length&&s.role!=='qa')throw Error('Enter at least one keyword');s[field]=v;}
  else if(field==='rules') s.rules=parseRules(value);
  else if(field==='synonyms'&&['on','off'].includes(value)) s.synonyms=value==='on';
  else if(field==='missing') {
    const [key,policy,...extra]=value.split(/\s+/);
    if(extra.length||!['location','region','salary','mode','level','remote','mobility'].includes(key)||!['review','allow','reject','default'].includes(policy))
      throw Error('Example: /set 1 missing salary review');
    s.missing={...s.missing,[key]:policy==='default'?undefined:policy};
  }
  else if(field==='regions') {
    const values=list(value==='-'?'':value);
    if(values.some(region=>!Object.hasOwn(regions,region))) throw Error('Regions: eu (Europe), eea (EU/EEA), bulgaria, worldwide or -');
    s.regions=values;
    s.locations=[];
  }
  else if(field==='remoteFrom') {
    const country=value.toUpperCase();
    if(value==='-') delete s.remoteFrom;
    else if(/^[A-Z]{2}$/.test(country)&&country!=='ZZ'&&new Intl.DisplayNames('en',{type:'region',fallback:'none'}).of(country)) s.remoteFrom=country;
    else throw Error('Enter a two-letter country code such as BG, or -');
  }
  else if(field==='name') {if(!value.trim()||value.length>80)throw Error('Name: 1–80 characters');s.name=value;}
  else if(field==='salary') {
    if(value==='off') s.salaryMin=0;
    else {const [amount,currency,period,kind,equivalent,...extra]=value.split(/\s+/);if(extra.length||equivalent&&equivalent!=='equivalent'||!/^\d+(\.\d{1,2})?$/.test(amount)||!Number.isFinite(Number(amount))||!/^[A-Z]{3}$/.test(currency||'')||!['month','year','hour'].includes(period)||!['net','gross'].includes(kind))throw Error('Example: /set 1 salary 2800 EUR month net [equivalent]; disable: salary off');Object.assign(s,{salaryMin:Number(amount),salaryCurrency:currency,salaryPeriod:period,salaryKind:kind,salaryEquivalent:Boolean(equivalent)});}
  } else {
    if(!Object.hasOwn(choiceFields,field)||!Object.hasOwn(choiceFields[field].values,value)) throw Error('Invalid field or value. /help');
    s[field]=field==='enabled'?value==='on':value;
  }
  if(field==='locations') delete s.regions;
  if(field==='mode') delete s.modes;
  return s;
}
export class Commands {
  constructor(store,tg,engine) { Object.assign(this,{store,tg,engine}); }

  async commandText(msg,cb,session,lang) {
    let text=msg.text;
    if(cb) {
      let action=cb.data;
      // Reject legacy editor buttons as well as obsolete versions of a live message.
      if(/^(dialog|filter|remove|draft|results)(?:\s|@|$)/i.test(action)||/^(companies|weekly|track|display|rank)(?:\s|@)/i.test(action)) {
        action=dialogAction(session.state,action,msg.message_id);
      }
      const answer={callback_query_id:cb.id};
      if(!action) answer.text=words(lang,'This button has expired. Open /menu for fresh controls.','Кнопка устарела. Откройте /menu.','Бутонът е изтекъл. Отворете /menu.');
      try {
        await this.tg.call('answerCallbackQuery',answer);
      } catch {
        // An acknowledgement is advisory. It must not block a valid action.
      }
      if(!action) return;
      text='/'+action;
    }
    return text;
  }

  async handle(update, commit, botId) {
    const cb=update.callback_query, msg=cb ? cb.message : update.message, from=cb ? cb.from : msg?.from;
    const store=resolveUser(this.store,msg,from);
    if(!store) return;
    const engine=store.role==='owner' ? this.engine : undefined;
    return store.withDialog(store.userId, async session => {
      const text=await this.commandText(msg,cb,session,store.config().language);
      if(!store.active || !text) return;
      const run=validation=>{
        const plan=new Replies();
        // Preflight of a board URL must not consume the user's prompt.
        const dialog={
          state:session.state,
          clear(){ this.state=null; plan.clear=true; },
          save(state){ plan.dialog=state; },
          finishDraft:search=>session.finishDraft(search),
        };
        const conversation=new Conversation({store,replies:plan,engine,botId,updateId:update.update_id},dialog);
        const result=conversation.handle({...msg,text},cb,validation,this.tg);
        if(result?.defer) return result;
        if(result?.board) return result;
        const prior=session.state;
        const item=plan.items[0];
        if(cb&&prior?.browse&&plan.dialog&&!plan.clear&&!plan.dialog.browse&&
          /^\/(folder|track|cv|follow|companies|career|diagnose)\b/.test(text)){
          plan.dialog.browse=prior.browse;
        }
        // Only replace an authenticated dialog. Never overwrite an incoming alert or a prompt.
        if(cb?.data.startsWith('dialog ')&&prior?.controlsId===msg.message_id&&
          plan.items.length===1&&plan.dialog?.controlsId===item.id&&!item.edit&&
          (prior.browse||plan.dialog.browse)&&item.markup?.inline_keyboard){
          item.replace=msg.message_id;
        }
        if(plan.clear) session.clear();
        session.compact(plan.dialog?.browse);
        localize(plan,store.config().language);
        return plan;
      };
      // Only synchronous work runs inside the journal transaction.
      const apply=commit || (work=>work());
      let plan=apply(()=>run());
      if(plan?.defer) {
        const response=await plan.defer();
        if(!store.active) return;
        plan=apply(()=>run({response}));
      }
      if(plan?.board) {
        let validation;
        try { validation={result:await engine.collector(plan.board)}; }
        catch (error) { validation={error}; }
        if(!store.active) return;
        plan=apply(()=>run(validation));
      }
      if(!plan) return;
      if(plan.scan) this.startScan(engine,store.userId);
      if(commit) return;
      while(plan.items.length && store.active) {
        confirmReply(plan,await sendReply(this.tg,store.userId,plan.items[0]));
      }
      if(plan.dialog && store.active) session.save(plan.dialog);
    });
  }

  startScan(engine,userId) {
    engine.scan({manual:true})
      .then(result=>this.tg.send(userId,result))
      .catch(()=>console.error('Manual scan failed'))
      .finally(()=>engine.deliver().catch(()=>{}));
  }
}

// One handler per accepted update. Only the current prompt survives in SQLite.
class Conversation {
  constructor({store,replies,engine,botId,updateId},session) {
    Object.assign(this,{store,replies,engine,botId,updateId,session});
  }

  get draft() { return this.session.state?.draft; }
  get filterInput() { return this.session.state?.filterInput; }

  showControls(text, keyboard, extra={}) {
    const {markup,controls}=dialogKeyboard(keyboard);
    const message=this.replies.send(text,markup);
    this.session.save({...extra,controls,controlsId:message.message_id});
    return message;
  }

  showDraft(note='', edit=false, draft=this.draft) {
    const {step,search}=draft;
    if(edit) note=draft.note;
    const action=(title,value)=>button(title,`draft ${value}`);
    const rows=[];
    let prompt;
    if(draft.review) {
      prompt=['Review your search',search.name,
        'Keywords: '+(search.role==='qa'?'QA job titles':search.keywords.join(', ')||'Any'),
        'Preferred skills: '+(search.skills?.join(', ')||'Any'),
        'Regions: '+labels(search.regions,regions),
        'Work setup: '+(labels(search.modes,workModes)||'Any'),
        'Send another name to rename this search.'].join('\n');
      rows.push([action('Preview jobs','preview'),action('Save search','next')],
        [action('Back','back'),action('Cancel','cancel')]);
    } else if(step==='skills') {
      prompt='Preferred skills · optional\nSend skills separated by commas, like SQL, Playwright. They improve ranking without excluding jobs.';
      if(search.skills?.length) prompt+='\nSelected: '+search.skills.join(', ');
      rows.push([action('Back','back'),action(search.skills?.length?'Next':'Skip','skillsDone')],[action('Cancel','cancel')]);
    } else if(step==='name') {
      prompt='Name your search.';
      if(search.name) prompt+=`\nCurrent name: ${search.name}. Enter a new one or choose Next.`;
      rows.push([action('Cancel','cancel')]);
      if(search.name) rows[0].push(action('Next','next'));
    } else {
      if(step==='keywords') {
        prompt='Keywords · job titles\nEnter words or phrases separated by commas. A job must match at least one.';
        if(search.keywords.length) prompt+=`\nCurrent keywords: ${search.keywords.join(', ').slice(0,240)}`;
        rows.push([action('QA and testing','qa')]);
      } else {
        const location=step==='regions';
        const options=location?regions:workModes;
        prompt=location?'Location\nSelect one or more regions. Worldwide clears regional restrictions.':'Work setup\nSelect one or more options. Tap again to deselect.';
        const buttons=Object.entries(options).map(([key,title])=>action(search[step].includes(key)?`✓ ${title}`:title,key));
        rows.push(buttons.slice(0,2),buttons.slice(2));
        if(step==='modes') {
          prompt+='\nNo selection means any work setup.';
          rows.push([action('Preview jobs','preview')]);
        }
      }
      rows.push([action('Cancel','cancel'),action('Back','back'),action(step==='modes'?(draft.guided?'Review':'Save search'):'Next','next')]);
      if(step==='keywords') rows.push([action('Skip','skip')]);
    }
    if(draft.guided) {
      const index=draft.review?6:({keywords:2,skills:3,regions:4,modes:5}[step]);
      prompt='Step '+index+' of 6\n'+prompt;
    }
    const text=(note?`${note}\n\n${prompt}`:prompt).slice(0,3900);
    const {markup,controls}=dialogKeyboard(keyboard(...rows));
    if(edit) {
      this.replies.edit(draft.messageId,text,markup);
    } else {
      const message=this.replies.send(text,markup);
      draft.messageId=message.message_id;
      draft.note=note;
    }
    this.session.save({draft,controls,controlsId:draft.messageId});
  }

  draftText(text) {
    const {step,search}=this.draft;
    try {
      if(this.draft.review) {
        setField(search,'name',text.trim());
        this.draft.renamed=true;
        return this.showDraft();
      }
      if(step==='skills') {
        setField(search,'skills',text.trim());
        return this.showDraft();
      }
      if(step==='name') {
        setField(search,'name',text.trim());
        this.draft.step='keywords';
        return this.showDraft();
      }
      if(step==='keywords') {
        setField(search,'keywords',text.trim());
        delete search.role;
        return this.showDraft('Keywords saved in draft. Choose Next.');
      }
      return this.showDraft('Use the buttons below.');
    } catch(e) {
      return this.showDraft(e.message);
    }
  }

  draftAction(action,messageId) {
    const draft=this.draft;
    if(!draft||draft.messageId!==messageId) return;
    if(action==='cancel') {
      this.session.clear();
      return this.showFilters('Search cancelled.\n\n');
    }
    const {step,search}=draft;
    if(action==='back'&&draft.review) {draft.review=false;return this.showDraft();}
    if(action==='back'&&draft.guided) {
      if(step==='keywords') return this.chooseTemplate();
      draft.step={skills:'keywords',regions:'skills',modes:'regions'}[step];
      return this.showDraft();
    }
    if(step==='skills'&&action==='skillsDone') {
      draft.step='regions';
      return this.showDraft();
    }
    if(action==='back') {
      draft.step={keywords:'name',regions:'keywords',modes:'regions'}[step]||step;
      return this.showDraft();
    }
    if(step==='name'&&action==='next'&&search.name) {
      draft.step='keywords';
      return this.showDraft();
    }
    if(step==='keywords'&&(action==='next'||action==='skip')) {
      if(action==='next'&&!search.keywords.length&&!search.role) return this.showDraft('Enter keywords or choose Skip.');
      if(action==='skip') {search.keywords=[];delete search.role;}
      draft.step=draft.guided?'skills':'regions';
      return this.showDraft(action==='skip'?'Skipped.':'');
    }
    if(step==='keywords'&&action==='qa') {
      search.role='qa';search.keywords=[];
      draft.step=draft.guided?'skills':'regions';
      return this.showDraft('QA, AQA, SDET and software testing titles are matched.');
    }
    if(step==='regions'&&action==='next') {
      const worldwide=!search.regions.length||search.regions.includes('worldwide');
      if(worldwide) search.regions=['worldwide'];
      draft.step='modes';
      return this.showDraft(worldwide?'Searching worldwide.':'');
    }
    if(step==='modes'&&draft.guided&&!draft.review&&action==='next') {
      draft.review=true;
      if(!draft.renamed) search.name=[search.role==='qa'?'QA':search.keywords[0]||'All jobs',
        labels(search.regions,regions),labels(search.modes,workModes)].filter(Boolean).join(' · ').slice(0,80);
      return this.showDraft();
    }
    if(step==='modes'&&action==='preview') {
      const preview={...search,modes:search.modes.length===3?[]:search.modes};
      const jobs=this.store.catalog(preview,1,3).jobs;
      return this.showDraft('Catalog preview\n'+(jobs.map(j=>j.title).join('\n')||'No confirmed matches yet.'));
    }
    if(step==='modes'&&action==='next'&&!search.keywords.length&&!search.role) {
      const {markup,controls}=dialogKeyboard(keyboard(
        [button('Add keywords','draft narrow')],[button('Save anyway','draft approve')],
        [button('Back','draft revise'),button('Cancel','draft cancel')]));
      const message=this.replies.send('Broad search: no profession or keywords. You may receive many unrelated jobs.',markup);
      draft.messageId=message.message_id;
      this.session.save({draft,controls,controlsId:draft.messageId});
      return;
    }
    if(step==='modes'&&action==='narrow') { draft.review=false; draft.step='keywords'; return this.showDraft(); }
    if(step==='modes'&&action==='revise') return this.showDraft();
    if(step==='modes'&&(action==='next'||action==='approve')) {
      if(this.store.all('searches').length>=20) return this.showDraft('Limit: 20 searches.');
      const allModes=!search.modes.length||search.modes.length===Object.keys(workModes).length;
      const saved={...search,modes:allModes?[]:search.modes};
      const id=this.session.finishDraft(saved);
      const confirmation=allModes?'Search created. All work setups selected: Remote, Hybrid, On-site.':'Search created.';
      return this.showFilter({...saved,id},confirmation+'\n\n');
    }
    const options={regions,modes:workModes}[step];
    if(options&&Object.hasOwn(options,action)) {
      const selected=search[step];
      search[step]=toggleChoice(selected,action);
      try {
        this.showDraft('',true);
      } catch(e) {
        search[step]=selected;
        throw e;
      }
    }
  }

  chooseTemplate() {
    return this.showControls('Step 1 of 6 · Choose a profession or start from scratch.',keyboard(
      ...Object.entries(templates).map(([id,[label]])=>[button(label,'setup '+id)]),[button('Main menu','menu')]));
  }

  showFilters(confirmation='') {
    const searches=this.store.all('searches');
    const prompt=searches.length?'Choose a search to edit.':'No searches yet. Create your first search.';
    return this.showControls(confirmation+prompt,keyboard(
      ...searches.map(s=>[button(`${s.id}. ${s.name.slice(0,40)}${s.enabled?'':' (disabled)'}`,`filter ${s.id}`)]),
      [button('Create search','setup'),button('Main menu','menu')]
    ));
  }

  showFilter(search, confirmation='') {
    const edit = (name,field)=>button(name,`filter ${search.id} ${field}`);
    const summary=['keywords','skills','locations','mode','salary'].map(field=>
      (textFields[field]||choiceFields[field]).label+': '+String(filterValue(search,field)||'Any').slice(0,180));
    const starter=this.store.all('searches').find(({id,...s})=>id!==search.id&&
      JSON.stringify(s)===JSON.stringify(defaultSearch));
    return this.showControls(confirmation+search.name+' · '+filterValue(search,'enabled')+
      (search.role==='qa'?' · QA titles':'')+'\n\n'+summary.join('\n'),keyboard(
      [button('Find jobs now',`find ${search.id}`),button('Notifications','notifications')],
      ...(starter?[[button('Disable starter QA search',`filter ${starter.id} enabled off`)]]:[]),
      [edit('Role and skills','profession'),edit('Location and setup','place')],
      [edit('Minimum salary','pay'),edit('More filters','advanced')],
      [edit('Name','name'),edit(search.enabled?'Disable search':'Enable search','enabled '+(search.enabled?'off':'on'))],
      ...(search.keywords.join('|')==='QA Engineer|Manual QA|Quality Assurance|QA Tester|Senior QA'?
        [[edit(words(this.store.config().language,'Try expanded QA in a copy','Расширить QA в копии','Разшири QA в копие'),'qaCopy')]]:[]),
      [edit('Duplicate search','copy')],
      [button('Delete search',`remove ${search.id}`)],
      [button('All searches','filters'),button('Main menu','menu')]
    ));
  }

  salaryOptions(search,value) {
    const [currency,period,kind,enter]=(value||'').split('.');
    const action=option=>`filter ${search.id} pay ${option}`;
    const rows=(options,prefix='')=>options.map(([code,label])=>button(label,action(prefix+code)));
    const back=[backToSearch(search.id)];
    const current='Minimum salary: '+filterValue(search,'salary')+'\n';
    if(!currency) return this.showControls(current+'Choose currency.',keyboard(
      rows([['EUR','EUR'],['USD','USD'],['GBP','GBP']]),
      [button('Other or advanced',`filter ${search.id} salary`),button('Clear',`filter ${search.id} salary off`)],back));
    if(!period) return this.showControls(current+'Choose pay period.',keyboard(
      rows([['month','Monthly'],['year','Yearly'],['hour','Hourly']],currency+'.'),back));
    if(!kind) return this.showControls(current+'Choose salary type.',keyboard(
      rows([['net','Take-home'],['gross','Before tax']],currency+'.'+period+'.'),back));
    if(enter||!(/^[A-Z]{3}$/.test(currency)&&['month','year','hour'].includes(period)&&['gross','net'].includes(kind)))
      throw Error('Choose a valid salary option.');
    const prompt=this.replies.send(`Reply with a positive amount in ${currency} per ${period} (${kind}). Example: 2800. /cancel to go back.`,
      {force_reply:true,input_field_placeholder:'2800'});
    this.session.save({filterInput:{id:search.id,field:'salary',suffix:[currency,period,kind].join(' '),messageId:prompt.message_id}});
  }

  editChoices(search,field,selection) {
    const location=field==='regions';
    const options=location?regions:workModes;
    const values=selection===undefined ? (location ? search.regions||[] :
      search.modes?.length ? search.modes : search.mode!=='any'&&search.mode ? [search.mode] : []) :
      selection.split(',').filter(Boolean);
    const action=(operation,list)=>`filter ${search.id} ${field} ${operation}:${list.join(',')}`;
    const explanation=location?'Saving regions replaces custom locations.':'No selection means all work setups.';
    return this.showControls(`${location?'Regions':'Work setup'}\nChoose any combination. ${explanation}`,keyboard(
      ...Object.entries(options).map(([key,title])=>[button((values.includes(key)?'✓ ':'')+title,action('pick',toggleChoice(values,key)))]),
      [button('Save changes',action('save',values))],[backToSearch(search.id)]));
  }

  editFilter(args,cb) {
    const [id,field,value,...extra]=args.split(/\s+/);
    const search=this.store.get('searches',id);
    if(!search) return this.showFilters();
    if(!field) return this.showFilter(search);
    if((field==='copy'||field==='qaCopy')&&cb) {
      if(this.store.all('searches').length>=20) throw Error('Limit: 20 searches');
      const {id:original,...settings}=search;
      const copy={...settings,name:settings.name.slice(0,73)+' (copy)',enabled:false};
      if(field==='qaCopy') copy.keywords=qaTitles;
      const next=this.store.add('searches',copy);
      return this.showFilter({...copy,id:next},'Copy created. Enable it when ready.\n\n');
    }
    const groups={profession:['role','keywords','skills','levels'],place:['regions','locations','mode','remoteFrom'],
      advanced:['exclude','scope','mobility','unknown']};
    if(Object.hasOwn(groups,field)) {
      const fields=groups[field];
      const label=k=>k==='regions'?'Regions':(textFields[k]||choiceFields[k]).label;
      const value=k=>k==='regions'?labels(search.regions||[],regions):k==='locations'?search.locations.join(', '):filterValue(search,k);
      return this.showControls(search.name+'\n'+fields.map(k=>label(k)+': '+String(value(k)||'Any').slice(0,240)).join('\n'),
        keyboard(...fields.map(k=>[button(label(k),`filter ${id} ${k}`)]),[backToSearch(id),button('Main menu','menu')]));
    }
    if(field==='pay') return this.salaryOptions(search,value);
    if(field==='mode'||field==='regions') {
      if(!value) return this.editChoices(search,field);
      if(!cb||!value.includes(':')) throw Error('Use the selection buttons.');
      const [op,selection]=value.split(':');
      if(op==='pick') return this.editChoices(search,field,selection);
      if(field==='regions') setField(search,'regions',selection||'-');
      else {
        const modes=selection.split(',').filter(Boolean);
        search.mode=modes.length===1?modes[0]:'any';
        search.modes=modes.length===3?[]:modes;
      }
      return this.saveFilter(search);
    }
    const isText=Object.hasOwn(textFields,field);
    const isChoice=Object.hasOwn(choiceFields,field);
    if(!isText&&!isChoice||extra.length) throw Error('Choose a field using /filters.');
    if(value) {
      if(isText&&value!==textFields[field].clear) throw Error('Reply to the bot with a value.');
      return this.saveFilter(setField(search,field,value));
    }
    if(isChoice) {
      const {label,values}=choiceFields[field];
      return this.showControls(`${label}\nCurrent: ${filterValue(search,field)}`,keyboard(
        ...Object.entries(values).map(([key,title])=>[button(title,`filter ${id} ${field} ${key}`)]),
        [backToSearch(id)]
      ));
    }
    const {label,example,clear}=textFields[field];
    let controls,controlsId;
    if(clear) {
      const reset=dialogKeyboard(keyboard(
        [button('Clear',`filter ${id} ${field} ${clear}`),backToSearch(id)]
      ));
      const message=this.replies.send('Clear this field or enter a new value below.',reset.markup);
      controls=reset.controls;
      controlsId=message.message_id;
    }
    const current=String(filterValue(search,field)??'Not set').slice(0,500);
    const prompt=this.replies.send(`${label}\nCurrent: ${current}\n\nReply to this message. Example: ${example}\nCancel: /cancel`,{
      force_reply:true,
      input_field_placeholder:example
    });
    this.session.save({filterInput:{id,field,messageId:prompt.message_id},controls,controlsId});
  }

  saveFilter(search) {
    this.store.put('searches',search.id,search);
    this.session.clear();
    return this.showFilter(search,'Changes saved.\n\n');
  }

  handle(msg,cb,validation,tg) {
    let text=msg.text;
    if(!text) return;
    if(text.length>6500) return this.replies.send('Message too long. Maximum 6500 characters.');
    const reply=msg.reply_to_message?.message_id;
    const input=this.session.state?.applicationInput;
    if(input&&!text.startsWith('/')) {
      if(reply!==input.messageId||!text.trim()||text.trim().length>600)
        return this.replies.send('Reply to the original prompt with 1–600 characters or /cancel.');
      if(!this.store.application(input.id)) {
        this.session.clear();
        return this.replies.send('Application not found. Use /track.');
      }
      this.store.updateApplication(input.id,{[input.field]:text.trim()==='-'?'':text.trim()});
      return tracker(this,input.id);
    }
    const boardPrompt=this.session.state?.boardPrompt;
    if(boardPrompt) {
      if(!text.startsWith('/')) {
        if(reply!==boardPrompt || !/^https:\/\//i.test(text.trim())) {
          return this.replies.send('Reply to the prompt with a link or send /cancel.');
        }
        text='/source '+text.trim();
      }
      this.session.clear();
    }
    if(this.draft&&!text.startsWith('/')) {
      if(reply && reply!==this.draft.messageId) {
        return this.replies.send('Reply to the latest question or send /cancel.');
      }
      return this.draftText(text);
    }
    if(this.filterInput&&!text.startsWith('/')) {
      const {id,field,messageId}=this.filterInput;
      if(!messageId||reply!==messageId) {
        return this.replies.send('Reply to the latest prompt or send /cancel.');
      }
      const search=this.store.get('searches',id);
      if(!search) {this.session.clear();return this.showFilters();}
      const value=text.trim();
      try {
        if(!value) throw Error('Enter a value.');
        if(field==='quickSalary'&&this.session.state.browse?.searchId===search.id){
          if(!/^[1-9]\d{0,8}$/.test(value)) throw Error(words(this.store.config().language,
            'Enter a positive whole number.','Введите целое число больше нуля.','Въведете положително цяло число.'));
          this.session.state.browse.draftFilters.pay=Number(value);
          return results(this,'quickfilter');
        }
        const suffix=this.filterInput.suffix;
        if(suffix&&!(Number(value)>0)) throw Error('Enter a positive amount.');
        setField(search,field,suffix?value+' '+suffix:value);
      }catch(e) {
        return this.replies.send(`${e.message}\nReply to the original prompt again or send /cancel.`);
      }
      return this.saveFilter(search);
    }
    const m=text.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
    if(!m) return this.replies.send('Choose an action below.',this.store.role==='owner'?menu:memberMenu);
    let cmd=m[1].toLowerCase(), args=(m[2]||'').trim(),out='';
    if(!permitted(this.store.role,cmd,Boolean(cb))) {
      return this.replies.send('Command unavailable. See /help for your options.');
    }
    const owner=this.store.role==='owner';
    try {
      if(cmd==='menu'&&this.session.state?.browse?.route) return dashboard(this,'',this.session.state.browse);
      if(['start','menu','filters','searches','add','find','incomplete','saved','applied','sources','set','remove'].includes(cmd)) {
        this.session.clear();
      }
      if(cmd==='display') return displaySettings(this,cb?args:'');
      if(cmd==='results'&&cb) return results(this,args);
      if(cmd==='language'){
        if(['en','ru','bg'].includes(args)) this.store.patch({language:args});
        const lang=this.store.config().language||'en';
        return this.replies.send(tr(lang,'Language')+' · '+lang,keyboard(
          [button('English','language en'),button('Русский','language ru'),button('Български','language bg')],[button('Main menu','menu')]));
      }
      if(cmd==='cv') return cv(this,args,validation,msg,tg);
      if(cmd==='coach') return coach(this,args,validation);
      if(cmd==='stats') return analytics(this,args);
      if(cmd==='calendar') return calendar(this,args);
      if(cmd==='follow') return follow(this,args);
      if(cmd==='folder') return organize(this,args);
      if(cmd==='diagnose'){
        const s=this.store.get('searches',args);
        if(!s) throw Error('Use /diagnose SEARCH_ID');
        const d=this.store.catalog(s,1,5,'','match','diagnose');
        const lines=[s.name+' · '+d.total+' checked','Confirmed: '+d.confirmed,'Missing details: '+d.partial,
          'Excluded by profile: '+d.profile,'Additional matches per independent change:',
          ...Object.entries(d.counts).map(([k,n])=>k+' +'+n),
          'Synonyms: '+(s.synonyms?'on':'off'),'Rules: '+(s.rules||[]).map(r=>(r.negative?'!':'')+r.words.join(' | ')).join(' & '),
          '/set '+s.id+' synonyms on','/set '+s.id+' rules Java | Python & !Lead'];
        return this.showControls(lines.join('\n'),keyboard([button('Edit search','filter '+s.id),button('Missing details','incomplete '+s.id)]));
      }
      if(cmd==='rank') return ranking(this,args);
      if(cmd==='career') return career(this,args);
      if(cmd==='availability'&&cb){
        const job=this.store.getJob(args);
        if(!job) throw Error('Job unavailable');
        if(!validation) return {defer:()=>checkListing(job)};
        return this.replies.send(validation.response,keyboard([button('View job','job show '+args)]));
      }
      if(cmd==='refreshnew'){this.session.clear();return browse(this,'new',args);}
      if(cmd==='new'&&!cb) this.session.clear();
      if(cmd==='track') return tracker(this,cb?args:'');
      if(cmd==='companies') return companies(this,cb?args:'');
      if(cmd==='weekly') return weekly(this,cb?args:'');
      if(cmd==='admin'&&owner) return this.replies.send('Manage Job Scout',adminMenu);
      if(cmd==='setup') {
        if(this.store.all('searches').length>=20) throw Error('Limit: 20 searches');
        if(!Object.hasOwn(templates,args)) return this.chooseTemplate();
        const [name,keywords]=templates[args];
        const draft={guided:true,step:'keywords',search:{...defaultSearch,name:args==='custom'?'':name,
          keywords,regions:[],modes:[],...(args==='qa'?{role:'qa'}:{})}};
        return this.showDraft(args==='qa'?'QA job titles selected. Enter different keywords or continue.':'',false,draft);
      }
      if(cmd==='addcompany') {
        const prompt=this.replies.send('Reply with an Ashby, Greenhouse, Lever or SmartRecruiters board URL.',{force_reply:true});
        this.session.save({boardPrompt:prompt.message_id});
        return;
      }
      if(cmd==='start') return this.replies.send(
        'Welcome to Job Scout!\n\nFind jobs, save promising roles and track your applications. New accounts start with a QA search. Choose a profession to create your own.\n\n'+memberIntro,
        keyboard([button('Set up my search','setup')],[button('Browse jobs','find'),button('How it works','help')],[button('Language','language')],[button('Main menu','menu')]));
      if(cmd==='menu'||cmd==='hub') return dashboard(this,args);
      if(cmd==='best') return browse(this,cmd,args);
      if(cmd==='filters'||(cb&&cmd==='searches')) return this.showFilters();
      if(owner&&cb&&cmd==='filter'&&/^\d+ dropSource$/.test(args)) {
        this.session.clear();
        this.store.remove('sources',Number(args.split(' ')[0]));
        return this.replies.send('Source removed. /sources');
      }
      if(cmd==='filter') return this.editFilter(args,cb);
      if(cmd==='draft'&&cb) return this.draftAction(args,msg.message_id);
      if(['allow','revoke','users'].includes(cmd)) out=manageAccess(this.store,cmd,args);
      else if(cmd==='help') out=['ru','bg'].includes(this.store.config().language)?localizedHelp(this.store.config().language,owner):owner?help:memberHelp;
      else if(cmd==='cancel'){
        if(this.filterInput?.field==='quickSalary'&&this.session.state?.browse) return results(this,'quickfilter');
        if(input&&this.store.application(input.id)) return tracker(this,input.id);
        if(this.draft) {
          this.session.clear();
          return this.showFilters('Search cancelled.\n\n');
        }
        const search=this.filterInput&&this.store.get('searches',this.filterInput.id);
        this.session.clear();
        if(search) return this.showFilter(search,'Input cancelled.\n\n');
        out='Input cancelled.';
      }
      else if(cmd==='searches') out=this.store.all('searches').map(s=>`${s.id}. ${s.name} [${s.enabled?'on':'off'}]\nKeywords: ${s.keywords.join(', ')}\nExclude: ${s.exclude.join(', ')||'—'}\nLocations: ${filterValue(s,'locations')}; seniority: ${s.levels.join(', ')||'any'}\nFormat: ${filterValue(s,'mode')}; field: ${s.scope}; unknown: ${s.unknown}\nSalary: ${s.salaryMin?`${s.salaryMin} ${s.salaryCurrency} ${s.salaryPeriod} ${s.salaryKind}`:'any amount'}`).join('\n\n')||'No searches. /add Name | keywords';
      else if(cmd==='add') {
        if(!args) {
          if(this.store.all('searches').length>=20) throw Error('Limit: 20 searches');
          const draft={step:'name',search:{...defaultSearch,name:'',keywords:[],regions:[],modes:[]}};
          return this.showDraft('',false,draft);
        }
        else {const [name,words,...extra]=args.split('|').map(x=>x.trim());if(extra.length||!name||name.length>80||!list(words||'').length)throw Error('Format: /add QA Sofia | QA Engineer, Manual QA');if(this.store.all('searches').length>=20)throw Error('Limit: 20 searches');const id=this.store.add('searches',{...defaultSearch,name,keywords:list(words)});out=`Created search ${id}. Searches: /set ${id} locations Sofia, London\nApplies to new jobs. See existing jobs with: /preview ${id}`;}
      } else if(cmd==='set') {
        const match=args.match(/^(\d+)\s+(\w+)\s+([\s\S]+)$/);if(!match)throw Error('Format: /set ID field value');const [,id,field,value]=match,s=this.store.get('searches',id);if(!s)throw Error('Search not found');this.store.put('searches',id,setField(s,field,value.trim()));out='Search saved. /searches';
      } else if(cmd==='remove') {
        const [id,confirm]=args.split(/\s+/);
        const search=this.store.get('searches',id);
        if(!search) throw Error('Search not found');
        if(!cb||confirm!=='confirm') return this.showControls(
          `Delete “${search.name}”? Saved jobs and applications will stay in your lists.`,
          keyboard([button('Confirm deletion',`remove ${search.id} confirm`)],[button('Cancel',`filter ${search.id}`)]));
        this.store.remove('searches',search.id);
        out='Search deleted.';
        if(cb) return this.showFilters(out+'\n\n');
      }
      else if(cmd==='sources') out=sourcePage(this.store,args,cmd,s=>{
        const url=careerSite(s);
        return `${s.id}. ${s.name} (${s.type}) — ${s.enabled?'on':'off'}${s.private?' · private':''}${s.boardScope?' · '+s.boardScope:''}${url?'\n'+url.slice(0,200):''}`;
      })+'\n\nAdd: /source email, /source greenhouse board_token, /source lever company_slug, /source ashby company_slug, /source adzuna gb QA Engineer\n/source dou · /source teamtailor utorg · /source himalayas BG QA\nDEV.BG: /source enable 1\nHTML: /help';
      else if(cmd==='source') {
        let [type,arg,region,...rest]=args.split(/\s+/);
        const byUrl=/^https:\/\//i.test(args);
        if(byUrl) {
          const board=boardFromUrl(args);
          type=board.type;arg=board.board;region=board.region==='eu'?'eu':undefined;rest=[];
        }
        if(['enable','disable','remove'].includes(type)) {
          const s=this.store.get('sources',arg);if(!s||region)throw Error('Enter a valid source ID');
          if(type==='remove') return this.showControls(`Remove source “${s.name}”? This may retire jobs.`,
            keyboard([button('Confirm removal',`filter ${s.id} dropSource`)],[button('Cancel','menu')]));
          else this.store.put('sources',arg,{...s,enabled:type==='enable'});
          out='Source updated. /sources';
        } else {
          let s={type,enabled:true,failures:0,nextTry:0};
          if(type==='devbg'||type==='email') {if(arg)throw Error('This command takes no arguments');if(this.store.all('sources').some(x=>x.type===type))throw Error('Source already exists. Enable with /source enable ID');s.name=type==='email'?'Email alerts':'DEV.BG QA';}
          else if(Object.hasOwn(boards,type)) {if(!validBoard(arg)||rest.length||region&&!(type==='lever'&&region==='eu'))throw Error('Expected board token / company slug, optional eu for Lever');Object.assign(s,{board:arg,region:region||'global',name:`${type}: ${arg}`});}
          else if(['dou','teamtailor','himalayas'].includes(type)) Object.assign(s,europeSource(type,[arg,region,...rest].filter(Boolean)));
          else if(type==='pages') {
            const source=this.store.get('sources',arg),pages=Number(region);
            if(source?.type!=='adzuna'||rest.length||!Number.isInteger(pages)||pages<1||pages>5) throw Error('/source pages ID 1–5 for Adzuna');
            this.store.put('sources',source.id,{...source,pages,cursor:null});
            return this.replies.send(`Adzuna: up to ${pages} pages per scan.`);
          }
          else if(type==='adzuna') {
            const query=[region,...rest].join(' ').trim();
            if(!/^[a-z]{2}$/.test(arg||'')||!query||query.length>120) throw Error('Format: /source adzuna gb QA Engineer');
            Object.assign(s,{market:arg,query,name:`Adzuna ${arg.toUpperCase()}: ${query}`});
          }
          else if(type==='html') {const [name,url,selector,...extra]=args.slice(4).split('|').map(x=>x.trim());if(extra.length||!name||!url||!selector||selector.length>200)throw Error('Format: /source html Name | https://host/path | a.job-link');checkUrl(url);Object.assign(s,{name,url,selector});}
          else throw Error('Types: devbg, email, greenhouse, lever, ashby, smartrecruiters, adzuna, dou, teamtailor, himalayas, html');
          if(this.store.all('sources').filter(source=>!source.catalog).length>=100)throw Error('Limit: 100 custom sources');
          if(this.store.all('sources').some(x=>sameSource(x,s)))throw Error('Source already added');
          if(byUrl && !validation) return {board:s};
          if(validation?.error) throw validation.error;
          const result=validation?.result;
          const id=result ? this.store.importBoard(s,result) : this.store.add('sources',s);
          out=`Source ${id} added.`+(result?' Catalog updated.':' Scan: /scan');
          if(result) {
            const searches=this.store.all('searches');
            out+=`\nAvailable jobs: ${result.jobs.length}. Matches: ${result.jobs.filter(j=>searches.some(filter=>matches(j,filter))).length}.`;
          }
        }
      } else if(cmd==='interval') {const n=Number(args);if(!Number.isInteger(n)||n<30||n>1440)throw Error('Interval must be an integer from 30 to 1440 minutes');this.store.patchBot({interval:n,nextScan:Date.now()+n*60000});out=`Interval: ${n} minutes.`;}
      else if(cmd==='quiet') {if(args!=='off'&&!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(args))throw Error('Format: /quiet 22:00-08:00 or /quiet off');if(args!=='off'&&args.slice(0,5)===args.slice(6))throw Error('Start and end times must differ');this.store.patch({quiet:args});out='Quiet hours saved. Scans continue and alerts wait in your queue.';}
      else if(cmd==='timezone') {try{new Intl.DateTimeFormat('en',{timeZone:args}).format();}catch{throw Error('Enter an IANA time zone, for example Europe/Sofia');}this.store.patch({timezone:args});out='Time zone saved.';}
      else if(cmd==='notifications') return notificationPanel(this.store,this.replies);
      else if(cmd==='schedule') {
        const [field,value]=args.split(/\s+/);
        if(field==='weekdays') this.store.patch({weekdaysOnly:!this.store.config().weekdaysOnly});
        else if(field==='digest'&&value) {
          if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('Use /schedule digest HH:MM.');
          this.store.patch({digestTime:value});
        } else {
          const options={
            digest:['Daily delivery starts at this local time after quiet hours. For other times use /schedule digest HH:MM','schedule digest',['07:00','09:00','12:00','18:00']],
            quiet:['Choose quiet hours or enter /quiet HH:MM-HH:MM.','quiet',['22:00-08:00','21:00-09:00','23:00-07:00','off']],
            zone:['Choose your time zone or enter /timezone Area/City.','timezone',['Europe/Sofia','Europe/London','Europe/Berlin','America/New_York','UTC']],
          };
          if(!Object.hasOwn(options,field)) return notificationPanel(this.store,this.replies);
          const [label,action,values]=options[field];
          return this.replies.send(label,keyboard(...values.map(v=>[button(v,action+' '+v)]),
            [button('Back','notifications'),button('Main menu','menu')]));
        }
        return notificationPanel(this.store,this.replies);
      }
      else if(cmd==='delivery') {
        if(!['instant','daily'].includes(args)) throw Error('/delivery instant or /delivery daily');
        if(this.store.config().paused) {
          this.store.patch({deliveryMode:args});
          return this.replies.send('Frequency saved. Alerts remain paused.',keyboard([button('Resume','resume'),button('Notifications','notifications')]));
        }
        const seeded=this.store.configureDelivery({deliveryMode:args});
        out=args==='daily'?'Daily digest enabled. Delivery starts at '+(this.store.config().digestTime||'09:00')+' local time.':'Instant alerts enabled.';
        if(seeded) out+=` Jobs added to queue: ${seeded}.`;
      }
      else if(['pause','resume','toggle'].includes(cmd)) {
        const paused=cmd==='toggle' ? this.store.deliveryEnabled && !this.store.config().paused : cmd==='pause';
        if(paused) {
          this.store.patch({paused:true});
          out='Alerts paused. To resume use /resume.';
        } else {
          const seeded=this.store.configureDelivery({});
          out='Alerts enabled.'+(seeded?` Jobs added to queue: ${seeded}.`:'');
        }
      }
      else if(cmd==='profile') {if(!args||args.length>6000)throw Error('Describe your experience after /profile (up to 6000 characters). Omit your phone number and address');this.store.patch({profile:args==='clear'?'':args});out='Profile saved locally. /ai on enables scoring via Ollama.';}
      else if(cmd==='ai') {if(!['on','off'].includes(args))throw Error('/ai on or /ai off');this.store.patch({ai:args==='on'});out='AI '+args+'. Install Ollama on the bot host and use /profile to describe your experience.';}
      else if(cmd==='version') out=`Job Scout ${build.version}`;
      else if(['find','preview','incomplete','new','day','week','saved','applied'].includes(cmd)) return browse(this,cmd,args);
      else if(cmd==='job'&&cb) return jobCard(this,args);
      else if(cmd==='feedback'&&cb) {
        const [reason,id]=args.split(' ');
        if(!this.store.hideReason(id,reason)) throw Error('This job has already been restored.');
        return this.replies.send('Reason saved.',keyboard([button('Undo hide',`job unhide ${id}`),button('Main menu','menu')]));
      }
      else if(cmd==='metrics') {
        out=metricsReport(this.store.metrics.snapshot(),this.store.queueSnapshot(this.botId,this.updateId));
      }
      else if(cmd==='status') {
        const c=this.store.config(), stat=this.store.stats();
        out=`Job Scout ${build.version}\nAlerts: ${c.paused?'paused':'on'} · scan: ${this.engine.busy?'running':'idle'}\nInterval: ${this.store.botConfig().interval} min · time zone: ${c.timezone}\nQuiet hours: ${c.quiet} · AI: ${c.ai?'on':'off'}\nJobs: ${stat.jobs}; queued: ${stat.pending}\n`;
        const {used,limit}=this.store.usage();
        out+=`Daily AI requests: ${used}/${limit}. Resets at 00:00 UTC.\n`;
        if(this.engine.delivery?.ai?.retryAt>Date.now()) out+='AI temporarily unavailable. Jobs are delivered without scores.\n';
        if(this.botId) {
          const counts=this.store.updates.counts(this.botId);
          out+=`Command log • errors: ${counts.failed||0}, unconfirmed replies: ${counts.uncertain||0}\n`;
        }
        out+=sourcePage(this.store,args,cmd,s=>`\n${s.id}. ${s.name} [${s.enabled?'on':'off'}]\nLast success: ${s.lastSuccess?new Date(s.lastSuccess).toISOString():'never'}; jobs: ${s.lastCount??'—'}; new: ${s.lastAdded??'—'}; queued: ${s.lastQueued??'—'}${s.error?'\nError: '+s.error:''}${s.nextTry>Date.now()?'\nNext retry after: '+new Date(s.nextTry).toISOString():''}${s.warning?'\nWarning: '+s.warning:''}`);
      } else if(cmd==='coverage') {
        const lang=this.store.config().language;
        out=sourcePage(this.store,args,cmd,s=>{
          const week=this.store.week(s.id);
          const queries=Object.values(s.cursor?.queries||{});
          const progress=queries.length ? ` · queries completed in the last successful scan: ${queries.filter(q=>q.finished).length}/${queries.length}` : '';
          return `${s.id}. ${s.name} · ${tr(lang,sourceHealth(s))} · scans: ${week.scans}, errors: ${week.errors}, empty: ${week.empty}, new: ${week.added}, queued: ${week.queued}, missing work setup: ${week.missing}/${week.received}${progress}`;
        });
      } else if(cmd==='scan') {
        if(this.engine.busy) out='Scan already in progress. Please wait';
        else if(!this.engine.hasActiveSearches({manual:true})) out='No active searches. Create or enable one.';
        else if(this.store.botConfig().manualAfter>Date.now()) out='Wait one minute between manual scans.';
        else {
          this.replies.scan=true;
          this.replies.send('Starting scan. Results will follow in a separate message.');
          return;
        }
      } else out='Unknown command. /help';
    } catch(e) {
      // Storage failures must roll back the command and its reply together.
      if(this.botId && e.code?.startsWith('ERR_SQLITE')) throw e;
      out=e.message;
    }
    // Split long status/search lists at line boundaries rather than silently truncate.
    const footer=keyboard([...(owner&&['metrics','status','sources','users','coverage'].includes(cmd)?[button('Back','admin')]:[]),
      ...(['quiet','timezone','pause','resume','delivery'].includes(cmd)?[button('Notifications','notifications')]:[]),button('Main menu','menu')]);
    for(let start=0;start<out.length;start+=3800) this.replies.send(out.slice(start,start+3800),start+3800>=out.length?footer:undefined);
  }
}
