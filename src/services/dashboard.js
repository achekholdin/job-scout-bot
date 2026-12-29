import {menu,memberMenu} from '../telegram.js';
import {words} from './listing.js';
import {tr} from './i18n.js';
const key=(text,callback_data)=>({text,callback_data});

export function dashboard(ui,section,browse){
  const {store}=ui,c=store.config(),lang=c.language;
  const say=(...v)=>words(lang,...v);
  if(section){
    const profile=section==='profile';
    const rows=profile?[
      [key('My professional profile','career'),key('CVs','cv')],
      [key('Ranking','rank'),key('Folders','folder')],
      [key('My week','weekly'),key('Statistics','stats')],
      [key('Followed companies','follow'),key('Excluded companies','companies')]
    ]:[
      [key('Notifications','notifications'),key('Language','language')],
      [key('Display','display'),key('Ranking','rank')],
      [key('Create search','setup'),key('Searches','filters')],
      [key('Excluded companies','companies'),key('Help','help')]
    ];
    rows.push([key('Main menu','menu')]);
    return ui.replies.send(tr(lang,profile?'My profile':'Settings'),{inline_keyboard:rows});
  }
  const active=store.all('searches').filter(s=>s.enabled).length;
  const alerts=!store.deliveryEnabled?say('off','выключены','изключени'):c.paused?say('paused','пауза','пауза'):say('on','включены','включени');
  const counts=store.applicationCounts();
  const total=Object.entries(counts).filter(([k])=>!['archived','declined','withdrawn','silent','rejected','accepted'].includes(k))
    .reduce((n,[,count])=>n+count,0);
  const event=store.meetings()[0];
  const date=event&&new Intl.DateTimeFormat(lang||'en-GB',{timeZone:c.timezone,dateStyle:'medium',timeStyle:'short'}).format(event.start);
  const lines=['💼 Job Scout · jobs and applications',
    'Active searches: '+active+' · Notifications: '+alerts,
    'Saved: '+store.savedCount()+' · '+say('Active applications','Активные отклики','Активни кандидатури')+': '+total,
    'Jobs waiting: '+store.stats().pending,
    say('Needs attention','Требуют внимания','Изискват внимание')+' · '+store.agenda().length,
    event&&'📅 '+date+' · '+event.title];
  const markup=store.role==='owner'?menu:memberMenu;
  const text=lines.filter(Boolean).join('\n');
  if(browse?.ids.length){
    const resume=key(say('Continue browsing','Продолжить просмотр','Продължи прегледа'),'results resume');
    return ui.showControls(text,{inline_keyboard:[[resume],...markup.inline_keyboard]},{browse});
  }
  return ui.replies.send(text,markup);
}
