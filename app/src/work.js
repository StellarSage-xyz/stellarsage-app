import './menu.js';
import { api } from './lib/api.js';
import { BACKEND, txLink } from './lib/config.js';
import { announce, extLink, h, notice, primary, run, secondary, show } from './lib/dom.js';
import { refreshFunds, session, start, state } from './lib/gate.js';
import { formatStroops } from './lib/money.js';
import { connectStream } from './lib/stream.js';

const extra = document.getElementById('extra');
const usdc = (stroops) => `${formatStroops(stroops)} USDC`;
const panel = (...c) => h('section', { class: 'panel' }, ...c);
const TITLE = document.title;

let stream = null; // set while online (or trying to be)
let connected = false;
let queue = []; // open questions, oldest first: {questionId, question, options, deadline, total, answered}
let outcome = null; // the latest result, shown above the waiting message
let onScreen = null; // questionId of the question being shown
let timer = null;
let poll = null;

// ---------- online / offline ----------
function offlineScreen(message) {
  draw('offline', panel(
    h('h2', {}, 'Ready to help someone learn?'),
    message && notice('info', message),
    h('p', {}, `Go online and study questions show up here. Answer the ones you know. You get about ${Math.round(state.config.quorumTimeoutMs / 1000)} seconds for each. When your answer matches the others, your share is paid to your wallet.`),
    primary('Go online', goOnline, { id: 'online-btn' })));
}

function goOnline() {
  outcome = null;
  stream = connectStream({ url: `${BACKEND}/app/events`, token: session()?.token, onEvent, onState });
  poll = setInterval(() => refreshFunds().catch(() => {}), 30000);
  waitingScreen();
}

function goOffline(message) {
  stop();
  offlineScreen(message);
}

function stop() {
  stream?.close();
  stream = null;
  connected = false;
  queue = [];
  clearInterval(poll);
  clearInterval(timer);
  document.title = TITLE;
}

function onState(s, info) {
  if (!stream) return;
  if (s === 'replaced') return goOffline('You went online in another tab or on another device, so this one went offline.');
  if (s === 'refused') {
    stop();
    if (!gate.recover(info)) offlineScreen('The service didn’t let you go online. Please try again in a moment.');
    return;
  }
  const was = connected;
  connected = s === 'online';
  if (connected && !was) loadEarnings(); // results may have arrived while we were away
  if (connected !== was || document.getElementById('view').dataset.state === 'online') drawLink();
}
window.addEventListener('online', () => stream?.retryNow());

// Only the connection line changes, so nobody loses a half-typed answer.
function drawLink() {
  const el = document.getElementById('link');
  if (!el) return;
  const text = connected ? 'You’re online' : 'Connecting…';
  if (el.lastChild.textContent !== text) el.lastChild.textContent = text;
  el.className = `link-state ${connected ? 'on' : ''}`;
}
const linkState = () => h('p', { id: 'link', role: 'status', class: `link-state ${connected ? 'on' : ''}` }, h('span', { class: 'pulse', 'aria-hidden': 'true' }), h('span', {}, connected ? 'You’re online' : 'Connecting…'));

// ---------- events ----------
function onEvent(event, d) {
  if (event === 'question') return addQuestion(d);
  if (event === 'closed') return closeQuestion(d.questionId);
  if (event === 'result') return showResult(d);
  return undefined;
}

function addQuestion(d) {
  if (typeof d?.questionId !== 'string' || typeof d.question !== 'string' || !Number.isFinite(d.expiresInMs)) return;
  const known = queue.find((q) => q.questionId === d.questionId);
  if (known) { known.deadline = Date.now() + d.expiresInMs; return; } // re-sent after a reconnect
  const options = Array.isArray(d.options) && d.options.every((o) => typeof o === 'string') ? d.options : null;
  queue.push({ questionId: d.questionId, question: d.question, options, total: Math.max(d.expiresInMs, 1), deadline: Date.now() + d.expiresInMs });
  if (!onScreen) nextQuestion();
  else drawMore();
}

function closeQuestion(id) {
  const q = queue.find((x) => x.questionId === id);
  if (!q) return;
  // The last answer closes the question, and that news can overtake the reply to our own request.
  if (q.sending) { q.closed = true; return; }
  queue = queue.filter((x) => x !== q);
  if (onScreen === id && !q.answered) {
    outcome = { kind: 'info', text: 'That question closed before you answered.' };
    nextQuestion();
  }
}

function showResult(d) {
  queue = queue.filter((q) => q.questionId !== d.questionId);
  const link = d.tx && extLink(txLink(d.tx), d.outcome === 'resolved' ? 'See the payout' : 'See the refund');
  if (d.outcome === 'resolved' && d.matched && BigInt(d.earnedStroops) > 0n) outcome = { kind: 'ok', big: `+${usdc(d.earnedStroops)}`, text: 'Your answer matched. You’ve been paid.', link };
  else if (d.outcome === 'resolved' && d.matched) outcome = { kind: 'info', text: 'Your answer matched, but the payment couldn’t reach your account.', link };
  else if (d.outcome === 'resolved') outcome = { kind: 'info', text: 'Your answer didn’t match the others this time, so there was no payment.', link };
  else outcome = { kind: 'info', text: 'Not enough people agreed, so the asker was refunded and nobody was paid.', link };
  announce([outcome.big, outcome.text].filter(Boolean).join('. '));
  loadEarnings();
  refreshFunds().catch(() => {});
  if (!onScreen || onScreen === d.questionId) nextQuestion();
}

// ---------- screens ----------
function draw(name, ...nodes) {
  clearInterval(timer);
  onScreen = null;
  document.title = TITLE;
  show(name, ...nodes);
}

function nextQuestion() {
  const now = Date.now();
  queue = queue.filter((q) => q.answered || q.deadline > now);
  const q = queue.find((x) => !x.answered);
  if (q) questionScreen(q);
  else waitingScreen();
}

function waitingScreen() {
  draw('online', outcome && h('section', { class: `panel outcome ${outcome.kind}` },
    outcome.big && h('p', { class: 'big', 'data-earned': true }, outcome.big), h('p', {}, outcome.text), outcome.link && h('p', {}, outcome.link)),
  panel(linkState(), h('h2', {}, 'Waiting for the next study question'),
    h('p', { class: 'hint' }, 'Keep this tab open. The tab title changes when a question arrives.'),
    secondary('Go offline', () => goOffline(), { id: 'offline-btn' })));
}

const moreText = () => { const n = queue.filter((q) => !q.answered && q.questionId !== onScreen).length; return n ? `${n} more waiting` : ''; };
function drawMore() { const el = document.getElementById('more'); if (el) el.textContent = moreText(); }

function questionScreen(q) {
  const bar = h('div', { class: 'bar-fill' });
  const clock = h('span', { class: 'clock', 'aria-hidden': 'true' });
  const controls = h('div', { class: 'answers' });
  const setAnswer = async (answer, btn) => {
    await run(btn, 'Sending…', async () => {
      controls.querySelectorAll('button, input').forEach((b) => { if (b !== btn) b.disabled = true; });
      q.sending = true;
      await api('/app/answer', { method: 'POST', token: session()?.token, body: { questionId: q.questionId, answer } });
      q.sending = false;
      q.answered = true;
      if (q.closed) queue = queue.filter((x) => x !== q);
      if (onScreen === q.questionId) answeredScreen(q, answer);
    }, (e) => {
      q.sending = false;
      if (onScreen !== q.questionId) return true;
      if (e.status === 409 || q.closed) {
        queue = queue.filter((x) => x !== q);
        outcome = { kind: 'info', text: e.code === 'already_answered' ? 'You already answered that question.' : 'That question closed before your answer arrived.' };
        nextQuestion();
        return true;
      }
      if (e.code === 'own_question') { queue = queue.filter((x) => x !== q); outcome = { kind: 'info', text: 'That was your own question, so you can’t answer it.' }; nextQuestion(); return true; }
      if (e.status === 401 || ['not_onboarded', 'trustline_unusable'].includes(e.code)) { stop(); return gate.recover(e); }
      controls.querySelectorAll('button, input').forEach((b) => { b.disabled = false; });
      return false;
    });
  };
  if (q.options) {
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Your answer');
    controls.append(...q.options.map((o) => h('button', { type: 'button', class: 'option', onclick: (e) => setAnswer(o, e.currentTarget) }, o)));
  } else {
    const input = h('input', { id: 'answer', class: 'field', type: 'text', maxlength: 1000, autocomplete: 'off', enterkeyhint: 'send' });
    const btn = h('button', { type: 'submit', class: 'cta' }, 'Send answer');
    controls.append(h('form', { onsubmit: (e) => { e.preventDefault(); input.value.trim() ? setAnswer(input.value.trim(), btn) : input.focus(); } },
      h('label', { for: 'answer', class: 'label' }, 'Your answer'), input, btn));
  }

  draw('question', panel(
    h('div', { class: 'field-head' }, h('p', { class: 'eyebrow' }, 'New study question'), clock),
    h('div', { class: 'bar', 'aria-hidden': 'true' }, bar),
    h('h2', { class: 'question' }, q.question), controls,
    h('div', { class: 'field-head' }, linkState(), h('p', { class: 'hint', id: 'more' }))));
  onScreen = q.questionId;
  drawMore();
  document.title = 'New question · StellarSage';
  outcome = null;

  // The clock is drawn often but announced only at the start, 30s, 10s and the end.
  const seconds = () => Math.max(0, Math.ceil((q.deadline - Date.now()) / 1000));
  const marks = [30, 10].filter((m) => m < seconds());
  announce(`New question. ${seconds()} seconds to answer.`);
  const tick = () => {
    const s = seconds();
    clock.textContent = `${s}s`;
    clock.classList.toggle('low', s <= 10);
    bar.style.transform = `scaleX(${Math.max(0, Math.min(1, (q.deadline - Date.now()) / q.total))})`;
    if (marks.length && s <= marks[0]) announce(`${marks.shift()} seconds left.`);
    if (s > 0 || q.sending) return;
    queue = queue.filter((x) => x !== q);
    outcome = { kind: 'info', text: 'Time ran out on that question.' };
    announce('Time ran out.');
    nextQuestion();
  };
  timer = setInterval(tick, 250);
  tick();
}

function answeredScreen(q, answer) {
  draw('answered', panel(linkState(),
    h('h2', {}, 'Answer sent'),
    h('p', { class: 'question small' }, q.question),
    h('p', {}, 'You said: ', h('strong', {}, answer)),
    h('p', { class: 'hint' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Waiting for the others. You’ll see the result here.'),
    secondary('Go offline', () => goOffline(), { id: 'offline-btn' })));
  if (queue.some((x) => !x.answered)) nextQuestion();
}

// ---------- earnings ----------
async function loadEarnings() {
  const s = session();
  if (!s) return;
  let me;
  try {
    me = await api('/app/me', { token: s.token });
  } catch (e) {
    if (e.status === 401) { stop(); gate.recover(e); return; }
    if (!extra.childElementCount) extra.replaceChildren(h('section', { class: 'panel plain' }, h('h2', {}, 'Your earnings'), notice('info', 'We couldn’t load your earnings just now.')));
    return;
  }
  // A result that arrived while we were offline is not sent again, so take it from the history.
  const missed = me.recent.find((r) => ['resolved', 'refunded'].includes(r.outcome) && queue.some((q) => q.answered && q.questionId === r.questionId));
  if (missed) { showResult(missed); return; } // loads the earnings again

  const stat = (value, label) => h('div', {}, h('dt', { class: 'stat-label' }, label), h('dd', { class: 'stat-num' }, value));
  const tag = (r) => (r.outcome === 'resolved' ? (r.matched ? ['resolved', `+${usdc(r.earnedStroops)}`] : ['refunded', 'No match']) : r.outcome === 'refunded' ? ['refunded', 'Refunded'] : ['in_progress', 'Open']);
  extra.replaceChildren(h('section', { class: 'panel plain', id: 'earnings' }, h('h2', {}, 'Your earnings'),
    h('dl', { class: 'stats' }, stat(formatStroops(me.earnedStroops), 'testnet USDC earned'), stat(String(me.answered), 'answered'), stat(String(me.matched), 'matched')),
    me.recent.length ? h('ul', { class: 'rows' }, ...me.recent.slice(0, 10).map((r) => {
      const [cls, text] = tag(r);
      return h('li', {},
        h('div', { class: 'row-main' }, h('p', { class: 'row-title' }, r.question), h('p', { class: 'hint' }, `You said: ${r.answer}`)),
        h('div', { class: 'row-side' }, h('span', { class: `tag ${cls}` }, text), r.tx && extLink(txLink(r.tx), 'Transaction')));
    })) : h('p', { class: 'hint' }, 'No payouts yet. Answers that match the others are paid automatically.')));
}

const gate = start({
  role: 'work',
  onSignedOut: () => { stop(); outcome = null; extra.replaceChildren(); },
  onReady: async () => { await loadEarnings(); if (session()) offlineScreen(); },
});
