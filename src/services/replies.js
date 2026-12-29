// Commands prepare serializable replies synchronously. A prompt only becomes
// active once Telegram has supplied the real message ID for every button.
export class Replies {
  items = [];
  dialog = null;

  send(text, markup) {
    const id = -(this.items.length + 1);
    this.items.push({id, text, markup});
    return {message_id:id};
  }

  document(name,content,type='text/plain'){
    this.items.push({document:{name,content,type}});
  }

  edit(messageId, text, markup) {
    this.items.push({edit:messageId, text, markup});
  }
}

export async function sendReply(tg, userId, item) {
  if(item.document) return tg.document(userId,item.document);
  if(item.replace){
    try{
      await tg.call('editMessageText',{chat_id:userId,message_id:item.replace,
        text:item.text.slice(0,4000),reply_markup:item.markup,link_preview_options:{is_disabled:true}});
      return {message_id:item.replace};
    }catch(error){
      if(error.status!==400||error.uncertain) throw error;
      // Only a definitive refusal permits a new message.
    }
  }
  if (item.edit) return tg.call('editMessageText', {
    chat_id:userId, message_id:item.edit, text:item.text, reply_markup:item.markup,
  });
  return tg.send(userId,item.text,item.markup);
}

export function confirmReply(plan, result) {
  const item = plan.items.shift();
  const state = plan.dialog;
  if (!state || item.edit) return;
  for (const [object, key] of [[state,'controlsId'],[state,'boardPrompt'],
      [state.applicationInput,'messageId'],[state.draft,'messageId'],[state.filterInput,'messageId']]) {
    if (object?.[key] === item.id) object[key] = result?.message_id;
  }
}
