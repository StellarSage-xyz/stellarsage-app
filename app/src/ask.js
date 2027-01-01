import './menu.js';
import { api, getConfig } from './lib/api.js';
import { txLink } from './lib/config.js';
import { clearFailure, announce, extLink, friendly, h, notice, primary, run, secondary, show } from './lib/dom.js';
import { fundsScreen, refreshFunds, session, start, state } from './lib/gate.js';
import { formatStroops, toStroops } from './lib/money.js';
import { follow } from './lib/question.js';
import { pendingStore } from './lib/storage.js';
import { draftFrom, optionsOf, questionText } from './lib/study.js';
import * as wallet from './lib/wallet.js';

const MAX_QUESTION = 500;
const blank = (kind = 'check') => ({ question: '', mine: '', kind, choices: ['', ''] });
const extra = document.getElementById('extra');
const usdc = (stroops) => `${formatStroops(stroops)} USDC`;
const panel = (...c) => h('section', { class: 'panel' }, ...c);

let gate;
let draft = blank();
let challenge = null; // the server's offer for `draft`, reused while it is unchanged and fresh
let watching = null; // AbortController of the question on screen

const price = () => BigInt(state.config.priceStroops);

// ---------- where to go after sign-in ----------
async function home() {
  // A question that may be paid for always comes first.
  const [pending] = pendingStore.for(wallet.current().address);
  if (pending) { drawHistory().catch(() => {}); return watch(pending); }
  if (watching) return undefined;
  const running = (await drawHistory())?.find((q) => ['in_progress', 'settlement_failed'].includes(q.status));
  if (running) return watch({ questionId: running.questionId, payer: wallet.current().address, question: running.question });
  return compose();
}

function compose(message) {
  if (toStroops(state.funds?.balance ?? '0') < price()) return fundsScreen({ needed: price(), onFunded: () => compose() });

  const count = h('span', { class: 'hint count' }, `${draft.question.length}/${MAX_QUESTION}`);
  const text = h('textarea', {
    id: 'question', class: 'field', rows: 3, maxlength: MAX_QUESTION, required: true, value: draft.question,
    placeholder: 'What is the derivative of x²?', oninput: () => { draft.question = text.value; count.textContent = `${text.value.length}/${MAX_QUESTION}`; },
  });
  const mine = h('input', { id: 'mine', type: 'text', class: 'field', maxlength: 200, autocomplete: 'off', value: draft.mine, placeholder: '2x', oninput: () => { draft.mine = mine.value; } });
  const mineBox = h('div', { class: 'choices' });
  const choicesBox = h('div', { class: 'choices' });
  const drawChoices = (focusLast) => {
    mineBox.replaceChildren(...(draft.kind === 'check' ? [h('label', { for: 'mine', class: 'label' }, 'Your answer'), mine] : []));
    choicesBox.replaceChildren();
    if (draft.kind !== 'choices') return;
    choicesBox.append(...draft.choices.map((c, i) => h('div', { class: 'choice-row' },
      h('input', { type: 'text', class: 'field', maxlength: 100, value: c, 'aria-label': `Choice ${i + 1}`, placeholder: `Choice ${i + 1}`, oninput: (e) => { draft.choices[i] = e.target.value; } }),
      draft.choices.length > 2 && h('button', { type: 'button', class: 'icon', 'aria-label': `Remove choice ${i + 1}`, onclick: () => { draft.choices.splice(i, 1); drawChoices(true); } }, '×'))));
    if (draft.choices.length < 6) choicesBox.append(secondary('Add a choice', () => { draft.choices.push(''); drawChoices(true); }, { id: 'add-choice' }));
    if (focusLast) [...choicesBox.querySelectorAll('input')].at(-1).focus();
  };
  const kind = (value, label, hint) => h('label', { class: 'kind' },
    h('input', { type: 'radio', name: 'kind', value, checked: draft.kind === value, onchange: () => { draft.kind = value; drawChoices(); } }),
    h('span', {}, h('span', { class: 'kind-label' }, label), h('span', { class: 'hint' }, hint)));
  const problem = h('p', { class: 'notice err', role: 'alert', hidden: true });
  const fail = (msg, field) => { problem.textContent = msg; problem.hidden = false; field?.focus(); };
  const submit = h('button', { type: 'submit', class: 'cta', id: 'review-btn' }, 'Review and pay');

  const form = h('form', {
    novalidate: true,
    oninput: () => { problem.hidden = true; },
    onsubmit: (e) => {
      e.preventDefault();
      problem.hidden = true;
      clearFailure(form);
      if (!text.value.trim()) return fail('Type your question first.', text);
      if (draft.kind === 'check' && !mine.value.trim()) return fail('Type your own answer too, so people can check it.', mine);
      const options = optionsOf(draft);
      if (options && options.length < 2) return fail('Add at least two choices.', choicesBox.querySelector('input'));
      if (options && new Set(options.map((o) => o.toLowerCase())).size !== options.length) return fail('Each choice must be different.', choicesBox.querySelector('input'));
      return run(submit, 'Checking…', async () => { if (!wallet.current()) return gate.next(); await prepare(); return review(); }, (err) => gate.recover(err));
    },
  },
  h('div', { class: 'field-head' }, h('label', { for: 'question', class: 'label' }, 'Question'), count),
  text,
  h('fieldset', {}, h('legend', { class: 'label' }, 'What do you need?'),
    kind('check', 'Check my answer', 'People say if it’s correct or not'),
    kind('yesno', 'Yes or no', 'For a question with a clear answer'),
    kind('choices', 'Multiple choice', 'Two to six choices'),
    kind('text', 'Short answer', 'A name, number or a few words')),
  mineBox, choicesBox, crowd(state.config.onlineWorkers), problem, submit,
  h('p', { class: 'hint' }, 'For adult learners, 18 or over. The people who answer are not verified teachers. Don’t use it for graded work or exams, and leave out names and personal details.'));
  drawChoices();
  return show('compose', panel(h('h2', {}, 'What are you studying?'), message && notice('info', message), form));
}

// Says plainly when a question will probably just be refunded.
function crowd(online) {
  const need = state.config.minAnswers;
  if (online >= need) return h('p', { class: 'hint crowd' }, `${online} people are online now.`);
  const who = online === 0 ? 'Nobody is online right now' : online === 1 ? 'Only one person is online right now' : `Only ${online} people are online right now`;
  return h('p', { class: 'notice warn crowd' }, `${who}, and at least ${need} have to answer. Your question will probably be refunded.`);
}

async function prepare() {
  const want = { question: questionText(draft), options: optionsOf(draft), payer: wallet.current().address };
  const key = JSON.stringify(want);
  if (challenge?.key === key && new Date(challenge.expiresAt) - Date.now() > 6 * 60_000) {
    state.config.onlineWorkers = (await getConfig()).onlineWorkers;
    challenge.onlineWorkers = state.config.onlineWorkers;
    return;
  }
  const { options, ...rest } = want;
  const c = await api('/oracle', { method: 'POST', body: options ? want : rest, ok: [402] });
  const { config } = state;
  const same = /^\d{1,20}$/.test(c.questionId) && c.accessToken && c.payer === want.payer && c.contractId === config.contractId
    && c.network === config.networkPassphrase && String(c.amountStroops) === String(config.priceStroops);
  if (!same) throw new Error('The price or payment details changed. Reload the page and try again.');
  challenge = { ...c, key, question: want.question, options };
}

function review() {
  const c = challenge;
  const row = (dt, ...dd) => h('div', {}, h('dt', {}, dt), h('dd', {}, ...dd));
  show('review', panel(
    h('h2', {}, 'Check and pay'),
    h('p', { class: 'question' }, c.question),
    h('dl', { class: 'facts' },
      row('Answers', c.options ? c.options.join(' · ') : 'Short answer'),
      row('Price', h('strong', {}, usdc(c.amountStroops)), ' (testnet)'),
      row('Network fee', 'Paid by us'),
      row('If people agree', 'You get the answer, and they get paid'),
      row('If they don’t', 'You get all of it back')),
    crowd(c.onlineWorkers),
    primary(`Pay ${usdc(c.amountStroops)}`, ({ currentTarget: btn }) => {
      const here = () => btn.isConnected; // false once this screen has been left
      return run(btn, 'Preparing…', (say) => pay(c, say, here), (err) => !here() || gate.recover(err));
    }, { id: 'pay-btn' }),
    secondary('Edit question', () => compose(), { id: 'edit-btn' })));
}

// Nothing is saved or sent if the person leaves the review screen or switches wallets before the signature is back.
async function pay(c, say, here) {
  const { config } = state;
  const { payer } = c;
  const switched = () => {
    if (wallet.current()?.address === payer) return false;
    challenge = null;
    gate.next();
    return true;
  };
  if (switched()) return;
  if (new Date(c.expiresAt) - Date.now() < 6 * 60_000) { // signing and sending must fit in the time left
    await prepare();
    if (!here()) return;
    c = challenge;
  }
  const s = await wallet.stellar();
  const details = { passphrase: config.networkPassphrase, contractId: config.contractId, sacId: config.asset.sacId, payer, questionId: c.questionId, amountStroops: String(c.amountStroops) };
  const unsigned = await s.buildSubmit(details, config.rpcUrl).catch((e) => {
    if (e?.code === 'unsafe_transaction') throw e;
    throw new Error('We couldn’t prepare the payment on the Stellar network. Nothing was charged. Please try again.');
  });
  if (!here() || switched()) return;
  if (!wallet.isTest()) say('Waiting for your wallet…');
  const signedXdr = await wallet.sign(unsigned);
  if (!here() || switched()) return;
  const p = {
    questionId: c.questionId, accessToken: c.accessToken, payer, question: c.question, options: c.options,
    signedXdr, xdrExpiresAt: s.expiresAt(signedXdr, config.networkPassphrase), signedAt: Date.now(),
  };
  if (!pendingStore.save(p)) throw new Error('Your browser is blocking storage, so we couldn’t recover your question after a reload. Allow storage for this site, then try again. Nothing was charged.');
  challenge = null;
  watch({ ...p, fresh: true });
}

// ---------- waiting ----------
async function watch(p) {
  watching?.abort();
  const ctl = new AbortController();
  watching = ctl;
  const steps = ['Payment locked in escrow', 'People are checking it', 'Settling on Stellar'].map((t) => h('li', {}, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', {}, t)));
  const status = h('p', { class: 'hint wait-status', role: 'status' });
  const setStep = (n) => steps.forEach((li, i) => {
    li.className = i < n ? 'done' : i === n ? 'now' : '';
    i === n ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current');
  });
  const say = (t) => { if (status.textContent !== t) status.textContent = t; };
  setStep(0);
  say(p.signedXdr ? 'Sending your payment…' : 'Finding your question…');
  show('waiting', panel(
    h('h2', {}, 'Waiting for your answer'),
    h('p', { class: 'question' }, p.question),
    h('ol', { class: 'steps' }, ...steps), status,
    h('p', { class: 'hint' }, 'You can reload or close this page. Your question will be here when you come back.')));

  let settleTimer = null;
  const onStage = (stage) => {
    if (stage === 'paying') { setStep(0); say('Sending your payment…'); }
    if (stage === 'checking') say('Checking your payment on Stellar…');
    if (stage === 'live') {
      if (!p.liveAt) {
        p.liveAt = Date.now();
        if (p.accessToken) pendingStore.save({ ...p, fresh: undefined });
        refreshFunds().catch(() => {});
      }
      const left = p.liveAt + state.config.quorumTimeoutMs - Date.now();
      const settling = left <= 0;
      setStep(settling ? 2 : 1);
      say(settling ? 'Counting answers and settling the payment…' : `Your question is live. Answers close within ${Math.round(state.config.quorumTimeoutMs / 1000)} seconds.`);
      if (!settling) { clearTimeout(settleTimer); settleTimer = setTimeout(() => watching === ctl && onStage('live'), left + 50); }
    }
    if (stage === 'delayed') { setStep(2); say('Settling is taking longer than usual. We keep trying, and your money is still safe in the escrow contract.'); }
    if (stage === 'offline') say('We’re having trouble reaching StellarSage. Your question is saved, and we keep trying.');
  };

  let r;
  try {
    r = await follow(p, { onStage, signal: ctl.signal, session: session()?.token });
  } catch (e) {
    if (ctl.signal.aborted) return;
    watching = null;
    if (gate.recover(e)) return;
    show('error', panel(h('h2', {}, 'We lost track of your question'), notice('err', friendly(e)), primary('Try again', () => watch({ ...p, fresh: undefined }))));
    return;
  } finally {
    clearTimeout(settleTimer);
  }
  watching = null;
  pendingStore.remove(p.questionId);
  result(p, r);
  if (session()) { refreshFunds().catch(() => {}); drawHistory().catch(() => {}); }
}

// ---------- the ending ----------
const REASONS = [
  [/no worker answered/i, 'Nobody answered in time.'],
  [/^only (\d+) of at least (\d+)/i, (m) => `Only ${m[1]} of the ${m[2]} answers we need arrived in time.`],
  [/no two answers matched|no matching/i, 'No two answers matched.'],
  [/^(agreement|confidence)/i, 'People answered, but too few of them agreed.'],
  [/reclaimed/i, 'The payment was reclaimed from the contract.'],
];
function humanReason(reason) {
  for (const [re, out] of REASONS) {
    const m = re.exec(reason ?? '');
    if (m) return typeof out === 'string' ? out : out(m);
  }
  return reason ? `The service reported: ${reason}.` : 'The question couldn’t be completed.';
}

function result(p, r) {
  const again = (label = 'Ask another question', keep = false) => primary(label, () => {
    if (!keep) draft = blank(draft.kind);
    if (!session()) return gate.next(); // recovered without a sign-in
    return run(document.getElementById('again-btn'), 'Loading…', async () => {
      state.config = await getConfig();
      await refreshFunds();
      await home();
    }, (e) => gate.recover(e));
  }, { id: 'again-btn' });
  const link = (hash, text) => hash && h('p', {}, extLink(txLink(hash), text));

  if (r.status === 'resolved') {
    announce(`Answer: ${r.answer}`);
    return show('resolved', panel(
      h('p', { class: 'eyebrow ok-text' }, 'Answered'),
      h('h2', { class: 'answer' }, r.answer ?? 'Answered'),
      h('p', { class: 'question small' }, p.question),
      r.totalAnswers > 0 && h('p', {}, `${r.matchingWorkers} of ${r.totalAnswers} people agreed (${Math.round(r.confidence * 100)}%).`),
      h('p', { class: 'hint' }, 'They are other people online, not verified teachers. Compare it with your course material.'),
      link(r.payoutTx, 'See the payout on stellar.expert'),
      again()));
  }
  if (r.status === 'refunded') {
    return show('refunded', panel(
      h('p', { class: 'eyebrow warn-text' }, 'Refunded'),
      h('h2', {}, 'No answer this time. You got your money back.'),
      h('p', { class: 'question small' }, p.question),
      h('p', {}, humanReason(r.reason)),
      h('p', { class: 'hint' }, `All ${usdc(price())} went back to your wallet.`),
      link(r.refundTx, 'See the refund on stellar.expert'),
      again()));
  }
  if (r.status === 'not_paid') {
    draft = draftFrom(p);
    return show('not-paid', panel(
      h('h2', {}, 'The payment didn’t go through'),
      h('p', { class: 'question small' }, p.question),
      r.error && notice('err', r.error.code === 'payment_would_fail' ? 'The network would reject this payment. Check that you have enough USDC.' : friendly(r.error)),
      h('p', {}, 'Your question wasn’t sent. If the payment still arrives late, it is refunded automatically.'),
      again('Try again', true)));
  }
  return show('unknown', panel(
    h('h2', {}, 'We can’t find this question any more'),
    h('p', { class: 'question small' }, p.question),
    h('p', {}, 'If you paid for it and it was never settled, the escrow contract lets you take the money back about an hour after paying.'),
    h('p', {}, h('a', { class: 'link', href: '/about#reclaim' }, 'How that works')),
    h('p', { class: 'hint mono address' }, `Question ID ${p.questionId}`),
    again()));
}

// ---------- history ----------
async function drawHistory() {
  const s = session();
  if (!s) { extra.replaceChildren(); return null; }
  let questions;
  try {
    ({ questions } = await api('/me/questions', { token: s.token }));
  } catch (e) {
    if (e.status === 401) throw e;
    extra.replaceChildren(h('section', { class: 'panel plain' }, h('h2', {}, 'Your questions'), h('p', { class: 'hint' }, 'We couldn’t load your earlier questions just now.')));
    return null;
  }
  const paid = questions.filter((q) => ['in_progress', 'resolved', 'refunded', 'settlement_failed'].includes(q.status));
  const label = { in_progress: 'In progress', resolved: 'Answered', refunded: 'Refunded', settlement_failed: 'Settling' };
  extra.replaceChildren(h('section', { class: 'panel plain', id: 'history' }, h('h2', {}, 'Your questions'),
    paid.length ? h('ul', { class: 'rows' }, ...paid.map((q) => {
      const tx = q.payoutTx ?? q.refundTx;
      return h('li', {},
        h('div', { class: 'row-main' }, h('p', { class: 'row-title' }, q.question),
          h('p', { class: 'hint' }, q.status === 'resolved' ? `Answer: ${q.answer ?? 'unknown'}` : q.status === 'refunded' ? humanReason(q.reason) : 'Not finished yet')),
        h('div', { class: 'row-side' }, h('span', { class: `tag ${q.status}` }, label[q.status]),
          h('time', { class: 'hint', datetime: q.createdAt }, new Date(q.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })),
          tx && extLink(txLink(tx), 'Transaction')));
    })) : h('p', { class: 'hint' }, 'Nothing here yet. Questions you pay for show up here.')));
  return paid;
}

gate = start({
  role: 'ask',
  // A question that may be paid for is followed right away, even before signing in again.
  onStart: () => {
    const w = wallet.current();
    const [pending] = w && !session() ? pendingStore.for(w.address) : [];
    if (pending) watch(pending);
    return !!pending;
  },
  onSignedOut: () => {
    watching?.abort();
    watching = null;
    challenge = null;
    draft = blank();
    extra.replaceChildren();
  },
  onReady: home,
});
