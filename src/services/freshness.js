import {getHtml} from '../net.js';

export function freshness(job,now=Date.now()){
  if(job.active===false) return 'Closed';
  if(!job.lastSeenAt) return 'Unverified';
  const days=(now-job.lastSeenAt)/86400000;
  if(days>=30) return 'Possibly expired';
  if(days>=7) return 'Unverified';
  return now-job.reopenedAt<7*86400000?'Reopened':'Active';
}

export async function checkListing(job,load=getHtml){
  try {
    const page=await load(job.url,undefined,2000000);
    if(/this (job|position) (is no longer available|has been filled)|no longer accepting applications/i.test(page))
      return 'The page suggests applications have closed.';
    return 'Page reachable. Confirm availability on the employer website.';
  } catch(e) {
    return [404,410].includes(e.status)?'Listing page missing. The job may have closed.':'Could not verify this site. Check the original listing.';
  }
}
