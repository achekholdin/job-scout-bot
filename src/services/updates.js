import { resolveUser } from './access.js';
import { confirmReply, sendReply } from './replies.js';

// Keep only the fields read by Commands. In particular do not persist quoted
// message bodies or Telegram profile metadata. Keep only the file ID and size for explicit CV imports.
function incoming(store, update) {
  const id = update.update_id;
  if (!Number.isSafeInteger(id) || id<0 || !Number.isSafeInteger(id+1)) throw Error('Invalid update ID');
  const cb = update.callback_query;
  const msg = cb ? cb.message : update.message;
  const from = cb ? cb.from : msg?.from;
  const user = resolveUser(store,msg,from);
  const cv=!cb&&msg?.document&&/^\/cv import [\w-]{1,24}$/.test(msg.caption);
  if (!user || typeof (cb ? cb.data : cv?msg.caption:msg.text) !== 'string') return {id};
  const sender = {id:from.id};
  const message = {chat:{id:msg.chat.id,type:'private'},message_id:msg.message_id};
  if (cb) return {id,userId:user.userId,update:{
    callback_query:{from:sender,message,id:cb.id,data:cb.data},
  }};
  message.from = sender;
  message.text = cv?msg.caption:msg.text;
  if(cv) message.document={file_id:msg.document.file_id,file_size:msg.document.file_size};
  if (msg.reply_to_message) message.reply_to_message = {message_id:msg.reply_to_message.message_id};
  return {id,userId:user.userId,update:{message}};
}

export class UpdateProcessor {
  constructor(store, commands, tg, botId) {
    this.store = store;
    this.commands = commands;
    this.tg = tg;
    this.botId = String(botId);
    if (!/^[1-9]\d*$/.test(this.botId)) throw Error('Invalid bot ID');
    this.repo = store.updates;
    this.repo.start(this.botId);
    this.running = new Map();
    this.stopped = false;
  }

  get offset() { return this.repo.offset(this.botId); }

  receive(updates) {
    this.repo.accept(this.botId,updates.map(update=>incoming(this.store,update)),Date.now());
  }

  async process(row) {
    const user = this.store.forUser(row.user_id);
    if (!user) return this.repo.cancel(row);
    if (row.state==='queued') {
      try {
        let applied = false;
        const update={...JSON.parse(row.payload),update_id:row.update_id};
        await this.commands.handle(update,work=>{
          const plan = this.repo.apply(row,work);
          applied = !plan?.board && !plan?.defer;
          return plan;
        },this.botId);
        // Ignored input, including stale callbacks, produced no reply.
        if (!applied) this.repo.apply(row,()=>null);
      } catch {
        this.failure(row);
      }
      return;
    }
    let plan;
    try { plan = JSON.parse(row.payload); }
    catch { return this.failure(row,{permanent:true}); }
    if (!plan?.items?.length) return this.failure(row,{permanent:true});
    if (this.slots) {
      await this.slots.take(row.user_id,true);
      if (this.stopped || !user.active) return;
    }
    if (!this.repo.begin(row)) return;
    const sending = {...row,state:'sending'};
    let result;
    try {
      result = await sendReply(this.tg,user.userId,plan.items[0]);
    } catch (error) {
      return this.failure(sending,error);
    }
    try {
      confirmReply(plan,result);
      const done=await user.withDialog(user.userId,session=>this.repo.confirm(sending,plan,session));
      if (done) this.store.metrics.confirmReply(user,Date.now()-row.created);
    } catch {
      // Telegram already accepted the reply. A local write failure must
      // never put that message back on the wire.
      this.failure(sending,{uncertain:true});
    }
  }

  failure(row,error={}) {
    this.store.metrics.commandErrors++;
    if (error.uncertain) return this.repo.fail(row,'uncertain');
    if (error.permanent || row.attempts>=2 || (error.status>=400 && error.status<500 && error.status!==429)) {
      return this.repo.fail(row,'failed');
    }
    const seconds = Math.max(2 ** row.attempts, Number(error.retryAfter) || 0);
    this.repo.retry(row,Date.now()+seconds*1000);
  }

  // In continuous mode, resume as soon as a worker is free. Coalesce
  // completions and yield to I/O before reading the next batch.
  start(slots) {
    this.slots = slots;
    this.pump();
  }

  resume() {
    if (!this.slots || this.stopped || this.scheduled) return;
    this.scheduled = setImmediate(()=>{
      this.scheduled = null;
      try { this.pump(); }
      catch { console.error('Could not read command log.'); }
    });
  }

  // At most one command or reply per chat at a time. Slow validation of a
  // career board must not hold up getUpdates or other recipients.
  pump() {
    if (this.stopped || this.running.size>=8) return;
    for (const row of this.repo.ready(this.botId,Date.now())) {
      if (this.running.has(row.user_id)) continue;
      const task = this.process(row)
        .then(()=>this.resume())
        .catch(()=>console.error('Command log error.'))
        .finally(()=>this.running.delete(row.user_id));
      this.running.set(row.user_id,task);
      if (this.running.size>=8) break;
    }
  }

  async stop() {
    this.stopped = true;
    clearImmediate(this.scheduled);
    await Promise.allSettled(this.running.values());
  }
}
