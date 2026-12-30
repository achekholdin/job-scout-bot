import {europeSource} from './services/europe-feeds.js';

const dou=slug=>({type:'career',url:'https://jobs.dou.ua/companies/'+slug+'/vacancies/',
  selector:'.l-vacancy:has(a.vt)'});

// Keep additions independent of the original directory installation marker.
export const europeCompanies=[
  {name:'Utorg',source:europeSource('teamtailor',['utorg'])},
  {name:'FinteqHub',source:europeSource('teamtailor',['finteqhub'])},
  {name:'Xebia CEE',source:{type:'greenhouse',board:'xebiacee'}},
  {name:'JustMarkets',source:{type:'greenhouse',board:'justmarkets'}},
  {name:'HyperHug',source:{type:'ashby',board:'hyperhug'}},
  {name:'Yadda',source:{type:'ashby',board:'yadda'}},
  {name:'GR8_TECH',source:dou('gr8-tech')},
  {name:'QA Madness',source:dou('qamadness')},
];
