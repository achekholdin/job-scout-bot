// Accept an explicit salary range in one clause. A bare $ does not establish USD.
const amount='\\d{1,3}(?:[,\\s]\\d{3})+|\\d{1,9}';
const money='(?:EUR|USD|GBP|BGN|PLN|CHF|CAD|AUD|€|£|\\$)';
const range=new RegExp('(?<![\\d.,])(?:('+money+')\\s*)?('+amount+')\\s*('+money+')?\\s*(?:-|–|—|to)\\s*('+money+')?\\s*('+amount+')\\s*('+money+')?(?!\\d|[.,]\\d|[a-z])','i');
const label=/\b(?:base (?:salary|pay)|salary|pay range|hourly rate|annual compensation)\b|зарплата|заработная плата|заплата/iu;
const bonus=/\b(?:bonus|equity|stipend|allowance|budget|commission|reimbursement|equipment|relocation)\b|бонус|компенсац|бюджет/iu;
const currency=value=>({'€':'EUR','£':'GBP'}[value]||value.toUpperCase());
const numeric=value=>Number(value.replace(/[,\s]/g,''));

export function salaryFromText(description){
  if(!description||!/[€£$]|EUR|USD|GBP|BGN|PLN|CHF|CAD|AUD/.test(description)||!label.test(description)) return;
  const offers=new Map();
  for(const sentence of description.split(/[\n;!?•]|[.]\s+/u)){
    if(!label.test(sentence)||sentence.length>320) continue;
    const match=range.exec(sentence);
    if(!match||bonus.test(sentence.slice(0,match.index))||range.test(sentence.slice(match.index+match[0].length))) continue;
    const currencies=new Set([match[1],match[3],match[4],match[6]].filter(Boolean).map(currency));
    if(currencies.size!==1) continue;
    const min=numeric(match[2]),max=numeric(match[5]);
    if(min<=0||min>max||max>1e9) continue;
    const periods=[
      ['year',/\b(?:annual(?:ly)?|year(?:ly)?|per annum)\b|в год|годишно/iu],
      ['month',/\b(?:month(?:ly)?)\b|в месяц|месечно/iu],
      ['hour',/\b(?:hour(?:ly)?|hr)\b|в час|на час/iu]
    ].filter(([,pattern])=>pattern.test(sentence));
    if(periods.length!==1) continue;
    const gross=/\bgross\b|до налогов|бруто/iu.test(sentence);
    const net=/\bnet\b|на руки|нето/iu.test(sentence);
    const offer={min,max,currency:[...currencies][0],period:periods[0][0],
      kind:gross===net?'unknown':gross?'gross':'net',fromText:true};
    offers.set(JSON.stringify(offer),offer);
  }
  if(offers.size===1) return offers.values().next().value;
}

export function withSalary(job){
  if(!Number.isFinite(job.salary?.min)&&!Number.isFinite(job.salary?.max)){
    const extracted=salaryFromText(job.description);
    if(extracted) job.salary=extracted;
  }
  return job;
}
