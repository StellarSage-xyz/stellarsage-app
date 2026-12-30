import 'dotenv/config';
import { rpc, TransactionBuilder, Contract, Address, Networks, nativeToScVal, BASE_FEE } from '@stellar/stellar-sdk';

export const BACKEND = (process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
export const HORIZON = process.env.HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
export const PASSPHRASE = process.env.NETWORK_PASSPHRASE ?? Networks.TESTNET;
const MAX_FEE_STROOPS = 2_000_000n; // 0.2 XLM, the most the backend sponsors
export const rpcServer = new rpc.Server(process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org');
export const link = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const sleep = (ms) => new Promise((res) => { setTimeout(res, ms); });
export const assert = (cond, msg) => { if (!cond) { console.error(`✗ ${msg}`); process.exit(1); } };

// Never throws on an HTTP error status; throws only when there is no answer at all.
export async function request(path, { method = 'GET', body, token, headers = {}, backend = BACKEND, signal } = {}) {
  const r = await fetch(`${backend}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body && JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(90_000),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const post = (path, body, opts = {}) => request(path, { method: 'POST', body, ...opts });

export async function ok(promise, what) {
  const r = await promise;
  if (r.status !== 200) throw Object.assign(new Error(`${what}: HTTP ${r.status} ${r.body.error ?? ''}`), { status: r.status, code: r.body.code });
  return r.body;
}

// ---------- accounts ----------
export async function login(kp, opts = {}) {
  const { transaction } = await ok(request(`/auth/challenge?address=${kp.publicKey()}`, opts), 'auth/challenge');
  const tx = TransactionBuilder.fromXDR(transaction, PASSPHRASE);
  // A login transaction must be impossible to submit, and may only contain data entries.
  if (tx.sequence !== '0' || !tx.operations.every((o) => o.type === 'manageData')) throw new Error('refusing to sign: not a login challenge');
  tx.sign(kp);
  return (await ok(post('/auth/token', { transaction: tx.toXDR() }, opts), 'auth/token')).token;
}

// Free, sponsored account + USDC trustline. Does nothing if the account already has one.
export async function onboard(kp, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const { xdr } = await ok(post('/sponsor/onboard/build', { address: kp.publicKey() }, opts), 'onboard/build');
      const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
      const allowed = ['beginSponsoringFutureReserves', 'createAccount', 'changeTrust', 'endSponsoringFutureReserves'];
      if (tx.source === kp.publicKey() || !tx.operations.every((o) => allowed.includes(o.type))) throw new Error('refusing to sign: not an onboarding transaction');
      tx.sign(kp);
      return (await ok(post('/sponsor/onboard/submit', { xdr: tx.toXDR() }, opts), 'onboard/submit')).hash;
    } catch (e) {
      if (e.code === 'already_onboarded') return null;
      if (e.code !== 'stale_sequence' || attempt >= 5) throw e;
      await sleep(500 + Math.random() * 1500); // others are onboarding too: rebuild and sign again
    }
  }
}

// ---------- asking ----------
export async function ask(kp, question, options) {
  const r = await post('/oracle', { question, payer: kp.publicKey(), ...(options ? { options } : {}) });
  assert(r.status === 402, `expected 402 without payment, got ${r.status}: ${r.body.error}`);
  return r.body;
}

// Builds, simulates (fills auth + footprint) and signs submit(payer, qid, amount). Returns the signed tx.
export async function buildSignedSubmit(kp, challenge) {
  const account = await rpcServer.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(challenge.contractId).call('submit',
      new Address(kp.publicKey()).toScVal(),
      nativeToScVal(BigInt(challenge.questionId), { type: 'u64' }),
      nativeToScVal(BigInt(challenge.amountStroops), { type: 'i128' })))
    .setTimeout(120)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  if (BigInt(prepared.fee) > MAX_FEE_STROOPS) throw new Error(`refusing to sign: network fee of ${prepared.fee} stroops is too high`);
  prepared.sign(kp);
  return prepared;
}

// Starts the paid question and polls until it is over. Safe to repeat: the backend never dispatches twice.
export async function awaitResult({ questionId, accessToken }, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  let started = false;
  while (Date.now() < end) {
    try {
      const r = started
        ? await request(`/oracle/${questionId}`, { token: accessToken })
        : await post('/oracle', {}, { token: accessToken, headers: { 'x-question-id': questionId, prefer: 'respond-async' } });
      if (r.status === 200 && ['resolved', 'refunded'].includes(r.body.status)) return r;
      if (r.status === 202 || r.body.status === 'in_progress') started = true;
      else if (r.status !== 402 && r.status < 500 && r.status !== 200 && r.status !== 429) return r;
    } catch { /* connection dropped: the question is still running, ask again */ }
    await sleep(2000);
  }
  throw new Error(`question ${questionId} did not finish in time`);
}

export async function waitFor(hash, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await rpcServer.getTransaction(hash);
    if (r.status === 'SUCCESS') return r;
    if (r.status === 'FAILED') throw new Error(`tx ${hash} failed`);
    await sleep(1500);
  }
  throw new Error(`tx ${hash} timed out`);
}

export function printResult(r) {
  console.log(`\n→ HTTP ${r.status}`);
  console.log(JSON.stringify(r.body, null, 2));
  if (r.body.payoutTx) console.log(`RESOLVED: payout tx: ${link(r.body.payoutTx)}`);
  if (r.body.refundTx) console.log(`REFUNDED: refund tx: ${link(r.body.refundTx)}`);
}
