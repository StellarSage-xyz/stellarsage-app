import { TESTNET } from './config.js';
import { testKeyStore, walletStore } from './storage.js';

const TEST_ID = 'test-wallet';
export const stellar = () => import('./stellar.js');

export const current = () => {
  const w = walletStore.get();
  return w?.id && /^G[A-Z2-7]{55}$/.test(w.address ?? '') ? w : null;
};
export const isTest = (w = current()) => w?.id === TEST_ID;
export const testSecret = () => testKeyStore.get();

export async function connectExtension() {
  const { pick } = await import('./wallet-kit.js');
  const w = await pick();
  walletStore.set(w);
  return w;
}

// A key generated in this browser, for testnet only. It is reused until the browser's site data is cleared.
export async function connectTest(config) {
  if (config.networkPassphrase !== TESTNET) throw new Error('Test wallets only work on testnet.');
  const s = await stellar();
  let secret = testKeyStore.get();
  if (!secret || !s.isSecret(secret)) {
    secret = s.newSecret();
    if (!testKeyStore.set(secret)) throw new Error('Your browser is blocking storage, so a test wallet can’t be saved here.');
  }
  const w = { id: TEST_ID, name: 'Test wallet', address: s.addressOf(secret) };
  walletStore.set(w);
  return w;
}

export const forget = () => walletStore.set(null);

// Signs with the connected wallet, then makes sure we got back what we asked for.
export async function sign(xdr) {
  const w = current();
  const s = await stellar();
  const signed = isTest(w)
    ? s.signWithSecret(testKeyStore.get(), xdr, TESTNET)
    : await (await import('./wallet-kit.js')).sign(w, xdr, TESTNET);
  return s.checkSigned(xdr, signed, { passphrase: TESTNET, address: w.address });
}
