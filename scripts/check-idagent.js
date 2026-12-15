import { load } from 'cheerio';
import { pathToFileURL } from 'node:url';
import { getHtml } from '../src/net.js';
import { collect } from '../src/sources.js';
import { defaultSearch, matches } from '../src/core.js';
import { sourceHost } from '../src/boards.js';
import companies from '../src/idagent-companies.json' with {type:'json'};

const directory='https://www.idagent.pro/companies';

export function parseDirectory(html) {
  const $=load(html);
  const result=[];
  for(const element of $('a[data-cc]').toArray()) {
    const card=$(element);
    const hiring=card.find('dt').filter((_,e)=>$(e).text().trim()==='Где нанимают').next('dd').text().trim();
    if(!hiring) throw Error('В карточке отсутствует поле «Где нанимают»');
    if(/\b(?:EU|Global|Remote)\b/i.test(hiring)) result.push({
      name:card.attr('data-name'),hiring,url:new URL(card.attr('href'),directory).href
    });
  }
  if(!result.length) throw Error('В каталоге не найдены подходящие карточки');
  return result;
}

async function check() {
  const snapshot=new Map(companies.map(row=>[row.name,row]));
  for(const current of parseDirectory(await getHtml(directory,new Set(['www.idagent.pro'])))) {
    const saved=snapshot.get(current.name);
    if(!saved || new URL(saved.url).href!==current.url || saved.hiring!==current.hiring) {
      console.log(saved?'Изменилась карточка':'Новая компания',current);
      process.exitCode=1;
    }
    snapshot.delete(current.name);
  }
  for(const name of snapshot.keys()) {
    console.log('Больше не проходит фильтр каталога',name);
    process.exitCode=1;
  }
  if(!process.exitCode) console.log(`Карточки совпадают с каталогом: ${companies.length}`);
  if(!process.argv.includes('--live')) return;
  const groups=Object.values(Object.groupBy(companies,row=>sourceHost(row.source))).values();
  await Promise.all(Array.from({length:3},async()=>{
    for(const group of groups) for(const {name,source} of group) {
      try {
        const result=await collect({...source,name,catalog:'idagent'},undefined,undefined,[defaultSearch]);
        const hits=result.jobs.filter(job=>matches(job,defaultSearch)).length;
        console.log(JSON.stringify({name,received:result.jobs.length,hits,warning:result.warning||undefined}));
        if(result.warning) process.exitCode=1;
      } catch(error) {
        console.log(JSON.stringify({name,error:error.message}));
        process.exitCode=1;
      }
    }
  }));
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await check();
