import { Replies, confirmReply, sendReply } from './services/replies.js';
import { duration, metricsReport } from './services/metrics.js';
import { dialogAction, dialogKeyboard } from './services/dialogs.js';
import { resolveUser, permitted, manageAccess } from './services/access.js';
import { defaultSearch, list, evaluate, matches } from './core.js';
import { boards, boardFromUrl, validBoard, careerSite, sameSource } from './boards.js';
import build from '../package.json' with { type: 'json' };
import { checkUrl } from './net.js';
import { menu, memberMenu, jobActions, jobMessage } from './telegram.js';
const memberIntro='Поиск по публичному каталогу. Настройте свои фильтры и выберите режим через /notifications. При включении уведомлений ключевые слова могут передаваться сайтам работодателей для поиска.';
const memberHelp=`${memberIntro}
/menu — меню
/find — найти вакансии
/searches — мои поиски и их номера
/filters — изменить фильтры
/add — создать поиск
/set ID поле значение — изменить поиск
/remove ID — удалить поиск
/saved — сохранённые вакансии
/applied — мои отклики
/cancel — отменить ввод
/version — версия бота
/notifications — очередь и выбор режима
/delivery instant или /delivery daily — включить уведомления
/pause и /resume — приостановить или включить
/quiet 22:00-08:00 или /quiet off
/timezone Europe/Sofia — часовой пояс`;
export const help=`Команды (значения без угловых скобок):
/menu — меню
/allow ID — дать доступ к публичному каталогу (сбор почты приостановится)
/revoke ID — отозвать доступ
/users — список участников
/searches — поиски
/filters — открыть редактор фильтров
/add — создать фильтр по шагам
/add Название | фраза 1, фраза 2
/set ID поле значение
/remove ID — удалить поиск
/sources [страница] — источники
/source devbg
/source email
/source greenhouse board_token
/source lever company_slug [eu]
/source ashby company_slug
/source https://jobs.ashbyhq.com/company — подключить компанию по ссылке
/source smartrecruiters company
/source pages ID 3 — лимит страниц Adzuna за обход (1–5)
/coverage — статистика источников за неделю
/source adzuna gb QA Engineer — поиск по рынку и фразе
/source html Название | https://host/path | a.job-link
/source enable ID / disable ID / remove ID
/interval 60 — проверка каждые 60 минут (30–1440)
/quiet 22:00-08:00 или /quiet off
/timezone Europe/Sofia
/pause /resume
/delivery instant | daily — режим уведомлений
/notifications — моя очередь и режим доставки
/scan — проверить сейчас (с учётом backoff источников)
/status [страница] — ошибки и очередь
/metrics — задержки, очереди и ресурсы
/version — версия бота
/find ID [страница] [слова] — поиск по каталогу
/preview ID — первая страница каталога
/saved — сохранённые вакансии
/applied — история откликов
/profile текст — профиль для локального ИИ
/ai on или /ai off
/cancel — отменить ввод

Поля /set: keywords, exclude, locations, regions, remoteFrom, mobility, levels, mode, scope, salary, unknown, enabled, name.
Пример: /set 1 keywords QA Engineer, Manual QA
/set 1 exclude Automation, Lead
/set 1 locations Sofia, София
/set 1 regions eea
/set 1 remoteFrom BG
/set 1 mobility relocation
/set 1 mode any
/set 1 scope title
/set 1 salary 2800 EUR month net
/set 1 unknown allow
Справочник: docs/SETUP_RU.md`;

const textFields = {
  name: {label:'Название', example:'QA Sofia'},
  keywords: {label:'Ключевые фразы', example:'QA Engineer, Manual QA'},
  skills: {label:'Желательные навыки', example:'Playwright, SQL',clear:'-'},
  exclude: {label:'Исключения', example:'Automation, Lead', clear:'-'},
  locations: {label:'Локации', example:'Sofia, София', clear:'-'},
  remoteFrom: {label:'Удалённо из страны', example:'BG', clear:'-'},
  levels: {label:'Уровни', example:'junior, middle, senior', clear:'-'},
  salary: {label:'Минимальная зарплата', example:'2800 EUR month net', clear:'off'}
};
const choiceFields = {
  role: {label:'Профессия',values:{any:'Любая',qa:'QA и тестирование'}},
  mobility: {label:'Релокация и виза', values:{any:'Без ограничения',relocation:'Поддержка релокации',visa:'Визовое спонсорство'}},
  mode: {label:'Формат работы', values:{any:'Любой', remote:'Удалённо', hybrid:'Гибрид', onsite:'В офисе'}},
  scope: {label:'Где искать фразы', values:{title:'В названии', all:'В названии и описании'}},
  unknown: {label:'Если данных о вакансии мало', values:{allow:'Показывать вакансию', reject:'Пропускать вакансию'}},
  enabled: {label:'Состояние поиска', values:{on:'Включён', off:'Выключен'}}
};
const button = (text, callback_data) => ({text,callback_data});
const keyboard = (...rows) => ({inline_keyboard:rows});
function notificationPanel(user,replies) {
  const c=user.config();
  const enabled=user.deliveryEnabled && !c.paused;
  const mode=c.deliveryMode==='daily'?'подборка с 09:00':'сразу';
  const state=!user.deliveryEnabled?'выключены':c.paused?'на паузе':mode;
  const lines=[`Уведомления: ${state}`,`Часовой пояс: ${c.timezone}`,`Тихие часы: ${c.quiet}`,
    `В очереди: ${user.stats().pending}`];
  const oldest=user.oldestPending();
  if(oldest!=null) lines.push('Самая старая вакансия ждёт '+duration(Date.now()-oldest)+'.');
  if(user.role==='member') {
    const {used,limit}=user.usage();
    lines.push(`Обращения к каталогу за сутки: ${used}/${limit}. Сброс в 00:00 UTC.`);
  }
  if(!user.deliveryEnabled) lines.push('При включении — до 10 свежих совпадений, затем новые вакансии. Ключевые слова могут передаваться сайтам работодателей.');
  if(c.deliveryError==='blocked') lines.push('Telegram отклонил отправку. Для возобновления используйте /resume.');
  if(c.deliveryError==='rejected') lines.push('Telegram отклонил сообщение. Проверьте вакансии через /find.');
  if(c.nextDelivery>Date.now()) lines.push('Доставка временно отложена. Бот повторит попытку автоматически.');
  const uncertain=user.uncertainCount();
  if(uncertain) lines.push(`Отправка не подтверждена: ${uncertain}. Проверьте /find. Автоповтор отключён, чтобы избежать дублей.`);
  return replies.send(lines.join('\n'),keyboard(
    [button('Сразу','delivery instant'),button('Ежедневно','delivery daily')],
    [enabled?button('Пауза','pause'):button('Включить','resume'),button('Меню','menu')]
  ));
}
const backToSearch = id => button('К настройкам поиска', `filter ${id}`);
const regions = {eu:'Европа',bulgaria:'Bulgaria',worldwide:'Любая страна',eea:'ЕС/ЕЭЗ'};
const workModes = {remote:'Remote',hybrid:'Hybrid',onsite:'On-site'};
const labels = (values,options) => values.map(value=>options[value]).join(', ');

function sourcePage(store,args,command,format) {
  const page=args?Number(args):1;
  const size=8;
  const sources=store.all('sources');
  if(!Number.isSafeInteger(page)||page<1||page>Math.max(1,Math.ceil(sources.length/size))) throw Error('Такой страницы источников нет.');
  const rows=sources.slice((page-1)*size,page*size).map(format);
  if(page*size<sources.length) rows.push(`Дальше: /${command} ${page+1}`);
  if(page>1) rows.push(`Назад: /${command} ${page-1}`);
  return rows.join('\n');
}

function filterValue(search, field) {
  if(field==='enabled') return choiceFields.enabled.values[search.enabled?'on':'off'];
  if(field==='locations'&&search.regions?.length) return labels(search.regions,regions);
  if(field==='mode'&&search.modes?.length) return labels(search.modes,workModes);
  if(field==='keywords'&&!search.keywords.length) return 'Без ограничения';
  if(field==='salary') {
    return search.salaryMin ? `${search.salaryMin} ${search.salaryCurrency} / ${search.salaryPeriod} (${search.salaryKind})${search.salaryEquivalent?' · месяц/год':''}` : 'Без ограничения';
  }
  if(Object.hasOwn(choiceFields,field)) return choiceFields[field].values[search[field]??'any'];
  return Array.isArray(search[field]) ? search[field].join(', ') || (field==='exclude'?'Нет':'Любые') : search[field];
}

export function setField(s,field,value) {
  if(['keywords','skills','exclude','locations','levels'].includes(field)) {const v=list(value==='-'?'':value);if(field==='keywords'&&!v.length&&s.role!=='qa')throw Error('Нужно хотя бы одно ключевое слово');s[field]=v;}
  else if(field==='regions') {
    const values=list(value==='-'?'':value);
    if(values.some(region=>!Object.hasOwn(regions,region))) throw Error('Регионы: eu (Европа), eea (ЕС/ЕЭЗ), bulgaria, worldwide или -');
    s.regions=values;
    s.locations=[];
  }
  else if(field==='remoteFrom') {
    const country=value.toUpperCase();
    if(value==='-') delete s.remoteFrom;
    else if(/^[A-Z]{2}$/.test(country)&&country!=='ZZ'&&new Intl.DisplayNames('en',{type:'region',fallback:'none'}).of(country)) s.remoteFrom=country;
    else throw Error('Введите код страны из двух букв, например BG, или -');
  }
  else if(field==='name') {if(!value.trim()||value.length>80)throw Error('Название: 1–80 символов');s.name=value;}
  else if(field==='salary') {
    if(value==='off') s.salaryMin=0;
    else {const [amount,currency,period,kind,equivalent,...extra]=value.split(/\s+/);if(extra.length||equivalent&&equivalent!=='equivalent'||!/^\d+(\.\d{1,2})?$/.test(amount)||!Number.isFinite(Number(amount))||!/^[A-Z]{3}$/.test(currency||'')||!['month','year','hour'].includes(period)||!['net','gross'].includes(kind))throw Error('Пример: /set 1 salary 2800 EUR month net [equivalent]; отключить: salary off');Object.assign(s,{salaryMin:Number(amount),salaryCurrency:currency,salaryPeriod:period,salaryKind:kind,salaryEquivalent:Boolean(equivalent)});}
  } else {
    if(!Object.hasOwn(choiceFields,field)||!Object.hasOwn(choiceFields[field].values,value)) throw Error('Неверное поле или значение. /help');
    s[field]=field==='enabled'?value==='on':value;
  }
  if(field==='locations') delete s.regions;
  if(field==='mode') delete s.modes;
  return s;
}
export class Commands {
  constructor(store,tg,engine) { Object.assign(this,{store,tg,engine}); }

  async commandText(msg,cb,session) {
    let text=msg.text;
    if(cb) {
      let action=cb.data;
      // Reject legacy editor buttons as well as obsolete versions of a live message.
      if(/^(dialog|filter|remove|draft)(?:\s|@|$)/i.test(action)) {
        action=dialogAction(session.state,action,msg.message_id);
      }
      const answer={callback_query_id:cb.id};
      if(!action) answer.text='Эта кнопка устарела. Откройте /filters или /add.';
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
      const text=await this.commandText(msg,cb,session);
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
        const result=conversation.handle({...msg,text},cb,validation);
        if(result?.board) return result;
        if(plan.clear) session.clear();
        return plan;
      };
      // Only synchronous work runs inside the journal transaction.
      const apply=commit || (work=>work());
      let plan=apply(()=>run());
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
      .catch(()=>console.error('Ручная проверка не удалась'))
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

  showControls(text, keyboard) {
    const {markup,controls}=dialogKeyboard(keyboard);
    const message=this.replies.send(text,markup);
    this.session.save({controls,controlsId:message.message_id});
    return message;
  }

  showDraft(note='', edit=false, draft=this.draft) {
    const {step,search}=draft;
    if(edit) note=draft.note;
    const action=(title,value)=>button(title,`draft ${value}`);
    const rows=[];
    let prompt;
    if(step==='name') {
      prompt='Дайте название вашему фильтру.';
      if(search.name) prompt+=`\nТекущее название: ${search.name}. Отправьте новое или нажмите «Дальше».`;
      rows.push([action('Отмена','cancel')]);
      if(search.name) rows[0].push(action('Дальше','next'));
    } else {
      if(step==='keywords') {
        prompt='Ключевые слова\nВведите ключевые слова или фразы через запятую. Вакансия должна содержать хотя бы одно из них.';
        if(search.keywords.length) prompt+=`\nТекущий список: ${search.keywords.join(', ').slice(0,240)}`;
        rows.push([action('Профиль QA и тестирования','qa')]);
      } else {
        const location=step==='regions';
        const options=location?regions:workModes;
        prompt=location?'Локация\nВыберите один или несколько регионов. «Любая страна» снимает ограничение по региону.':'Формат работы\nВыберите один или несколько форматов. Повторное нажатие снимает выбор.';
        rows.push(Object.entries(options).map(([key,title])=>action(search[step].includes(key)?`✓ ${title}`:title,key)));
        if(step==='modes') {
          const preview={...search,modes:search.modes.length===Object.keys(workModes).length?[]:search.modes};
          const confirmed=this.store.catalog(preview,1,3);
          const incomplete=this.store.catalog(preview,1,1,'','incomplete');
          prompt+='\n\nПредпросмотр по текущему каталогу\n'+(confirmed.jobs.map(j=>j.title).join('\n')||'Подтверждённых совпадений пока нет.');
          if(incomplete.jobs.length) prompt+='\nЕсть вакансии с неизвестным форматом или регионом.';
        }
      }
      rows.push([action('Отмена','cancel'),action('Назад','back'),action('Дальше','next')]);
      if(step==='keywords') rows.push([action('Пропустить','skip')]);
    }
    const text=note?`${note}\n\n${prompt}`:prompt;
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
      if(step==='name') {
        setField(search,'name',text.trim());
        this.draft.step='keywords';
        return this.showDraft();
      }
      if(step==='keywords') {
        setField(search,'keywords',text.trim());
        delete search.role;
        return this.showDraft('Ключевые слова сохранены в черновике. Нажмите «Дальше».');
      }
      return this.showDraft('Выберите значения кнопками ниже.');
    } catch(e) {
      return this.showDraft(e.message);
    }
  }

  draftAction(action,messageId) {
    const draft=this.draft;
    if(!draft||draft.messageId!==messageId) return;
    if(action==='cancel') {
      this.session.clear();
      return this.showFilters('Создание фильтра отменено.\n\n');
    }
    const {step,search}=draft;
    if(action==='back') {
      draft.step={keywords:'name',regions:'keywords',modes:'regions'}[step]||step;
      return this.showDraft();
    }
    if(step==='name'&&action==='next'&&search.name) {
      draft.step='keywords';
      return this.showDraft();
    }
    if(step==='keywords'&&(action==='next'||action==='skip')) {
      if(action==='next'&&!search.keywords.length&&!search.role) return this.showDraft('Введите ключевые слова или нажмите «Пропустить».');
      if(action==='skip') {search.keywords=[];delete search.role;}
      draft.step='regions';
      return this.showDraft(action==='skip'?'Шаг пропущен.':'');
    }
    if(step==='keywords'&&action==='qa') {
      search.role='qa';search.keywords=[];
      draft.step='regions';
      return this.showDraft('QA, Quality Assurance, Software Tester, Test Automation Engineer и SDET ищутся в названии.');
    }
    if(step==='regions'&&action==='next') {
      const worldwide=!search.regions.length||search.regions.includes('worldwide');
      if(worldwide) search.regions=['worldwide'];
      draft.step='modes';
      return this.showDraft(worldwide?'Поиск будет идти по всем странам мира.':'');
    }
    if(step==='modes'&&action==='next') {
      if(this.store.all('searches').length>=20) return this.showDraft('Лимит: 20 поисков.');
      const allModes=!search.modes.length||search.modes.length===Object.keys(workModes).length;
      const saved={...search,modes:allModes?[]:search.modes};
      const id=this.session.finishDraft(saved);
      const confirmation=allModes?'Фильтр создан. Выбраны все форматы работы: Remote, Hybrid, On-site.':'Фильтр создан.';
      return this.showFilter({...saved,id},confirmation+'\n\n');
    }
    const options={regions,modes:workModes}[step];
    if(options&&Object.hasOwn(options,action)) {
      const selected=search[step];
      if(selected.includes(action)) search[step]=selected.filter(value=>value!==action);
      else if(action==='worldwide') search[step]=['worldwide'];
      else search[step]=[...selected.filter(value=>value!=='worldwide'),action];
      try {
        this.showDraft('',true);
      } catch(e) {
        search[step]=selected;
        throw e;
      }
    }
  }

  showFilters(confirmation='') {
    const searches=this.store.all('searches');
    const prompt=searches.length?'Выберите поиск, чтобы настроить фильтры.':'Поисков пока нет. Добавьте первый поиск.';
    return this.showControls(confirmation+prompt,keyboard(
      ...searches.map(s=>[button(`${s.id}. ${s.name.slice(0,40)}${s.enabled?'':' (выключен)'}`,`filter ${s.id}`)]),
      [button('Добавить поиск','add'),button('Главное меню','menu')]
    ));
  }

  showFilter(search, confirmation='') {
    const fields=[...Object.entries(textFields),...Object.entries(choiceFields)];
    const summary=fields.map(([field,{label}])=>{
      const value=String(filterValue(search,field)??'Не задано');
      return `${label}: ${value.length>240?value.slice(0,239)+'…':value}`;
    });
    const edit = field => button((textFields[field]||choiceFields[field]).label,`filter ${search.id} ${field}`);
    return this.showControls(`${confirmation}Настройки поиска №${search.id}\n\n${summary.join('\n')}\n\nВыберите поле для изменения.`,keyboard(
      [edit('keywords'),edit('exclude')],
      [edit('role'),edit('skills')],
      [edit('locations'),edit('levels')],
      [edit('remoteFrom'),edit('mobility')],
      [button('Найти сейчас',`find ${search.id}`)],
      [edit('mode'),edit('salary')],
      [edit('scope'),edit('unknown')],
      [edit('name'),edit('enabled')],
      [button('Удалить фильтр',`remove ${search.id}`)],
      [button('К списку поисков','filters')]
    ));
  }

  editFilter(args) {
    const [id,field,value,...extra]=args.split(/\s+/);
    const search=this.store.get('searches',id);
    if(!search) return this.showFilters();
    if(!field) return this.showFilter(search);
    const isText=Object.hasOwn(textFields,field);
    const isChoice=Object.hasOwn(choiceFields,field);
    if(!isText&&!isChoice||extra.length) throw Error('Выберите поле в редакторе /filters.');
    if(value) {
      if(isText&&value!==textFields[field].clear) throw Error('Введите значение ответом на сообщение бота.');
      return this.saveFilter(setField(search,field,value));
    }
    if(isChoice) {
      const {label,values}=choiceFields[field];
      return this.showControls(`${label}\nСейчас: ${filterValue(search,field)}`,keyboard(
        ...Object.entries(values).map(([key,title])=>[button(title,`filter ${id} ${field} ${key}`)]),
        [backToSearch(id)]
      ));
    }
    const {label,example,clear}=textFields[field];
    let controls,controlsId;
    if(clear) {
      const reset=dialogKeyboard(keyboard(
        [button('Сбросить',`filter ${id} ${field} ${clear}`),backToSearch(id)]
      ));
      const message=this.replies.send('Можно сбросить значение или ввести новое ниже.',reset.markup);
      controls=reset.controls;
      controlsId=message.message_id;
    }
    const current=String(filterValue(search,field)??'Не задано').slice(0,500);
    const prompt=this.replies.send(`${label}\nСейчас: ${current}\n\nОтветьте на это сообщение. Пример: ${example}\nОтмена: /cancel`,{
      force_reply:true,
      input_field_placeholder:example
    });
    this.session.save({filterInput:{id,field,messageId:prompt.message_id},controls,controlsId});
  }

  saveFilter(search) {
    this.store.put('searches',search.id,search);
    this.session.clear();
    return this.showFilter(search,'Изменение сохранено.\n\n');
  }

  handle(msg,cb,validation) {
    let text=msg.text;
    if(!text) return;
    if(text.length>6500) return this.replies.send('Сообщение слишком длинное. Максимум 6500 символов.');
    const reply=msg.reply_to_message?.message_id;
    const boardPrompt=this.session.state?.boardPrompt;
    if(boardPrompt) {
      if(!text.startsWith('/')) {
        if(reply!==boardPrompt || !/^https:\/\//i.test(text.trim())) {
          return this.replies.send('Ответьте ссылкой на запрос бота или отправьте /cancel.');
        }
        text='/source '+text.trim();
      }
      this.session.clear();
    }
    if(this.draft&&!text.startsWith('/')) {
      if(reply && reply!==this.draft.messageId) {
        return this.replies.send('Ответьте на последний вопрос мастера или отправьте /cancel.');
      }
      return this.draftText(text);
    }
    if(this.filterInput&&!text.startsWith('/')) {
      const {id,field,messageId}=this.filterInput;
      if(!messageId||reply!==messageId) {
        return this.replies.send('Ответьте на последнее сообщение с запросом значения или отправьте /cancel.');
      }
      const search=this.store.get('searches',id);
      if(!search) {this.session.clear();return this.showFilters();}
      const value=text.trim();
      try {
        if(!value) throw Error('Введите значение.');
        setField(search,field,value);
      }catch(e) {
        return this.replies.send(`${e.message}\nОтветьте ещё раз на исходный запрос или отправьте /cancel.`);
      }
      return this.saveFilter(search);
    }
    const m=text.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
    if(!m) return this.replies.send('Используйте /menu или /help.');
    let cmd=m[1].toLowerCase(), args=(m[2]||'').trim(),out='';
    if(!permitted(this.store.role,cmd,Boolean(cb))) {
      return this.replies.send('Команда недоступна. Список доступных команд — /help.');
    }
    const owner=this.store.role==='owner';
    try {
      if(['start','menu','filters','searches','add','find','incomplete','saved','applied','sources','set','remove'].includes(cmd)) {
        this.session.clear();
      }
      if(cmd==='find'&&!args) {
        const searches=this.store.all('searches').filter(s=>s.enabled);
        if(!searches.length) return this.showFilters('Включите или добавьте поиск.\n\n');
        if(searches.length>1) return this.replies.send('Выберите поиск',keyboard(...searches.map(s=>[button(s.name,`find ${s.id}`)])));
        args=String(searches[0].id);
      }
      if(cmd==='addcompany') {
        const prompt=this.replies.send('Пришлите ссылку на доску Ashby, Greenhouse, Lever или SmartRecruiters в ответ на это сообщение.',{force_reply:true});
        this.session.save({boardPrompt:prompt.message_id});
        return;
      }
      if(['start','menu'].includes(cmd)) return this.replies.send(
        owner?'Job Scout · вакансии и отклики':memberIntro,owner?menu:memberMenu);
      if(cmd==='filters'||(cb&&cmd==='searches')) return this.showFilters();
      if(cmd==='filter') return this.editFilter(args);
      if(cmd==='draft'&&cb) return this.draftAction(args,msg.message_id);
      if(['allow','revoke','users'].includes(cmd)) out=manageAccess(this.store,cmd,args);
      else if(cmd==='help') out=owner?help:memberHelp;
      else if(cmd==='cancel'){
        if(this.draft) {
          this.session.clear();
          return this.showFilters('Создание фильтра отменено.\n\n');
        }
        const search=this.filterInput&&this.store.get('searches',this.filterInput.id);
        this.session.clear();
        if(search) return this.showFilter(search,'Ввод отменён.\n\n');
        out='Ввод отменён.';
      }
      else if(cmd==='searches') out=this.store.all('searches').map(s=>`${s.id}. ${s.name} [${s.enabled?'on':'off'}]\nКлючи: ${s.keywords.join(', ')}\nИсключить: ${s.exclude.join(', ')||'—'}\nЛокации: ${filterValue(s,'locations')}; уровни: ${s.levels.join(', ')||'любые'}\nФормат: ${filterValue(s,'mode')}; поле: ${s.scope}; неизвестные: ${s.unknown}\nЗарплата: ${s.salaryMin?`${s.salaryMin} ${s.salaryCurrency} ${s.salaryPeriod} ${s.salaryKind}`:'любой размер'}`).join('\n\n')||'Нет поисков. /add Название | ключи';
      else if(cmd==='add') {
        if(!args) {
          if(this.store.all('searches').length>=20) throw Error('Лимит: 20 поисков');
          const draft={step:'name',search:{...defaultSearch,name:'',keywords:[],regions:[],modes:[]}};
          return this.showDraft('',false,draft);
        }
        else {const [name,words,...extra]=args.split('|').map(x=>x.trim());if(extra.length||!name||name.length>80||!list(words||'').length)throw Error('Формат: /add QA Sofia | QA Engineer, Manual QA');if(this.store.all('searches').length>=20)throw Error('Лимит: 20 поисков');const id=this.store.add('searches',{...defaultSearch,name,keywords:list(words)});out=`Создан поиск ${id}. Фильтры: /set ${id} locations Sofia, София\nОн действует на впервые обнаруженные вакансии. Старые: /preview ${id}`;}
      } else if(cmd==='set') {
        const match=args.match(/^(\d+)\s+(\w+)\s+([\s\S]+)$/);if(!match)throw Error('Формат: /set ID поле значение');const [,id,field,value]=match,s=this.store.get('searches',id);if(!s)throw Error('Поиск не найден');this.store.put('searches',id,setField(s,field,value.trim()));out='Фильтр сохранён. /searches';
      } else if(cmd==='remove') {
        const search=this.store.get('searches',args);
        if(!search) throw Error('Поиск не найден');
        this.store.remove('searches',search.id);
        out='Поиск удалён.';
        if(cb) return this.showFilters(out+'\n\n');
      }
      else if(cmd==='sources') out=sourcePage(this.store,args,cmd,s=>{
        const url=careerSite(s);
        return `${s.id}. ${s.name} (${s.type}) — ${s.enabled?'on':'off'}${s.private?' · личный':''}${s.boardScope?' · '+s.boardScope:''}${url?'\n'+url.slice(0,200):''}`;
      })+'\n\nДобавить: /source email, /source greenhouse board_token, /source lever company_slug, /source ashby company_slug, /source adzuna gb QA Engineer\nDEV.BG: /source enable 1\nHTML: /help';
      else if(cmd==='source') {
        let [type,arg,region,...rest]=args.split(/\s+/);
        const byUrl=/^https:\/\//i.test(args);
        if(byUrl) {
          const board=boardFromUrl(args);
          type=board.type;arg=board.board;region=board.region==='eu'?'eu':undefined;rest=[];
        }
        if(['enable','disable','remove'].includes(type)) {
          const s=this.store.get('sources',arg);if(!s||region)throw Error('Укажите существующий ID источника');
          if(type==='remove')this.store.remove('sources',arg);else this.store.put('sources',arg,{...s,enabled:type==='enable'});
          out='Источник обновлён. /sources';
        } else {
          let s={type,enabled:true,failures:0,nextTry:0};
          if(type==='devbg'||type==='email') {if(arg)throw Error('Эта команда без аргументов');if(this.store.all('sources').some(x=>x.type===type))throw Error('Источник уже есть. Включите через /source enable ID');s.name=type==='email'?'Email alerts':'DEV.BG QA';}
          else if(Object.hasOwn(boards,type)) {if(!validBoard(arg)||rest.length||region&&!(type==='lever'&&region==='eu'))throw Error('Нужен board token / company slug, необязательно eu для Lever');Object.assign(s,{board:arg,region:region||'global',name:`${type}: ${arg}`});}
          else if(type==='pages') {
            const source=this.store.get('sources',arg),pages=Number(region);
            if(source?.type!=='adzuna'||rest.length||!Number.isInteger(pages)||pages<1||pages>5) throw Error('/source pages ID 1–5 для Adzuna');
            this.store.put('sources',source.id,{...source,pages,cursor:null});
            return this.replies.send(`Adzuna: до ${pages} страниц за проверку.`);
          }
          else if(type==='adzuna') {
            const query=[region,...rest].join(' ').trim();
            if(!/^[a-z]{2}$/.test(arg||'')||!query||query.length>120) throw Error('Формат: /source adzuna gb QA Engineer');
            Object.assign(s,{market:arg,query,name:`Adzuna ${arg.toUpperCase()}: ${query}`});
          }
          else if(type==='html') {const [name,url,selector,...extra]=args.slice(4).split('|').map(x=>x.trim());if(extra.length||!name||!url||!selector||selector.length>200)throw Error('Формат: /source html Название | https://host/path | a.job-link');checkUrl(url);Object.assign(s,{name,url,selector});}
          else throw Error('Типы: devbg, email, greenhouse, lever, ashby, smartrecruiters, adzuna, html');
          if(this.store.all('sources').filter(source=>!source.catalog).length>=100)throw Error('Лимит: 100 пользовательских источников');
          if(this.store.all('sources').some(x=>sameSource(x,s)))throw Error('Такой источник уже добавлен');
          if(byUrl && !validation) return {board:s};
          if(validation?.error) throw validation.error;
          const result=validation?.result;
          const id=result ? this.store.importBoard(s,result) : this.store.add('sources',s);
          out=`Источник ${id} добавлен.`+(result?' Каталог обновлён.':' Проверка: /scan');
          if(result) {
            const searches=this.store.all('searches');
            out+=`\nДоступно вакансий: ${result.jobs.length}. Совпадений: ${result.jobs.filter(j=>searches.some(filter=>matches(j,filter))).length}.`;
          }
        }
      } else if(cmd==='interval') {const n=Number(args);if(!Number.isInteger(n)||n<30||n>1440)throw Error('Интервал: целое число от 30 до 1440 минут');this.store.patchBot({interval:n,nextScan:Date.now()+n*60000});out=`Интервал: ${n} минут.`;}
      else if(cmd==='quiet') {if(args!=='off'&&!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(args))throw Error('Формат: /quiet 22:00-08:00 или /quiet off');if(args!=='off'&&args.slice(0,5)===args.slice(6))throw Error('Начало и конец должны отличаться');this.store.patch({quiet:args});out='Тихие часы сохранены. Проверки продолжаются, уведомления ждут в очереди.';}
      else if(cmd==='timezone') {try{new Intl.DateTimeFormat('en',{timeZone:args}).format();}catch{throw Error('Нужен IANA timezone, например Europe/Sofia');}this.store.patch({timezone:args});out='Часовой пояс сохранён.';}
      else if(cmd==='notifications') return notificationPanel(this.store,this.replies);
      else if(cmd==='delivery') {
        if(!['instant','daily'].includes(args)) throw Error('/delivery instant или /delivery daily');
        const seeded=this.store.configureDelivery({deliveryMode:args});
        out=args==='daily'?'Ежедневная подборка включена. Доставка с 09:00 по вашему времени.':'Уведомления о вакансиях отправляются по мере поступления.';
        if(seeded) out+=` В очередь добавлено: ${seeded}.`;
      }
      else if(['pause','resume','toggle'].includes(cmd)) {
        const paused=cmd==='toggle' ? this.store.deliveryEnabled && !this.store.config().paused : cmd==='pause';
        if(paused) {
          this.store.patch({paused:true});
          out='Ваши уведомления приостановлены. Для возобновления — /resume.';
        } else {
          const seeded=this.store.configureDelivery({});
          out='Ваши уведомления включены.'+(seeded?` В очередь добавлено: ${seeded}.`:'');
        }
      }
      else if(cmd==='profile') {if(!args||args.length>6000)throw Error('После /profile отправьте описание опыта (до 6000 символов), без телефона и адреса');this.store.patch({profile:args==='clear'?'':args});out='Профиль сохранён локально. /ai on включает оценку через Ollama.';}
      else if(cmd==='ai') {if(!['on','off'].includes(args))throw Error('/ai on или /ai off');this.store.patch({ai:args==='on'});out='ИИ '+args+'. Требуется Ollama на компьютере/сервере бота; /profile для опыта.';}
      else if(cmd==='version') out=`Job Scout ${build.version}`;
      else if(['find','preview','incomplete'].includes(cmd)) {
        const [id,...parts]=args.split(/\s+/);
        const search=this.store.get('searches',id);
        if(!search) throw Error('Поиск не найден. Формат: /find ID [страница] [слова]');
        const page=/^\d+$/.test(parts[0])?Number(parts.shift()):1;
        if(!Number.isSafeInteger(page)||page<1||page>10000) throw Error('Номер страницы: от 1 до 10000');
        const query=parts.join(' ');
        const partial=cmd==='incomplete',route=partial?'incomplete':'find';
        const {jobs,hasMore}=this.store.catalog(search,page,5,query,partial?'incomplete':'match');
        const lines=jobs.map(job=>{
          const remoteNote=job.evaluation.reasons.join(' · ');
          const date=new Date(job.publishedAt);
          const details=[job.company,job.location,remoteNote,job.publishedAt&&Number.isFinite(date.getTime())?date.toISOString().slice(0,10):''].filter(Boolean).join(' · ');
          const attribution=job.source?.startsWith('Adzuna ')?' · Adzuna':'';
          return `${job.title}\n${details?details+attribution+'\n':attribution?'Adzuna\n':''}${job.applyUrl||job.url}`;
        });
        const rows=[];
        for(const [index,job] of jobs.entries()) rows.push([button(`${index+1}. ${job.title.slice(0,44)}`,`job show ${job.id} ${id}`)]);
        const nav=(label,target)=>button(label,`${route} ${id} ${target}${query?' '+query:''}`);
        const navigation=[...(page>1?[nav('Назад',page-1)]:[]),...(hasMore&&page<10000?[nav('Дальше',page+1)]:[])];
        if(navigation.length&&navigation.every(item=>Buffer.byteLength(item.callback_data)<=64)) rows.push(navigation);
        const toggle=`${partial?'find':'incomplete'} ${id} 1${query?' '+query:''}`;
        if(Buffer.byteLength(toggle)<=64) rows.push([button(partial?'К совпадениям':'С неполными данными',toggle)]);
        const next=hasMore&&page<10000?`\n\nДальше: /${route} ${id} ${page+1}${query?' '+query:''}`:'';
        const last=owner && Math.max(0,...this.store.all('sources').filter(s=>s.enabled).map(s=>s.lastSuccess||0));
        const checked=last?'\nПоследнее обновление источника: '+new Intl.DateTimeFormat('ru',{dateStyle:'short',timeStyle:'short',timeZone:this.store.config().timezone}).format(last):'';
        return this.replies.send(`${search.name}${partial?' · неполные данные':''} · страница ${page}${checked}\n\n${lines.join('\n\n')||'Совпадений на этой странице нет.'}${next}`,keyboard(...rows));
      }
      else if(cmd==='job'&&cb) {
        const [state,id,searchId]=args.split(' ');
        if(state==='show') {
          const job=this.store.getJob(id);
          if(!job) throw Error('Вакансия не найдена');
          const search=searchId&&this.store.get('searches',searchId);
          const why=search?evaluate(job,{...search,enabled:true}):null;
          const currentMatch=why&&why.kind!=='excluded';
          return this.replies.send(jobMessage(job,currentMatch?[search.name]:[],why&&!currentMatch?'Условия фильтра изменились.':why?.reasons.join(' · ')),jobActions(job));
        }
        const labels={saved:'Вакансия сохранена. /saved',applied:'Отклик отмечен. /applied',hidden:'Вакансия скрыта из поиска.',unhide:'Вакансия восстановлена.'};
        if(!Object.hasOwn(labels,state)||!this.store.setJobAction(id,state)) throw Error('Вакансия не найдена');
        out=labels[state];
        if(state==='hidden') return this.replies.send(out,keyboard(
          [button('Другая роль',`feedback role ${id}`),button('Страна',`feedback country ${id}`),button('Формат',`feedback mode ${id}`)],
          [button('Отменить скрытие',`job unhide ${id}`)]));
      }
      else if(cmd==='feedback'&&cb) {
        const [reason,id]=args.split(' ');
        if(!this.store.hideReason(id,reason)) throw Error('Эта вакансия уже восстановлена.');
        return this.replies.send('Причина сохранена.',keyboard([button('Отменить скрытие',`job unhide ${id}`)]));
      }
      else if(['saved','applied'].includes(cmd)) {
        const page=Number(args||1);
        if(!Number.isSafeInteger(page)||page<1||page>10000) throw Error('Введите номер страницы от 1 до 10000.');
        const jobs=this.store.trackedJobs(cmd,page,5);
        const rows=jobs.map(job=>[button(job.title.slice(0,50),`job show ${job.id}`)]);
        if(page>1) rows.push([button('Назад',`${cmd} ${page-1}`)]);
        if(jobs.length===5&&this.store.trackedJobs(cmd,page+1,5).length) rows.push([button('Дальше',`${cmd} ${page+1}`)]);
        return this.replies.send(jobs.map(job=>`${job.title}${job.active===false?' (закрыта)':''}\n${job.applyUrl||job.url}`).join('\n\n')||'Список пока пуст.',rows.length?keyboard(...rows):undefined);
      }
      else if(cmd==='metrics') {
        out=metricsReport(this.store.metrics.snapshot(),this.store.queueSnapshot(this.botId,this.updateId));
      }
      else if(cmd==='status') {
        const c=this.store.config(), stat=this.store.stats();
        out=`Job Scout ${build.version}\nПауза: ${c.paused}; проверка: ${this.engine.busy?'идёт':'ожидает'}\nИнтервал: ${this.store.botConfig().interval} мин; пояс: ${c.timezone}\nТихие часы: ${c.quiet}; ИИ: ${c.ai}\nВ базе: ${stat.jobs}; в очереди: ${stat.pending}\n`;
        const {used,limit}=this.store.usage();
        out+=`Вызовы ИИ за сутки: ${used}/${limit}. Сброс в 00:00 UTC.\n`;
        if(this.engine.delivery?.ai?.retryAt>Date.now()) out+='ИИ временно недоступен. Вакансии приходят без оценки.\n';
        if(this.botId) {
          const counts=this.store.updates.counts(this.botId);
          out+=`Журнал команд • ошибок: ${counts.failed||0}, неподтверждённых ответов: ${counts.uncertain||0}\n`;
        }
        out+=sourcePage(this.store,args,cmd,s=>`\n${s.id}. ${s.name} [${s.enabled?'on':'off'}]\nПоследний успех: ${s.lastSuccess?new Date(s.lastSuccess).toISOString():'ещё не было'}; вакансий: ${s.lastCount??'—'}; новых: ${s.lastAdded??'—'}; в очередь: ${s.lastQueued??'—'}${s.error?'\nОшибка: '+s.error:''}${s.nextTry>Date.now()?'\nПовтор не раньше: '+new Date(s.nextTry).toISOString():''}${s.warning?'\nПредупреждение: '+s.warning:''}`);
      } else if(cmd==='coverage') {
        out=sourcePage(this.store,args,cmd,s=>{
          const week=this.store.week(s.id);
          const queries=Object.values(s.cursor?.queries||{});
          const progress=queries.length ? ` · запросов завершено в последнем успешном обходе: ${queries.filter(q=>q.finished).length}/${queries.length}` : '';
          return `${s.name} · обходов: ${week.scans}, ошибок: ${week.errors}, новых: ${week.added}, в очередь: ${week.queued}, без формата: ${week.missing}/${week.received}${progress}`;
        });
      } else if(cmd==='scan') {
        if(this.engine.busy) out='Поиск уже в процессе, ожидайте результат';
        else if(!this.engine.hasActiveSearches({manual:true})) out='Нет активных фильтров. Добавьте или включите поиск.';
        else if(this.store.botConfig().manualAfter>Date.now()) out='Повторная ручная проверка доступна через минуту после запуска предыдущей.';
        else {
          this.replies.scan=true;
          this.replies.send('Запускаю проверку. Результат будет отдельным сообщением.');
          return;
        }
      } else out='Неизвестная команда. /help';
    } catch(e) {
      // Storage failures must roll back the command and its reply together.
      if(this.botId && e.code?.startsWith('ERR_SQLITE')) throw e;
      out=e.message;
    }
    // Split long status/search lists at line boundaries rather than silently truncate.
    for(let start=0;start<out.length;start+=3800) this.replies.send(out.slice(start,start+3800));
  }
}
