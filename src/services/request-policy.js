import { sleep } from '../core.js';

// Only wrap loaders for public sources. Never share credentials or responses
// between private subscriptions, or bypass different HTML/robots policies.
const requests = new WeakMap();
export function sharedReader(reader, html = false) {
  if (!requests.has(reader)) requests.set(reader,new Map());
  const pending = requests.get(reader);
  return async (...args)=>{
    const [url,a,b,body] = args;
    const hosts = html ? a : b;
    const key = JSON.stringify([html,body ? 'POST' : 'GET',url,body,html ? b : a,
      hosts ? [...hosts].sort() : null]);
    if (pending.has(key)) return pending.get(key);
    const result = reader(...args);
    pending.set(key,result);
    try { return await result; } finally { pending.delete(key); }
  };
}

export class HostLimits {
  constructor(wait=sleep) {
    this.wait=wait;
    this.slots=new Map();
    this.blocked=new Map();
  }

  async take(host) {
    for (;;) {
      this.check(host);
      const now=Date.now();
      const delay=(this.slots.get(host)||0)-now;
      if (delay<=0) {
        this.slots.set(host,now+250);
        return;
      }
      await this.wait(delay);
    }
  }

  check(host) {
    const retryAt=this.blocked.get(host);
    if(retryAt>Date.now()) throw Object.assign(Error('HTTP 429: ожидание повторной попытки'),{retryAt});
  }

  // Retry-After can be a number of seconds or an HTTP date.
  defer(host,value) {
    const now=Date.now();
    const until=/^\d+$/.test(value) ? now+Number(value)*1000 : Date.parse(value);
    const retryAt=Math.max(this.blocked.get(host)||0,
      Number.isSafeInteger(until) && until>now ? until : now+60000);
    this.blocked.set(host,retryAt);
    return retryAt;
  }
}
