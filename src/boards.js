// Public careers sites and their corresponding collection hosts.
export const boards = {
  ashby:{sites:['jobs.ashbyhq.com'],host:'api.ashbyhq.com'},
  greenhouse:{sites:['boards.greenhouse.io','job-boards.greenhouse.io'],host:'boards-api.greenhouse.io'},
  lever:{sites:['jobs.lever.co','jobs.eu.lever.co'],host:'api.lever.co',euHost:'api.eu.lever.co'},
  smartrecruiters:{sites:['jobs.smartrecruiters.com','careers.smartrecruiters.com'],host:'api.smartrecruiters.com'}
};

export function boardFromUrl(raw) {
  const url=new URL(raw);
  const entry=Object.entries(boards).find(([,board])=>board.sites.includes(url.hostname));
  if(!entry||url.protocol!=='https:'||url.port||url.username||url.password) throw Error('Нужна HTTPS-ссылка на доску Ashby, Greenhouse, Lever или SmartRecruiters.');
  const board=decodeURIComponent(url.pathname.split('/')[1]||'');
  if(!validBoard(board)) throw Error('В ссылке не найдено имя доски компании.');
  return {type:entry[0],board,region:url.hostname==='jobs.eu.lever.co'?'eu':'global'};
}

export const validBoard = value => /^[a-z\d][a-z\d._ -]{0,119}$/i.test(value||'') && value.trim()===value;
export function sourceHost(source) {
  if(source.type==='html') return new URL(source.url).hostname;
  const board=boards[source.type];
  if(board) return source.region==='eu'&&board.euHost||board.host;
  return ({devbg:'dev.bg',adzuna:'api.adzuna.com',email:'imap'})[source.type]||source.type;
}
