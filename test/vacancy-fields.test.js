import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectForScan} from '../src/sources.js';
import {normalizeJob} from '../src/core.js';
import {salaryFromText} from '../src/services/salary.js';
import {pay} from '../src/services/listing.js';

test('only extract salary ranges with a clear currency, pay period and context',()=>{
  const text='Monthly salary: 4 000–5 500 EUR gross.';
  const salary=salaryFromText(text);
  assert.deepEqual(salary,{min:4000,max:5500,currency:'EUR',period:'month',kind:'gross',fromText:true});
  assert.match(pay(salary),/from description/);
  const annual=salaryFromText('Annual base salary range for this role is $160,000 - $220,000.');
  assert.equal(annual.max,220000);
  assert.equal(annual.currency,'$');
  for(const sample of ['Equipment budget: $300 - $500 per year','Salary plus annual bonus: $300-$400',
    'Salary: 3000-5000 EUR','Monthly salary: €3000-£4000','Annual salary $220k–$240k',
    'Salary: €4500-€4200 per month','Salary: 45.50–60.50 EUR per hour',
    text+'\nMonthly salary 1000–2000 EUR']){
    assert.equal(salaryFromText(sample),undefined,sample);
  }
  const offer={min:7100,currency:'EUR',period:'month'};
  assert.deepEqual(normalizeJob({url:'https://example.org/a',title:'QA',description:text,salary:offer}).salary,offer);
});

const plan=[{enabled:true,keywords:['QA']}];
test('SmartRecruiters requests only matching roles, caches, verifies posting ID and limits each scan',async()=>{
  const source={type:'smartrecruiters',board:'details-fixture'};
  const calls=[];
  const read=async url=>{
    if(url.includes('?')) return JSON.stringify({totalFound:5,content:['Designer','QA 1','QA 2','QA 3','QA 4']
      .map((name,id)=>({name,id:'ad'+id}))});
    const id=url.split('/').at(-1);
    calls.push(id);
    if(id==='ad2') throw Error('Temporary error');
    return JSON.stringify({id:id==='ad3'?'another':id,jobAd:{sections:{
      qualifications:{title:'Qualifications',text:'<ul><li>Java</li></ul>'}
    }},typeOfEmployment:{label:'Full-time'}});
  };
  const scan=()=>collectForScan(source,plan,'42',read);
  const first=await scan();
  assert.deepEqual(calls,['ad1','ad2','ad3']);
  assert.equal(first.jobs[1].description,'Qualifications\n• Java');
  assert.equal(first.jobs[1].employmentType,'Full-time');
  assert.equal(first.jobs[3].description,'');
  const second=await scan();
  assert.deepEqual(calls,['ad1','ad2','ad3','ad4']);
  assert.equal(second.jobs[1].description,first.jobs[1].description);
  assert.equal(second.jobs[4].description,first.jobs[1].description);
});

test('SuccessFactors supplements a matching job from its own structured page',async()=>{
  const source={type:'successfactors',url:'https://careers.example.org/search'};
  const load=async()=>JSON.stringify({totalJobs:1,jobSearchResult:[{response:{id:'10',unifiedStandardTitle:'QA Engineer'}}]});
  const html=async (url,hosts)=>{
    assert.deepEqual([...hosts],['careers.example.org']);
    return '<script type="application/ld+json">'+JSON.stringify({'@type':'JobPosting',title:'QA Engineer',
      url,description:'<p>Java</p><p>SQL</p>',jobLocationType:'TELECOMMUTE',employmentType:'FULL_TIME'})+'</script>';
  };
  const {jobs:[job]}=await collectForScan(source,plan,'42',load,html);
  assert.equal(job.description,'Java\nSQL');
  assert.equal(job.mode,'remote');
  assert.equal(job.employmentType,'FULL_TIME');
});

test('SuccessFactors also uses visible detail markup with a matching title only',async()=>{
  const source={type:'successfactors',url:'https://careers.example.org/search'};
  const load=async()=>JSON.stringify({totalJobs:2,jobSearchResult:['11','12'].map(id=>({
    response:{id,unifiedStandardTitle:'QA Director'}
  }))});
  const html=async url=>'<h1>'+(url.includes('11-en_US')?'QA Director':'Another job')+
    '</h1><section class="jobdescription"><h2>Requirements</h2><ul><li>SQL</li></ul></section>';
  const {jobs}=await collectForScan(source,plan,'42',load,html);
  assert.equal(jobs[0].description,'Requirements\n• SQL');
  assert.equal(jobs[1].description,'');
});
