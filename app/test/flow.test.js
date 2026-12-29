// The money path without a browser: following a question, the event stream, and amounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, api } from '../src/lib/api.js';
import { friendly } from '../src/lib/dom.js';
import { formatStroops, toStroops } from '../src/lib/money.js';
import { follow } from '../src/lib/question.js';
import { backoffMs, connectStream, createSseParser } from '../src/lib/stream.js';

const err = (status, code) => new ApiError(code, { status, code });
const down = () => new ApiError('offline', { code: 'offline' });

// Runs follow() against scripted replies. A reply is a value or an Error; the last one of each list repeats.
function harness({ pay = [{}], dispatch = [], status = [], p = {}, start = 0 }) {
  const calls = [];
  let clock = start;
  const next = (list) => { const r = list.length > 1 ? list.shift() : list[0]; if (r instanceof Error) throw r; return r; };
  const call = async (path) => {
    const kind = path === '/sponsor/pay' ? 'pay' : path === '/oracle' ? 'dispatch' : 'status';
    calls.push(kind);
    return next({ pay, dispatch, status }[kind]);
  };
  const stages = [];
  const question = { questionId: '1', payer: 'G', accessToken: 't', signedXdr: 'X', xdrExpiresAt: 300_000, ...p };
  const run = follow(question, { call, now: () => clock, sleep: async (ms) => { clock += ms; }, onStage: (s) => stages.push(s), session: 's' });
  return { run, calls, stages };
}
const unpaid = { http: 402 };
const live = { http: 202, status: 'in_progress' };
const resolved = { http: 200, status: 'resolved', answer: 'Yes' };
const count = (calls, k) => calls.filter((c) => c === k).length;

test('follow: pays, starts and waits for the ending', async () => {
  const h = harness({ dispatch: [live], status: [live, resolved], p: { fresh: true } });
  assert.equal((await h.run).answer, 'Yes');
  assert.deepEqual(h.calls, ['pay', 'dispatch', 'status', 'status']);
});
test('follow: after a reload it looks before it pays', async () => {
  const h = harness({ dispatch: [resolved] });
  assert.equal((await h.run).status, 'resolved');
  assert.equal(count(h.calls, 'pay'), 0);
});
test('follow: a lost payment is sent again, and one already under way is not given up on', async () => {
  const lost = harness({ pay: [down(), {}], dispatch: [unpaid, live], status: [resolved], p: { fresh: true } });
  assert.equal((await lost.run).status, 'resolved');
  assert.equal(count(lost.calls, 'pay'), 2);
  const landing = harness({ pay: [err(400, 'payment_would_fail')], dispatch: [unpaid, unpaid, unpaid, live], status: [resolved] });
  assert.equal((await landing.run).status, 'resolved');
});
test('follow: a refused first payment ends as not paid, with the reason', async () => {
  const r = await harness({ pay: [err(400, 'payment_would_fail')], dispatch: [unpaid], p: { fresh: true } }).run;
  assert.equal(r.status, 'not_paid');
  assert.equal(r.error.code, 'payment_would_fail');
});
test('follow: a used-up fee budget is reported at once, not retried for minutes', async () => {
  const h = harness({ pay: [err(429, 'fee_cap')], dispatch: [unpaid], p: { fresh: true } });
  assert.equal((await h.run).error.code, 'fee_cap');
  assert.equal(count(h.calls, 'pay'), 1);
});
test('messages: limits are explained, wallet refusals are not failures', () => {
  assert.match(friendly(err(429, 'too_many_unpaid')), /haven’t paid for yet/);
  assert.match(friendly(err(429, 'rate_limited')), /wait a minute/);
  assert.match(friendly({ code: -1, message: 'The user closed the modal.' }), /You cancelled/);
  assert.equal(friendly({ code: -1, message: 'Wrong network' }), 'Wrong network');
});
test('follow: a refusal does not hide a payment that did arrive', async () => {
  const h = harness({ pay: [err(400, 'payment_would_fail')], dispatch: [live], status: [resolved], p: { fresh: true } });
  assert.equal((await h.run).status, 'resolved');
});
test('follow: gives up only after the signed payment has expired', async () => {
  const h = harness({ pay: [err(502, 'network_error')], dispatch: [unpaid] });
  assert.equal((await h.run).status, 'not_paid');
  assert.ok(count(h.calls, 'pay') > 5);
  const late = harness({ dispatch: [unpaid], start: 400_000 });
  assert.equal((await late.run).status, 'not_paid');
  assert.equal(count(late.calls, 'pay'), 0);
});
test('follow: survives outages, waits for a delayed settlement, reports a question nobody knows', async () => {
  const h = harness({ dispatch: [down(), err(500, 'internal'), err(429, 'rate_limited'), live], status: [down(), { http: 200, status: 'settlement_failed' }, { http: 200, status: 'refunded' }] });
  assert.equal((await h.run).status, 'refunded');
  assert.ok(h.stages.includes('offline') && h.stages.includes('delayed'));
  assert.equal((await harness({ dispatch: [err(404, 'not_found')] }).run).status, 'unknown');
});
test('follow: an ended session is not mistaken for a lost question', async () => {
  await assert.rejects(harness({ status: [err(401, 'unauthorized')], p: { accessToken: undefined, signedXdr: undefined } }).run, { status: 401 });
});

test('sse: frames split anywhere, comments, bad JSON', () => {
  const got = [];
  const feed = createSseParser((e, d) => got.push([e, d]));
  for (const c of ': keep-alive\n\nevent: question\r\ndata: {"a":1}\r\n\r\nevent: x\ndata: {bad\n\ndata: 2\n\n') feed(c);
  assert.deepEqual(got, [['question', { a: 1 }], ['message', 2]]);
});

const body = (...frames) => new Response(new ReadableStream({ start(c) { for (const f of frames) c.enqueue(new TextEncoder().encode(f)); c.close(); } }));
const stream = (replies) => new Promise((done) => {
  const states = [];
  let calls = 0;
  connectStream({
    url: '/x', token: 't', onEvent: () => {}, wait: () => 1,
    fetchImpl: async () => { calls += 1; const r = replies.shift(); if (r instanceof Error) throw r; return r; },
    onState: (s, info) => { states.push(s); if (s === 'replaced' || s === 'refused') setTimeout(() => done({ states, info, calls }), 30); },
  });
});
test('stream: reconnects after drops and stops for good when replaced', async () => {
  const connected = 'event: connected\ndata: {}\n\n';
  const r = await stream([new Error('down'), new Response('', { status: 503 }), body(connected), body(connected, 'event: replaced\ndata: {}\n\n')]);
  assert.deepEqual(r.states, ['reconnecting', 'reconnecting', 'online', 'reconnecting', 'online', 'replaced']);
  assert.equal(r.calls, 4); // no fifth connection after "replaced"
});
test('stream: a refusal is reported, not retried', async () => {
  const r = await stream([Response.json({ code: 'not_onboarded' }, { status: 403 })]);
  assert.deepEqual([r.calls, r.info.code], [1, 'not_onboarded']);
});
test('backoff: doubles up to about 30s', () => {
  assert.deepEqual([0, 1, 4, 5, 20].map((n) => backoffMs(n, () => 0.5)), [1000, 2000, 16000, 30000, 30000]);
});

test('money: exact strings, no floats', () => {
  assert.equal(toStroops('0.25'), 2_500_000n);
  assert.equal(toStroops('922337203685.4775807'), 9223372036854775807n);
  assert.deepEqual([0n, 666_666n, 2_500_000n, 10_000_000n, '12345678'].map(formatStroops), ['0.00', '0.0666666', '0.25', '1.00', '1.2345678']);
  for (const bad of ['', '-1', '1.12345678', 'abc']) assert.throws(() => toStroops(bad));
});

test('follow: a question that can no longer be paid ends at once', async () => {
  const h = harness({ pay: [err(400, 'not_payable')], dispatch: [unpaid], p: { fresh: true } });
  assert.equal((await h.run).error.code, 'not_payable');
  assert.equal(count(h.calls, 'pay'), 1);
});
test('api: cancelling and timing out work without AbortSignal.any', async (t) => {
  const { any } = AbortSignal;
  t.after(() => { AbortSignal.any = any; });
  AbortSignal.any = undefined;
  const hang = (_url, { signal }) => new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ fine: true }));
  assert.equal((await api('http://x/', { signal: new AbortController().signal })).fine, true);
  globalThis.fetch.mock.mockImplementation(hang);
  await assert.rejects(api('http://x/', { signal: new AbortController().signal, timeout: 20 }), { code: 'offline' });
  const ctl = new AbortController();
  const p = api('http://x/', { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, { name: 'AbortError' });
});
