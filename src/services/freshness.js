import {load as parse} from 'cheerio';
import {boards} from '../boards.js';
import {getHtml} from '../net.js';

export function freshness(job,now=Date.now()){
  if(job.active===false||job.expiresAt<=now) return 'Closed';
  if(!job.lastSeenAt) return 'Unverified';
  const days=(now-job.lastSeenAt)/86400000;
  if(days>=30) return 'Possibly expired';
  if(days>=7) return 'Unverified';
  return now-job.reopenedAt<7*86400000?'Reopened':'Active';
}

const publicBoards=new Set([...Object.values(boards).flatMap(board=>board.sites),
  'jobs.dou.ua','getmatch.ru','himalayas.app','apply.workable.com']);
export function sourceHealth(source,now=Date.now()){
  if(!source.enabled) return 'Disabled';
  if(source.error||source.failures) return 'Source error';
  if(!source.lastSuccess) return 'Not checked';
  if(now-source.lastSuccess>=7*86400000) return 'Stale source';
  if(source.warning) return 'Check warning';
  if(source.lastCount===0) return source.partial?'Empty sample':'Empty board';
  if(source.lastCount>0&&source.lastAdded===0) return 'No new jobs';
  return 'Updated';
}
export async function checkListing(job,load=getHtml){
  try {
    if(job.expiresAt<=Date.now()) return 'The page suggests applications have closed.';
    const host=new URL(job.url).hostname;
    const hosts=publicBoards.has(host)||/^[a-z0-9-]+\.teamtailor\.com$/.test(host)?new Set([host]):undefined;
    let destination;
    const page=await load(job.url,hosts,2000000,url=>{destination=new URL(url);});
    const $=parse(page);
    $('script,style,template,noscript').remove();
    const text=$('body').text().replace(/\s+/g,' ');
    if(/this (job|position) (is no longer available|has been filled)|no longer accepting applications|vacancy has been archived|this job has expired|вакансія неактивна|вакансия (?:закрыта|в архиве)|обявата е изтекла/i.test(text))
      return 'The page suggests applications have closed.';
    if(destination&&(/^\/$|\/(jobs|careers|vacancies)\/?$/i.test(destination.pathname)||destination.searchParams.has('error')))
      return 'Redirected to a job board. Check the original listing.';
    return 'Page reachable. Confirm availability on the employer website.';
  } catch(e) {
    return [404,410].includes(e.status)?'Listing page missing. The job may have closed.':'Could not verify this site. Check the original listing.';
  }
}
