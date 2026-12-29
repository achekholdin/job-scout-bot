// Members can use the existing public catalog and manage their own data.
// New commands are owner-only until explicitly reviewed here.
const memberCommands = new Set([
  'display','hub','best','results','language','cv','coach','stats','calendar','follow','folder','diagnose','rank','career','availability','refreshnew','start', 'menu', 'help', 'version', 'cancel', 'setup', 'new', 'day', 'week', 'schedule', 'track', 'companies', 'weekly',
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
      `${user.user_id} — ${user.role === 'member' ? 'member' : 'access revoked'}`).join('\n')
      : 'No members. To grant access, send /allow ID.';
  }
  if (command === 'allow') {
    if (!store.allow(args)) return 'User already has access.';
    return `Access granted to ${args}. They can open /start in a private chat. Mail collection is disabled while members have access.`;
  }
  if (command === 'revoke') {
    return store.revoke(args) ? `Access for ${args} revoked. Searches and marks are retained.`
      : 'User has no access.';
  }
  throw Error('Unknown access command.');
}
