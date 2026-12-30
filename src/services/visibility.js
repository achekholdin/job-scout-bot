import { createHash } from 'node:crypto';

// Only known public adapters can contribute to the shared catalog.
const publicTypes = new Set([
  'devbg', 'himalayas', 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday',
  'career', 'recruitee', 'gem', 'workable', 'breezy', 'personio', 'rss',
  'bamboohr', 'naver', 'sea', 'successfactors', 'zerodha',
]);

export function isPrivateSource(source) {
  return Boolean(source.private) || !publicTypes.has(source.type);
}

// Keep Telegram callback IDs short. Public IDs are hexadecimal URL hashes.
// A private link must never match the same URL in another user's namespace.
export function scopedId(id, owner) {
  if (!owner) {
    if (id.startsWith('p:')) throw Error('Invalid public job ID');
    return id;
  }
  return 'p:' + createHash('sha256').update(owner + ':' + id).digest('hex').slice(0, 32);
}
