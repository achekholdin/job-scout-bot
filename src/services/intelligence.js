const groups=[
  ['QA Engineer','Quality Assurance Engineer','Software Tester'],
  ['Automation QA','SDET','Test Automation Engineer','QA Automation'],
  ['Manual QA','Manual Tester','Functional Tester'],
  ['JavaScript','JS','ECMAScript'],['PostgreSQL','Postgres'],['Kubernetes','K8s'],
  ['Middle','Mid-level','Intermediate'],['Senior','Sr','Senior-level']
];
export function expand(term){
  return groups.find(group=>group.some(t=>t.toLowerCase()===term.toLowerCase()))||[term];
}

// Each group requires one alternative. An exclamation mark excludes the group.
export function parseRules(text){
  if(text==='-') return [];
  const rules=text.split('&').map(raw=>{
    const term=raw.trim();
    const words=term.replace(/^!/,'').split('|').map(s=>s.trim());
    if(words.some(w=>!w||w.length>60)||words.length>10) throw Error('Use /set 1 rules Java | Python & !Lead');
    return {negative:term.startsWith('!'),words};
  });
  if(rules.length>10||text.length>500) throw Error('Limit: 10 groups and 500 characters.');
  return rules;
}
