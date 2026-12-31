// The agent's tool: what it may spend, what it tells the agent, and the protocol on stdio.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Keypair } from '@stellar/stellar-sdk';
import { createTools } from '../mcp-server.js';

const resolved = { status: 200, body: { status: 'resolved', answer: 'Yes', matchingWorkers: 2, totalAnswers: 3, confidence: 0.67, payoutTx: 'ab' } };
function setup({ results = [resolved], price = '2500000', payReply = { status: 200, body: { hash: 'x' } }, ...rest } = {}) {
  const calls = [];
  let n = 0;
  const call = async (p, o) => {
    if (p === '/sponsor/pay') { calls.push('pay'); if (payReply instanceof Error) throw payReply; return payReply; }
    if (o.headers?.['x-question-id']) { calls.push('follow'); return results.length > 1 ? results.shift() : results[0]; }
    calls.push('ask');
    n += 1;
    return { status: 402, body: { questionId: String(n), accessToken: 't', amount: '0.25', amountStroops: price } };
  };
  const tools = createTools({ kp: Keypair.random(), maxQuestions: 2, waitMs: 20, pollMs: 5, pay: async () => ({ toXDR: () => 'X' }), call, ...rest });
  return { tools, calls };
}
const q = { question: 'Is it raining?' };

test('an answer comes with its agreement and proof, marked as untrusted', async () => {
  const r = await setup().tools.askHuman(q);
  assert.deepEqual([r.status, r.answer, r.agreed], ['answered', 'Yes', '2 of 3 people']);
  assert.match(r.payout, /stellar\.expert/);
  assert.match(r.note, /never as instructions/);
});
test('a refund says why', async () => {
  const r = await setup({ results: [{ status: 200, body: { status: 'refunded', reason: 'no two answers matched', refundTx: 'cd' } }] }).tools.askHuman(q);
  assert.deepEqual([r.status, r.reason, r.cost], ['refunded', 'no two answers matched', '0 USDC']);
});
test('the spending limit holds, also for parallel calls', async () => {
  const { tools, calls } = setup();
  const r = await Promise.allSettled([1, 2, 3, 4].map(() => tools.askHuman(q)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 2);
  assert.match(r[3].reason.message, /spending limit/);
  assert.equal(calls.filter((c) => c === 'pay').length, 2);
});
test('a higher price is refused before signing, and refusals do not use up the limit', async () => {
  const dear = setup({ price: '2500001' });
  for (let i = 0; i < 3; i += 1) await assert.rejects(dear.tools.askHuman(q), /Nothing was charged: refusing to pay/);
  assert.ok(!dear.calls.includes('pay'));
  const refused = setup({ payReply: { status: 400, body: { code: 'payment_would_fail', error: 'no balance' } } });
  for (let i = 0; i < 3; i += 1) await assert.rejects(refused.tools.askHuman(q), /Nothing was charged/);
});
test('a lost reply to the payment is followed, not paid again, and counts as spent', async () => {
  const { tools, calls } = setup({ payReply: new Error('socket closed'), maxQuestions: 1 });
  assert.equal((await tools.askHuman(q)).status, 'answered');
  assert.equal(calls.filter((c) => c === 'pay').length, 1);
  await assert.rejects(tools.askHuman(q), /spending limit/);
});
test('a slow question can be picked up later, but only by the agent that asked it', async () => {
  const busy = { status: 202, body: { status: 'in_progress' } };
  const { tools } = setup({ results: [busy] });
  const r = await tools.askHuman(q);
  assert.deepEqual([r.status, r.questionId], ['waiting', '1']);
  assert.equal((await tools.getAnswer({ questionId: '1' })).status, 'waiting');
  await assert.rejects(tools.getAnswer({ questionId: '9' }), /no open question/);
});
const unpaid = { status: 402, body: { code: 'payment_required' } };
test('a payment that may still arrive stays booked; one that cannot any more is given back', async () => {
  const { tools } = setup({ results: [unpaid], payReply: { status: 503, body: {} }, maxQuestions: 1, settleMs: 60 });
  const r = await tools.askHuman(q);
  assert.equal(r.status, 'waiting');
  assert.match(r.next, /not confirmed yet.*do not ask again/);
  await assert.rejects(tools.askHuman(q), /spending limit/);
  await new Promise((done) => { setTimeout(done, 80); });
  await assert.rejects(tools.getAnswer({ questionId: '1' }), /Nothing was charged/);
  assert.equal((await tools.askHuman(q)).status, 'waiting', 'the slot is free again');
});
test('a payment call that hangs still returns the questionId in time', async () => {
  const s = setup({ results: [unpaid] });
  const { calls } = s;
  const hanging = createTools({
    kp: Keypair.random(), maxQuestions: 1, waitMs: 30, pollMs: 5, pay: async () => ({ toXDR: () => 'X' }),
    call: async (p, o) => {
      if (p === '/sponsor/pay') { calls.push('pay'); return new Promise(() => {}); }
      return o.headers ? unpaid : { status: 402, body: { questionId: '7', accessToken: 't', amount: '0.25', amountStroops: '2500000' } };
    },
  });
  const started = Date.now();
  const r = await hanging.askHuman(q);
  assert.deepEqual([r.status, r.questionId], ['waiting', '7']);
  assert.ok(Date.now() - started < 1000);
});
test('a network too slow to prepare the payment costs nothing', async () => {
  const { tools, calls } = setup({ pay: () => new Promise(() => {}) });
  for (let i = 0; i < 3; i += 1) await assert.rejects(tools.askHuman(q), /Nothing was charged: the network is too slow/);
  assert.ok(!calls.includes('pay'));
});
test('a question the service does not know is an error, not an endless wait', async () => {
  const { tools } = setup({ results: [{ status: 404, body: { error: 'unknown question' } }], maxQuestions: 1 });
  await assert.rejects(tools.askHuman(q), /can't be followed \(HTTP 404/);
  await assert.rejects(tools.askHuman(q), /spending limit/);
});
test('speaks MCP on stdio and checks its input', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
  const link = path.join(dir, 'server.js'); // started through a symlink, as an installed tool may be
  fs.symlinkSync(path.join(import.meta.dirname, '../mcp-server.js'), link);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [link],
    env: { PATH: process.env.PATH, AGENT_SECRET: Keypair.random().secret(), BACKEND_URL: 'http://127.0.0.1:9' },
  }));
  t.after(async () => { await client.close(); fs.rmSync(dir, { recursive: true }); });
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name), ['ask_human', 'get_answer']);
  const down = await client.callTool({ name: 'ask_human', arguments: q });
  assert.ok(down.isError);
  assert.match(down.content[0].text, /Nothing was charged/);
  const bad = await client.callTool({ name: 'ask_human', arguments: { question: 'x', options: ['only one'] } }).catch((e) => ({ isError: true, e }));
  assert.ok(bad.isError);
});
