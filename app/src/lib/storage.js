// Browser storage. Blocked or broken storage must never break the page.
const read = (area, key) => { try { return JSON.parse(area().getItem(key)); } catch { return null; } };
const write = (area, key, value) => {
  try { value == null ? area().removeItem(key) : area().setItem(key, JSON.stringify(value)); return true; } catch { return false; }
};
const local = () => localStorage;
const session = () => sessionStorage;

export const walletStore = { get: () => read(local, 'stellarsage.wallet'), set: (v) => write(local, 'stellarsage.wallet', v) };
export const testKeyStore = { get: () => read(local, 'stellarsage.testKey'), set: (v) => write(local, 'stellarsage.testKey', v) };

export const sessionStore = {
  get() {
    const s = read(session, 'stellarsage.session');
    return s?.token && new Date(s.expiresAt) > new Date() ? s : null;
  },
  set: (v) => write(session, 'stellarsage.session', v),
};

// Questions that may have been paid for and have no known ending yet, newest first.
// They survive reloads and closed tabs so a payment is never lost track of.
export const pendingStore = {
  all: () => { const v = read(local, 'stellarsage.pending'); return Array.isArray(v) ? v : []; },
  for: (payer) => pendingStore.all().filter((p) => p.payer === payer),
  save: (p) => write(local, 'stellarsage.pending', [p, ...pendingStore.all().filter((x) => x.questionId !== p.questionId)].slice(0, 20)),
  remove: (id) => write(local, 'stellarsage.pending', pendingStore.all().filter((x) => x.questionId !== id)),
};
