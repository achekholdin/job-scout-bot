import {words} from './listing.js';
import {tr} from './i18n.js';
const defaults={size:5,view:'list',density:'standard',pay:true,score:true,skills:true,source:true,date:true,mode:true};
export function displaySettings(ui,args){
  const c=ui.store.config(),lang=c.language;
  const say=(...a)=>words(lang,...a);
  const [field,value]=args.split(' ');
  const draft={...defaults,...c.display,...(args?ui.session.state?.displayDraft:{})};
  const options={view:['list','cards','quick'],density:['compact','standard','detailed'],size:[3,5,10]};
  if(field==='reset') Object.assign(draft,defaults);
  if(field==='save') ui.store.patch({display:draft});
  if(Object.hasOwn(options,field)){
    const selected=options[field].find(v=>String(v)===value);
    if(selected!==undefined) draft[field]=selected;
  }
  if(Object.hasOwn(defaults,field)&&typeof defaults[field]==='boolean') draft[field]=!draft[field];
  const key=(text,action)=>({text,callback_data:'display '+action});
  const names={
    list:say('List','Список','Списък'),cards:say('Cards','Карточки','Карти'),quick:say('Quick review','Быстрый разбор','Бърз преглед'),
    compact:say('Compact','Кратко','Кратко'),standard:say('Standard','Обычно','Стандартно'),detailed:say('Detailed','Подробно','Подробно'),
    pay:'Salary',score:'Ranking',skills:'Skills',source:'Source',date:'Published',mode:'Work setup'
  };
  const rows=Object.entries(options).map(([k,values])=>values.map(v=>key((draft[k]===v?'✓ ':'')+(names[v]||String(v)),k+' '+v)));
  const toggle=k=>key((draft[k]?'✓ ':'')+names[k],k);
  rows.push(...[['pay','score'],['skills','source'],['date','mode']].map(pair=>pair.map(toggle)),
    [key('Save','save'),key(say('Reset','Сбросить','Нулирай'),'reset')],
    [{text:'Find jobs',callback_data:'find'},{text:'Settings',callback_data:'hub settings'}]);
  const intro=say('Choose a starting view, density, page size and visible fields. Save to apply to new searches.',
    'Выберите режим, подробность, размер страницы и поля. Сохраните для следующих просмотров.',
    'Изберете изглед, подробност, размер на страницата и полета. Запазете за следващите търсения.');
  return ui.showControls([tr(lang,'Display'),intro,field==='save'&&tr(lang,'Changes saved.')].filter(Boolean).join('\n'),{inline_keyboard:rows},{displayDraft:draft});
}
