import { randomBytes } from 'node:crypto';

export const dialogLifetime = 30 * 60 * 1000;

// Telegram may reuse a message id in another chat. An edit also keeps the
// message id, so every rendering gets its own short callback namespace.
export function dialogKeyboard(markup) {
  const version = randomBytes(9).toString('base64url');
  const actions = [];
  const inline_keyboard = markup.inline_keyboard.map(row => row.map(button => {
    if (button.url) return button;
    const index = actions.push(button.callback_data) - 1;
    return {...button, callback_data: `dialog ${version} ${index}`};
  }));
  return {markup:{inline_keyboard}, controls:{version, actions}};
}

export function dialogAction(state, data, messageId) {
  if (!messageId || state?.controlsId !== messageId || !state.controls) return null;
  const match = /^dialog ([\w-]+) (\d+)$/.exec(data);
  if (!match || match[1] !== state.controls.version) return null;
  return state.controls.actions[Number(match[2])] ?? null;
}

// Each Store already binds its repositories to one verified user. Serialize
// only that user's commands for the same chat, never the network work of other chats.
export function createDialogs({sessions, searches, transaction}, active = () => true) {
  const tails = new Map();

  function open(chatId) {
    return {
      state: sessions.load(chatId),
      compact(view) { sessions.compact(chatId,view,Date.now()+dialogLifetime); },
      save(state) {
        if (!active()) return;
        sessions.save(chatId, state, Date.now() + dialogLifetime);
        this.state = state;
      },
      clear() {
        if (!active()) return;
        if (this.state) sessions.clear(chatId);
        this.state = null;
      },
      finishDraft(search) {
        if (!active()) throw Error('Access revoked.');
        const id = transaction(() => {
          // The callback acknowledgement awaited Telegram before this write.
          const current = sessions.load(chatId);
          if (current?.draft?.step !== 'modes' || current.controls.version !== this.state.controls.version) {
            throw Error('Draft expired. Open /filters or restart with /add.');
          }
          const id = searches.add(search);
          sessions.clear(chatId);
          return id;
        });
        this.state = null;
        return id;
      },
    };
  }

  return async function withDialog(chat, handle) {
    const chatId = String(chat);
    const previous = tails.get(chatId) ?? Promise.resolve();
    const run = previous.then(() => active() ? handle(open(chatId)) : undefined);
    const tail = run.then(() => {}, () => {});
    tails.set(chatId, tail);
    try {
      return await run;
    } finally {
      if (tails.get(chatId) === tail) tails.delete(chatId);
    }
  };
}
