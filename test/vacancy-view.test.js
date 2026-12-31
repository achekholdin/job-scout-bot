import {test} from 'node:test';
import assert from 'node:assert/strict';
import {vacancyView} from '../src/services/vacancy-view.js';
import {jobMessage} from '../src/telegram.js';

const now=Date.UTC(2026,11,31,12);
const job={
  title:'Senior QA Automation Engineer',url:'https://example.org/1',company:'Xebia CEE',
  source:'Xebia CEE',location:'Europe',mode:'remote',employmentType:'Full-time',
  salary:{min:4000,max:5500,currency:'EUR',period:'month'},
  description:'About project: API\nYou will be: Testing software.\nYour profile: Java, Selenium, REST API. English B2.\nNice to have: SQL.\nRecruitment Process: Interview. B2B contract.',
  lastSeenAt:now-15*60000,publishedAt:now-2*86400000
};
const config={language:'ru',career:{country:'BG',skills:['Java','Selenium','REST API','Docker']}};

test('job card separates profile matches from data completeness and localizes relative times',()=>{
  const view=vacancyView(job,config,null,now);
  const text=view.summary().replaceAll('\u00a0',' ');
  assert.match(text,/^🔎 Senior QA Automation Engineer\n\n🏢 Xebia CEE\n🌍 Europe\n🏠 Удалённо\n🇧🇬 Работа из Болгарии требует уточнения/);
  assert.match(text,/💰 4 000–5 500 EUR \/ месяц\n📄 B2B · Full-time\n🗣 English B2/);
  assert.match(text,/🎯 Совпадение: 75%\n📊 Полнота данных: 90%/);
  assert.match(text,/✅ Java · Selenium · REST API\n⚠️ Не указано: Docker/);
  assert.match(text,/🟢 Активна\n📅 Опубликована 2 дня назад\n🔄 Проверена 15 минут назад/);
  for(const heading of ['📌 О вакансии','🛠 Обязанности','✅ Требования','➕ Будет плюсом','👥 Этапы отбора'])
    assert.ok(view.details().includes(heading));
  assert.match(jobMessage(job,['QA'],'',false,config),/🎯 Совпадение: 75%/);
});

test('no country or profile assumptions, and remote search applies to both views',()=>{
  const remote={...job,location:'Remote',description:'EU only. Requirements: Java and SQL.'};
  const plain=vacancyView(remote,{},null,now).summary();
  assert.doesNotMatch(plain,/🇧🇬|🎯|⚠️|🌍 Remote/);
  assert.match(plain,/🛠 SQL · Java/);
  const view=vacancyView(remote,{}, {remoteFrom:'BG'},now);
  for(const text of [view.summary(),view.details()]){
    assert.match(text,/🇧🇬 Remote from Bulgaria confirmed/);
    assert.doesNotMatch(text,/Eligible countries unknown/);
  }
});

test('closed, blank and incomplete descriptions remain understandable',()=>{
  const closed=vacancyView({...job,active:false,description:''},config,null,now);
  for(const text of [closed.details(),closed.summary()]){
    assert.match(text,/🔴 Закрыта/);
    assert.doesNotMatch(text,/🎯|Отметка об отклике|⚠️/);
  }
  assert.match(closed.details(),/Источник не передал описание/);
  const j={...job,description:'Must know SQL and Java. Nice to have: Python.'};
  assert.match(vacancyView(j).details(),/Must know SQL and Java[\s\S]+Nice to have[\s\S]+Python/);
  const prefs={pay:false,score:false,skills:false,mode:false,date:false};
  assert.doesNotMatch(vacancyView(j,{...config,display:prefs}).summary(),/💰|🎯|📊|✅|⚠️|🏠|🇧🇬|📅|🔄/);
});

test('do not duplicate plain language names or differently capitalized company labels',()=>{
  const text=vacancyView({...job,company:'xebia cee',description:'Spanish required. Fluent Spanish and English.'}).summary();
  assert.equal(text.match(/xebia cee/gi).length,1);
  assert.match(text,/🗣 Spanish \+ English/);
  assert.equal(text.match(/Spanish/g).length,1);
});
