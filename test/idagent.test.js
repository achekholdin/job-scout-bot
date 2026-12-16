import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from 'cheerio';
import companies from '../src/idagent-companies.json' with {type:'json'};
import { parseDirectory } from '../scripts/check-idagent.js';
import { nativeFilterUrls, searchTerms } from '../src/career-sites.js';
import { defaultSearch } from '../src/core.js';
import { Store } from '../src/db.js';
import { collect } from '../src/sources.js';

test('directory reads hiring labels only and includes qualified labels',()=>{
  const card=(name,hiring)=>`<a data-cc data-name="${name}" href="https://example.com/${name}">
    <dl><dt>HQ</dt><dd>EU</dd><dt>Где нанимают</dt><dd>${hiring}</dd></dl></a>`;
  const rows=parseDirectory(card('one','US')+card('two','Remote (Engineering)')+card('three','EU, Hybrid')+card('four','Global'));
  assert.deepEqual(rows.map(row=>row.name),['two','three','four']);
  assert.ok(companies.every(row=>row.source && /\b(EU|Global|Remote)\b/i.test(row.hiring)));
  assert.equal(new Set(companies.map(r=>r.name)).size,companies.length);
});

test('installation preserves an existing board, disabled sources and removals across restarts',()=>{
  const store=new Store(':memory:',{owner:'42'});
  try {
    const id=store.add('sources',{type:'ashby',board:'Perplexity',enabled:false});
    store.installCompanySources(companies);
    const sources=store.all('sources');
    assert.equal(sources.length,companies.length+1);
    assert.equal(store.get('sources',id).enabled,false);
    const imported=sources.find(s=>s.catalog);
    store.remove('sources',imported.id);
    store.installCompanySources(companies);
    assert.equal(store.all('sources').length,sources.length-1);
    assert.ok(store.add('sources',{type:'email'})>Math.max(...sources.map(s=>s.id)));
  } finally {store.close();}
});

test('native search maps role aliases to published facet values and preserves employer scope',()=>{
  const html='<form method="get" action="/careers"><input type="hidden" name="company" value="xyz">'+
    '<select name="department"><option value="23">QA</option><option value="11">DevOps</option></select>'+
    '<select name="workplace"><option value="R">Remote</option></select></form>';
  const url='https://example.com/careers';
  const search={...defaultSearch,mode:'remote',keywords:['Manual QA','Quality Assurance','DevOps']};
  const urls=nativeFilterUrls(load(html),url,[search,{enabled:false,keywords:['Sales']}]).map(s=>new URL(s));
  assert.deepEqual(urls.map(u=>u.searchParams.get('department')),['23','11']);
  assert.ok(urls.every(u=>u.searchParams.get('company')==='xyz' && u.searchParams.get('workplace')==='R'));
  assert.deepEqual(nativeFilterUrls(load(html),url,[{...search,keywords:['Ruby']}]),[]);
  assert.deepEqual(searchTerms([search,{...search,keywords:[]}]),[]);
});

test('career collection merges native alternatives, preserves empty search results and scopes DOU jobs',async()=>{
  const url='https://jobs.dou.ua/companies/demo/vacancies/';
  const source={type:'career',name:'Demo',url,selector:'.l-vacancy:has(a.vt)',catalog:'idagent'};
  const form='<form><select name="category"><option value="QA">QA</option></select></form>';
  const card=(id,title)=>`<li class="l-vacancy"><a class="vt" href="${url}${id}/">${title}</a><span class="cities">віддалено</span></li>`;
  const urls=[];
  const result=await collect(source,undefined,async u=>{
    urls.push(u);
    return form+(u===url?card(1,'Analyst'):card(2,'Manual QA'));
  },[{...defaultSearch,keywords:['Manual QA']}]);
  assert.deepEqual(urls,[url,url+'?category=QA']);
  assert.deepEqual(result.jobs.map(j=>j.title),['Analyst','Manual QA']);
  assert.equal(result.jobs[1].mode,'remote');
  assert.equal(result.complete,false);
  const empty=await collect(source,undefined,async()=>'<body class="b-vacancies-page"><h2>Немає вакансій</h2>');
  assert.deepEqual(empty.jobs,[]);
  await assert.rejects(collect(source,undefined,async()=>'<p>maintenance</p>'),/0 распознанных/);
});

test('SmartRecruiters sends each active query, partial results do not retire unrelated jobs',async()=>{
  const urls=[];
  const source={type:'smartrecruiters',catalog:'idagent',board:'Demo',name:'Demo'};
  const mock=async raw=>{
    urls.push(new URL(raw).searchParams.get('q'));
    return JSON.stringify({totalFound:1,content:[{id:'one',name:'Manual QA Engineer'}]});
  };
  const result=await collect(source,mock,undefined,[{...defaultSearch,keywords:['QA Engineer','Manual QA']}]);
  assert.deepEqual(urls,['QA Engineer','Manual QA']);
  assert.equal(result.jobs.length,1);
  assert.equal(result.complete,false);
});

test('Workday paginates filtered POSTs and encodes durable detail URLs',async()=>{
  const body=[];
  const source={type:'workday',url:'https://demo.wd1.myworkdayjobs.com/Careers',name:'Demo'};
  const mock=async(url,size,hosts,params)=>{
    assert.equal(url,'https://demo.wd1.myworkdayjobs.com/wday/cxs/demo/Careers/jobs');
    body.push(params);
    return JSON.stringify({total:21,jobPostings:Array.from({length:params.offset?1:20},(_,i)=>({
      title:'QA Engineer',externalPath:'/job/Sofia/'+(params.offset+i),locationsText:'Sofia'}))});
  };
  const result=await collect(source,mock,undefined,[{...defaultSearch,keywords:['QA']}]);
  assert.deepEqual(body.map(p=>[p.searchText,p.offset]),[['QA',0],['QA',20]]);
  assert.equal(result.jobs.length,21);
  assert.equal(result.complete,false);
});

test('SuccessFactors sends OR keywords independently and deduplicates results',async()=>{
  const source={type:'successfactors',url:'https://careers.example.com/search',name:'Demo'};
  const posted=[];
  const mock=async(url,size,hosts,params)=>{
    assert.equal(url,'https://careers.example.com/services/recruiting/v1/jobs');
    posted.push(params.keywords);
    return JSON.stringify({totalJobs:1,jobSearchResult:[{response:{id:'10',unifiedStandardTitle:'QA Engineer'}}]});
  };
  const result=await collect(source,mock,undefined,[{...defaultSearch,keywords:['QA Engineer','Manual QA']}]);
  assert.deepEqual(posted,['QA Engineer','Manual QA']);
  assert.equal(result.jobs.length,1);
  assert.equal(result.complete,false);
});

test('Sea accepts an explicit empty result and rejects a malformed response',async()=>{
  const source={type:'sea',url:'https://career.sea.com/jobs',name:'Sea Limited'};
  const result=await collect(source,undefined,async raw=>{
    const url=new URL(raw);
    assert.equal(url.searchParams.get('external_entity_id'),'3');
    assert.equal(url.searchParams.get('search_content'),'QA Engineer');
    return '{"code":0,"data":{"total_count":0,"job_list":null}}';
  },[{...defaultSearch,keywords:['QA Engineer']}]);
  assert.equal(result.jobs.length,0);
  await assert.rejects(collect(source,undefined,async()=>'{"code":0,"data":{"total_count":1}}'),/Неожиданный формат Sea/);
});

test('structured discovery reads detail URLs from ItemList and rotates without closing unseen jobs',async()=>{
  const source={type:'career',name:'K',url:'https://example.com/k'};
  const links=Array.from({length:10},(_,i)=>({url:`https://example.com/k/job-details/${i}`}));
  const mock=async page=>page===source.url
    ? `<script type="application/ld+json">${JSON.stringify({'@type':'ItemList',itemListElement:links})}</script>`
    : `<script type="application/ld+json">${JSON.stringify({'@type':'JobPosting',title:'QA Engineer',url:page})}</script>`;
  const first=await collect(source,undefined,mock,[defaultSearch]);
  assert.equal(first.jobs.length,8);
  assert.equal(first.complete,false);
  const next=await collect({...source,cursor:first.cursor},undefined,mock,[defaultSearch]);
  assert.equal(new Set([...first.jobs,...next.jobs].map(j=>j.id)).size,10);
});
