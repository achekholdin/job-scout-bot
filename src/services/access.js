// Members can use the existing public catalog and manage their own data.
// New commands are owner-only until explicitly reviewed here.
const memberCommands = new Set([
  'start', 'menu', 'help', 'version', 'cancel',
  'filters', 'filter', 'draft', 'searches', 'add', 'set', 'remove',
  'find', 'preview', 'incomplete', 'job', 'feedback', 'saved', 'applied',
  'pause', 'resume', 'toggle', 'quiet', 'timezone', 'delivery', 'notifications',
]);

export function resolveUser(store, message, sender) {
  if (!sender || sender.is_bot || message?.chat?.type !== 'private') return null;
  const id = String(sender.id);
  if (!/^[1-9]\d*$/.test(id) || id !== String(message.chat.id)) return null;
  return store.forUser(id);
}

export function permitted(role, command, callback) {
  if (role === 'owner') return !callback || !['allow','revoke','users'].includes(command);
  return role === 'member' && memberCommands.has(command);
}

export function manageAccess(store, command, args) {
  if (command === 'users') {
    const users = store.users();
    return users.length ? users.map(user =>
      `${user.user_id} — ${user.role === 'member' ? 'участник' : 'доступ отозван'}`).join('\n')
      : 'Участников нет. Чтобы выдать доступ, отправьте /allow ID.';
  }
  if (command === 'allow') {
    if (!store.allow(args)) return 'У пользователя уже есть доступ.';
    return `Доступ выдан пользователю ${args}. Он может открыть /start в личном чате с ботом. При активных участниках сбор почты отключён.`;
  }
  if (command === 'revoke') {
    return store.revoke(args) ? `Доступ пользователя ${args} отозван. Его поиски и отметки сохранены.`
      : 'У пользователя нет доступа.';
  }
  throw Error('Неизвестная команда управления доступом.');
}
