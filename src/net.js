import robotsParser from 'robots-parser';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { boards } from './boards.js';
import { HostLimits } from './services/request-policy.js';
const limits = new HostLimits();
export const agent = 'PersonalJobScout/1.0';
const allowed = new Set(['dev.bg','api.adzuna.com',...Object.values(boards).flatMap(board=>[board.host,board.euHost].filter(Boolean)),...(process.env.SOURCE_HOSTS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean)]);
export function checkUrl(raw, hosts=allowed) {
  const u = new URL(raw);
  if(u.protocol!=='https:' || (u.port && u.port!=='443') || u.username || u.password || isIP(u.hostname) || !hosts.has(u.hostname)) throw Error('Host not allowed. Add the exact hostname to SOURCE_HOSTS and restart.');
  if(/(^|\.)(linkedin\.com|jobs\.bg)$/.test(u.hostname)) throw Error('For LinkedIn and Jobs.bg use email alerts.');
  return u;
}
export async function getText(raw, maxBytes=5000000, hosts=allowed, jsonBody, onRedirect) {
  let u=checkUrl(raw,hosts);
  for(let n=0;n<5;n++) {
    limits.check(u.hostname);
    const addresses=await lookup(u.hostname,{all:true});
    if(!addresses.length || addresses.some(({address:a})=>!isIP(a) || (isIP(a)===4 ? /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|224|240)\./.test(a) : /^(::|fc|fd|fe[89ab])/i.test(a)))) throw Error('Non-public network addresses are not allowed');
    await limits.take(u.hostname);
    const options=jsonBody ? {method:'POST',body:JSON.stringify(jsonBody)} : {};
    const r=await fetch(u,{...options,redirect:'manual',headers:{'User-Agent':agent,'Accept':'text/html,application/json',...(jsonBody?{'Content-Type':'application/json'}:{})},signal:AbortSignal.timeout(25000)});
    if([301,302,303,307,308].includes(r.status)) {
      await r.body?.cancel();
      u=checkUrl(new URL(r.headers.get('location'),u).href,hosts);
      if(onRedirect) await onRedirect(u.href);
      continue;
    }
    if(!r.ok) {
      const error=Error(`HTTP ${r.status}: source unavailable`);
      error.status=r.status;
      if(r.status===429 || (r.status===503 && r.headers.has('retry-after'))) {
        error.retryAt=limits.defer(u.hostname,r.headers.get('retry-after'));
      }
      await r.body?.cancel();
      throw error;
    }
    let size=0; const chunks=[];
    for await(const chunk of r.body) { size+=chunk.length; if(size>maxBytes) throw Error('Source response too large'); chunks.push(chunk); }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw Error('Too many redirects');
}
const robotsCache=new Map();
async function checkRobots(url, hosts) {
  const u=checkUrl(url,hosts), root=`${u.origin}/robots.txt`;
  let cached=robotsCache.get(root);
  if(!cached || Date.now()-cached.time>3600000) {
    let text;
    try {text=await getText(root,500000,hosts);} catch(e) {
      if(e.message.startsWith('HTTP 404:')) text='';
      else throw Object.assign(Error('Unable to verify robots.txt; HTML-download stopped'),{retryAt:e.retryAt,status:e.status});
    }
    cached={time:Date.now(),parser:robotsParser(root,text)}; robotsCache.set(root,cached);
  }
  if(cached.parser.isAllowed(url,agent)===false) throw Error('robots.txt disallows this page');
}
export async function getHtml(url, hosts=allowed, maxBytes=5000000, onRedirect) {
  await checkRobots(url,hosts);
  return getText(url,maxBytes,hosts,undefined,async next=>{
    await checkRobots(next,hosts);
    onRedirect?.(next);
  });
}
