// Reserve a start time before entering 'sending'. A slow network request
// never holds up the next chat. No reply or job payload lives in this queue.
export class SendSlots {
  replies = [];
  notices = [];
  consecutive = 0;
  next = 0;
  running = false;
  recent = new Map();

  constructor(wait,now=()=>performance.now()) {
    this.wait = wait;
    this.now = now;
  }

  take(chat,reply = false) {
    return new Promise((resolve,reject)=>{
      (reply ? this.replies : this.notices).push({chat,resolve,reject});
      if (!this.running) void this.dispatch();
    });
  }

  async dispatch() {
    this.running = true;
    try {
      while (this.replies.length || this.notices.length) {
        const delay = this.next-this.now();
        if (delay>0) await this.wait(Math.ceil(delay));
        const now = this.now();
        for (const [chat,until] of this.recent) {
          if (until<=now) this.recent.delete(chat);
        }
        // Re-evaluate priority after waiting. Reserve every fifth start
        // for delivery when both queues stay busy.
        const reply = this.replies.length && (!this.notices.length || this.consecutive<4);
        const queue = reply ? this.replies : this.notices;
        const item = queue.shift();
        const until = this.recent.get(item.chat);
        if (until) {
          // Wait outside the global queue so other chats can proceed.
          this.defer(item,reply,until).catch(item.reject);
          continue;
        }
        this.recent.set(item.chat,now+1100);
        this.consecutive = reply ? this.consecutive+1 : 0;
        // Keep the cadence on coarse timers, but never accumulate a burst
        // of overdue sends when the event loop stalls.
        this.next = (delay>0 ? Math.max(this.next,now-18) : now)+38;
        item.resolve();
      }
    } catch (error) {
      for (const item of [...this.replies,...this.notices]) item.reject(error);
      this.replies.length = this.notices.length = 0;
    } finally {
      this.running = false;
    }
  }

  async defer(item,reply,until) {
    await this.wait(Math.ceil(until-this.now()));
    if (this.recent.get(item.chat)===until) this.recent.delete(item.chat);
    item.resolve(await this.take(item.chat,reply));
  }
}
