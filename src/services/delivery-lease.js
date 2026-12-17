import { randomUUID } from 'node:crypto';

// One live sender per recipient, even if a manual scan overlaps a timer.
// Never hold a SQLite transaction open while waiting for Ollama or Telegram.
const leaseTime = 90_000;

export async function withDeliveryLease({notifications, settings, transaction}, active, work) {
  const token = randomUUID();
  const now = Date.now();
  if (!transaction(() => notifications.acquire(token, now, now + leaseTime))) return;

  function renew() {
    const time = Date.now();
    return active() && notifications.renew(token, time, time + leaseTime);
  }

  const lease = {
    renew,
    begin(ids) {
      return transaction(() => {
        if (!renew()) return false;
        notifications.transition(ids, 'pending', 'sending');
        return true;
      });
    },
    finish(ids, state, changes = {}) {
      return transaction(() => {
        if (!renew()) return false;
        notifications.transition(ids, 'sending', state);
        if (Object.keys(changes).length) settings.patch(changes);
        return true;
      });
    },
  };
  try {
    await work(lease);
  } finally {
    notifications.release(token);
  }
}
