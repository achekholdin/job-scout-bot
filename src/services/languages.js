// Language names alone say nothing about the working language of a company.
// Keep the original clause so the reader can check scope and alternatives.
const names={
  RU:'russian|русск(?:ий|ого|им|ом)|руски',
  EN:'english|английск(?:ий|ого|им|ом|и)',
  BG:'bulgarian|болгарск(?:ий|ого|им|ом)|български',
  UA:'ukrainian|украинск(?:ий|ого|им|ом)|українська',
  DE:'german|немецк(?:ий|ого|им|ом)|немски',
  FR:'french|французск(?:ий|ого|им|ом)|френски',
  PL:'polish|польск(?:ий|ого|им|ом)|полски',
  ES:'spanish|испанск(?:ий|ого|им|ом)|испански',
};
const codes=new Map(Object.entries(names).map(([k,v])=>[k,new RegExp('^(?:'+v+')$','iu')]));
const mention=new RegExp('(?<![\\p{L}\\p{N}])(?:'+Object.values(names).join('|')+')(?![\\p{L}\\p{N}])','giu');
const cefr=/\b[ABC][12]\b\+?/i;
const levels=/\b(?:upper[- ]intermediate|intermediate|native|fluent|advanced|proficient)\b/i;
const team=/working language|language of (?:our|the) team|team (?:speaks|communicates)|-speaking team|рабочий язык|язык команды|в команде общаемся|работен език/iu;
const optional=/nice to have|preferred|a (?:plus|bonus)|optional|желател|будет плюсом|предимство/iu;
const negative=/not (?:required|needed|mandatory|necessary)|no .{0,35}(?:required|needed)|не требуется|не обязател|не е задължител/iu;
const required=/\b(?:required|mandatory|must|fluen(?:cy|t)|native|proficiency|knowledge of|command of|ability to speak)\b|обязател|требуется|свободн|владеене|задължител/iu;
function code(text){
  return [...codes].find(([k,re])=>k===text.toUpperCase()||re.test(text))?.[0];
}
export function languageEvidence(job){
  const found=[];
  for(const sentence of (job.title+'\n'+(job.description||'')).split(/[.!?;\n•]+/u)){
    for(const text of sentence.split(/,\s*(?=(?:but |и |а )?(?:[A-Za-zА-Яа-я]+ )?(?:is |не )?(?:optional|preferred|not required|не требуется|желател|[ABC][12]))/iu)){
      const matches=[...text.matchAll(mention)];
      if(text.length>400) continue;
      if(!matches.length||negative.test(text)) continue;
      const keys=[...new Set(matches.map(m=>code(m[0])))];
      const kind=team.test(text)?'team':optional.test(text)?'optional':
        required.test(text)||cefr.test(text)||levels.test(text)?'required':'mentioned';
      const byLanguage={};
      for(const match of matches){
        const after=text.slice(match.index+match[0].length);
        const explicit=after.match(/^\s*(?:[-:(–]\s*)?([ABC][12]\b\+?)/i);
        if(explicit) byLanguage[code(match[0])]=explicit[1].toUpperCase();
      }
      if(keys.length===1) byLanguage[keys[0]]??=text.match(cefr)?.[0]||text.match(levels)?.[0];
      const alternative=keys.length>1&&/(?:\bor\b| или | або |\/)/iu.test(text);
      const label=keys.map(k=>[k,byLanguage[k]].filter(Boolean).join(' ')).join(alternative?' / ':' + ');
      if(!found.some(v=>v.kind===kind&&v.label===label)){
        found.push({kind,label,keys,byLanguage,alternative,quote:text.trim().slice(0,200)});
      }
    }
  }
  return found;
}

export function languageFit(job,profile){
  const scale=['A1','A1+','A2','A2+','B1','B1+','B2','B2+','C1','C1+','C2','C2+'];
  const rank=text=>scale.indexOf(text?.match(cefr)?.[0].toUpperCase());
  const known=new Map();
  for(const name of profile){
    const key=code(name.trim().split(/\s+/)[0]);
    if(key) known.set(key,Math.max(known.get(key)??-1,rank(name)));
  }
  if(!known.size) return null;
  const needs=languageEvidence(job).filter(v=>v.kind==='required');
  if(!needs.length) return null;
  return needs.every(v=>{
    const accepts=k=>known.has(k)&&(known.get(k)<0||known.get(k)>=rank(v.byLanguage[k]));
    return v.alternative?v.keys.some(accepts):v.keys.every(accepts);
  });
}

export function languageSummary(job,lang,details=false){
  const labels={
    required:['Language requirements','Требования к языкам','Езикови изисквания'],
    team:['Team language','Язык команды','Език на екипа'],
    optional:['Optional','Желательно','Предимство'],
    mentioned:['Mentioned only','Только упоминание','Само споменаване'],
  };
  const items=languageEvidence(job),lines=[];
  for(const kind of Object.keys(labels)){
    if(!details&&kind==='mentioned') continue;
    const entries=items.filter(v=>v.kind===kind);
    if(!entries.length) continue;
    const label=labels[kind][lang==='ru'?1:lang==='bg'?2:0];
    lines.push(label+' · '+entries.slice(0,3).map(v=>v.label).join(', '));
    if(details&&kind!=='mentioned') lines.push('“'+entries[0].quote+'”');
  }
  return lines.join('\n');
}
