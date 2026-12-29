// The steps both app pages share before anything else: connect, sign in, set up the account.
import { api, getConfig, getFunds } from './api.js';
import { FAUCET } from './config.js';
import { copy, friendly, h, notice, primary, run, secondary, show } from './dom.js';
import { formatStroops, toStroops } from './money.js';
import { sessionStore, walletStore } from './storage.js';
import * as wallet from './wallet.js';

export const state = { config: null, funds: null };
export const session = () => {
  const s = sessionStore.get();
  return s && s.address === wallet.current()?.address ? s : null;
};
export const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;

// Signs out here at once; telling the service happens in the background.
export function signOut() {
  const token = session()?.token;
  sessionStore.set(null);
  wallet.forget();
  state.funds = null;
  if (token) api('/auth/logout', { method: 'POST', body: {}, token }).catch(() => {});
}

export async function refreshFunds() {
  const w = wallet.current();
  if (!w || !state.config) return null;
  const funds = await getFunds(state.config, w.address);
  if (wallet.current()?.address === w.address) { state.funds = funds; drawAccount(); }
  return funds;
}

// ---------- account button in the header ----------
let onSignOut = () => {};
export function drawAccount() {
  const slot = document.getElementById('account');
  const w = wallet.current();
  if (!w) return slot.replaceChildren();
  const balance = state.funds ? `${formatStroops(toStroops(state.funds.balance))} USDC` : null;
  const existing = slot.querySelector('button.account');
  if (existing && slot.dataset.address === w.address) {
    slot.querySelector('.account-balance').textContent = balance ?? '';
    slot.querySelector('.panel-balance').textContent = balance ?? 'Not loaded yet';
    return undefined;
  }
  slot.dataset.address = w.address;

  const panel = h('div', { id: 'account-panel', class: 'account-panel', hidden: true },
    h('p', { class: 'label' }, wallet.isTest(w) ? 'Test wallet (testnet only)' : (w.name || 'Wallet')),
    h('p', { class: 'mono address' }, w.address),
    secondary('Copy address', (e) => copy(w.address, e.currentTarget)),
    h('p', { class: 'label' }, 'Balance'),
    h('p', { class: 'panel-balance' }, balance ?? 'Not loaded yet'),
    wallet.isTest(w) && testKey(),
    secondary('Sign out', () => { signOut(); setOpen(false); drawAccount(); onSignOut(); }, { id: 'sign-out' }));
  const btn = h('button', { type: 'button', class: 'account', 'aria-expanded': 'false', 'aria-controls': 'account-panel' },
    h('span', { class: 'sr-only' }, 'Account '),
    h('span', { class: 'account-balance' }, balance ?? ''),
    h('span', { class: 'mono' }, short(w.address)));
  const setOpen = (open) => { panel.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', () => setOpen(panel.hidden));
  slot.onkeydown = (e) => { if (e.key === 'Escape' && !panel.hidden) { setOpen(false); btn.focus(); } };
  slot.onfocusout = (e) => { if (e.relatedTarget && !slot.contains(e.relatedTarget)) setOpen(false); };
  return slot.replaceChildren(btn, panel);
}
document.addEventListener('click', (e) => {
  const slot = document.getElementById('account');
  const panel = document.getElementById('account-panel');
  if (panel && !panel.hidden && !e.composedPath().includes(slot)) { panel.hidden = true; slot.querySelector('.account').setAttribute('aria-expanded', 'false'); }
});

function testKey() {
  const box = h('div', { class: 'test-key' });
  const reveal = secondary('Show secret key', () => {
    const key = h('input', { type: 'text', readonly: true, class: 'field mono', 'aria-label': 'Secret key of your test wallet', value: wallet.testSecret(), spellcheck: 'false' });
    box.replaceChildren(
      h('p', { class: 'hint' }, 'Anyone with this key controls the test wallet. Use it on testnet only and never send real money to it.'),
      key, secondary('Copy secret key', (e) => copy(key.value, e.currentTarget)));
    key.focus();
    key.select();
  }, { id: 'show-key' });
  box.append(reveal);
  return box;
}

// ---------- gate ----------
const card = (...children) => h('section', { class: 'panel' }, ...children);
const stepper = (n) => h('p', { class: 'eyebrow' }, `Step ${n} of 3`);

// onStart runs once the config is loaded, and may return true to take over the page.
// onSignedOut runs on sign-out. onReady runs when the account can hold USDC.
export function start({ role, onReady, onStart = () => false, onSignedOut = () => {} }) {
  onSignOut = () => { onSignedOut(); screenConnect(); };
  const next = () => advance().catch(failed);
  const gate = {
    next,
    // Call with any error from a signed-in request. Returns true when it was handled by showing a screen.
    recover(e) {
      if (e.status === 401) { sessionStore.set(null); screenSignIn('Your session ended. Sign in again to continue.'); return true; }
      if (e.code === 'not_onboarded') { screenSetUp(); return true; }
      if (e.code === 'trustline_unusable') { screenUnusable(e.message); return true; }
      return walletGone(e);
    },
  };
  drawAccount();
  load();
  return gate;

  async function load() {
    try {
      state.config = await getConfig();
    } catch (e) {
      return show('error', card(h('h2', {}, 'We can’t load the app'), notice('err', friendly(e)), primary('Try again', (ev) => run(ev.currentTarget, 'Trying again…', load))));
    }
    return onStart(gate) || next();
  }
  function failed(e) {
    if (gate.recover(e)) return;
    show('error', card(h('h2', {}, 'Something got in the way'), notice('err', friendly(e)), primary('Try again', (ev) => run(ev.currentTarget, 'Trying again…', advance))));
  }

  async function advance() {
    drawAccount();
    if (!wallet.current()) return screenConnect();
    if (!session()) return screenSignIn();
    await refreshFunds();
    if (state.funds.frozen) return screenUnusable();
    if (!state.funds.ready) return screenSetUp();
    return onReady(gate);
  }

  function screenConnect(message) {
    drawAccount();
    show('connect', card(stepper(1),
      h('h2', {}, 'Connect a Stellar wallet'),
      h('p', { class: 'hint' }, role === 'work' ? 'You’re paid to this wallet when your answer matches.' : 'Your wallet pays for the question, and refunds come back to it.'),
      h('p', { class: 'hint' }, 'Using Freighter? It’s listed under its new name, Varial.'),
      message && notice('err', message),
      primary('Connect wallet', (e) => run(e.currentTarget, 'Opening wallets…', async () => { await wallet.connectExtension(); await advance(); }), { id: 'connect-btn' }),
      h('div', { class: 'alt' },
        h('p', { class: 'hint' }, 'No wallet extension? Try it with a throwaway wallet, made in this browser. Test only: never send real money to it.'),
        secondary('Use a test wallet', (e) => run(e.currentTarget, 'Creating your test wallet…', async () => { await wallet.connectTest(state.config); await advance(); }), { id: 'test-wallet-btn' }))));
  }

  function screenSignIn(message) {
    const w = wallet.current();
    show('signin', card(stepper(2),
      h('h2', {}, 'Sign in'),
      h('p', { class: 'hint' }, 'Sign a message to prove this wallet is yours. It is free and can’t move any money.'),
      h('p', { class: 'mono wallet-line' }, `${wallet.isTest(w) ? 'Test wallet' : w.name || 'Wallet'} ${short(w.address)}`),
      message && notice('info', message),
      primary('Sign in', (e) => run(e.currentTarget, 'Preparing…', async (say) => { await signIn(say); await advance(); }, walletGone), { id: 'signin-btn' }),
      secondary('Use another wallet', () => { signOut(); onSignOut(); })));
  }

  async function signIn(say) {
    const { address } = wallet.current();
    const { transaction, networkPassphrase } = await api(`/auth/challenge?address=${encodeURIComponent(address)}`);
    const s = await wallet.stellar();
    if (networkPassphrase !== state.config.networkPassphrase) throw new s.UnsafeTransactionError('login for another network');
    s.checkLogin(transaction, { passphrase: state.config.networkPassphrase, address });
    if (!wallet.isTest()) say('Waiting for your wallet…');
    const signed = await wallet.sign(transaction);
    say('Signing in…');
    const { token, address: who, expiresAt } = await api('/auth/token', { method: 'POST', body: { transaction: signed } });
    if (who !== address) throw new Error('Signed in as a different account. Please try again.');
    sessionStore.set({ token, address, expiresAt });
  }

  function screenSetUp() {
    show('setup', card(stepper(3),
      h('h2', {}, 'Set up your account for free'),
      h('p', { class: 'hint' }, 'Stellar accounts have to opt in before they can hold USDC. We pay the network’s costs, so you don’t need any XLM. You only sign.'),
      primary('Set up my account', (e) => run(e.currentTarget, 'Preparing…', async (say) => { await setUp(say); await advance(); }, (err) => err.code !== 'not_onboarded' && gate.recover(err)), { id: 'setup-btn' })));
  }

  // The account opted in to USDC, but can't receive it: only the person or the issuer can change that.
  function screenUnusable(reason = 'The USDC issuer has frozen it on this account.') {
    show('unusable', card(
      h('h2', {}, 'This account can’t receive USDC'),
      notice('warn', reason.charAt(0).toUpperCase() + reason.slice(1)),
      h('p', { class: 'hint' }, 'Fix it in your wallet and check again, or use another wallet.'),
      primary('Check again', (e) => run(e.currentTarget, 'Checking…', async () => { state.config = await getConfig(); await advance(); }, gate.recover), { id: 'recheck-btn' }),
      secondary('Use another wallet', () => { signOut(); onSignOut(); })));
  }

  async function setUp(say) {
    const { address } = wallet.current();
    const s = await wallet.stellar();
    for (let attempt = 0; ; attempt++) {
      try {
        say('Preparing…');
        const { xdr } = await api('/sponsor/onboard/build', { method: 'POST', body: { address } });
        s.checkOnboarding(xdr, { passphrase: state.config.networkPassphrase, address, asset: state.config.asset });
        if (!wallet.isTest()) say('Waiting for your wallet…');
        const signed = await wallet.sign(xdr);
        say('Setting up on Stellar…');
        await api('/sponsor/onboard/submit', { method: 'POST', body: { xdr: signed }, timeout: 90000 });
        break;
      } catch (e) {
        if (e.code === 'already_onboarded') break;
        // Someone else was set up at the same moment: build and sign again.
        if (e.code !== 'stale_sequence' || attempt >= 2) throw e;
        say('The network moved on. One more signature…');
      }
    }
    for (let i = 0; i < 10; i++) { // Horizon can lag a few seconds behind
      if ((await refreshFunds())?.ready) return;
      await new Promise((r) => { setTimeout(r, 1000); });
    }
    throw new Error('Your account is set up, but the network hasn’t caught up yet. Please try again in a few seconds.');
  }

  function walletGone(e) {
    if (e.code !== 'wallet_missing') return false;
    walletStore.set(null);
    screenConnect(e.message);
    return true;
  }
}

export function fundsScreen({ needed, onFunded }) {
  const { address } = wallet.current();
  const status = h('p', { class: 'hint', role: 'status' }, 'We check your balance every few seconds.');
  let timer = null;
  const check = async () => {
    const f = await refreshFunds().catch(() => null);
    if (!status.isConnected) return true;
    if (f && toStroops(f.balance) >= needed) { clearInterval(timer); onFunded(); return true; }
    return false;
  };
  show('funds', card(
    h('h2', {}, 'Get free testnet USDC'),
    h('p', { class: 'hint' }, `A question costs ${formatStroops(needed)} USDC and you have ${formatStroops(toStroops(state.funds.balance))}. Circle’s faucet gives out testnet USDC for free. Choose “Stellar Testnet” there and paste your address.`),
    h('p', { class: 'label', id: 'addr-label' }, 'Your address'),
    h('div', { class: 'copy-row' },
      h('p', { class: 'mono address', 'aria-labelledby': 'addr-label' }, address),
      secondary('Copy address', (e) => copy(address, e.currentTarget), { id: 'copy-address' })),
    h('a', { class: 'cta', href: FAUCET, target: '_blank', rel: 'noopener noreferrer', id: 'faucet-link' }, 'Open Circle’s faucet', h('span', { class: 'sr-only' }, ' (opens in a new tab)')),
    status,
    secondary('Check again now', async (e) => { const b = e.currentTarget; await run(b, 'Checking…', async () => { if (!await check()) status.textContent = 'Nothing has arrived yet. The faucet can take a minute.'; }); })));
  timer = setInterval(() => (status.isConnected ? check() : clearInterval(timer)), 5000);
}
