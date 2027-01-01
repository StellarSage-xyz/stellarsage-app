// Sets up a private copy of StellarSage on testnet with throwaway keys, asks two questions, and stays
// up so you can use the web app. The money is a test token issued here; the workers are scripts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  Address, Asset, BASE_FEE, Contract, Keypair, Networks, Operation, StrKey, TransactionBuilder, hash, rpc, xdr,
} from '@stellar/stellar-sdk';

// The code of the live v0.2 contract, already on testnet:
// CAVCIOGZD4CXIGLPFDFX33IRYYEMM73OZY4AGV2EB3THJGQCI6X623IW
const WASM_HASH = '65695bb1f573a75d9f91538dd0da3e1b8623cbf9d072f5b4cbc3887fc4720887';
const HORIZON = 'https://horizon-testnet.stellar.org';
const PASSPHRASE = Networks.TESTNET;
const here = import.meta.dirname;
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const explorer = (kind, id) => `https://stellar.expert/explorer/testnet/${kind}/${id}`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Only for calls that are safe to repeat.
async function retry(what, fn, tries = 6) {
  for (let i = 1; ; i += 1) {
    try { return await fn(); } catch (e) {
      if (i >= tries) throw new Error(`${what}: ${e.message ?? JSON.stringify(e)}`);
      await sleep(1500 * i);
    }
  }
}
const json = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

async function fund(address) {
  await retry('testnet faucet (friendbot)', async () => {
    // Asked again after a lost reply, it answers 400 for an account that exists by then.
    const said = await fetch(`https://friendbot.stellar.org/?addr=${address}`, { signal: AbortSignal.timeout(30_000) })
      .then((r) => `HTTP ${r.status}`, (e) => e.message);
    await server.getAccount(address).catch(() => { throw new Error(`no account yet, the faucet said: ${said}`); });
  });
}

// Builds, signs and sends one transaction, and waits until its fate is known.
async function send(what, operations, signers) {
  const account = await retry(what, () => server.getAccount(signers[0].publicKey()));
  const b = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: PASSPHRASE });
  operations.forEach((o) => b.addOperation(o));
  let tx = b.setTimeout(120).build();
  if (tx.operations[0].type === 'invokeHostFunction') tx = await retry(what, () => server.prepareTransaction(tx));
  signers.forEach((k) => tx.sign(k));
  const id = Buffer.from(tx.hash()).toString('hex');
  // The same signed transaction can only be applied once, so sending it again is safe.
  const sent = await retry(what, async () => {
    const r = await server.sendTransaction(tx);
    if (r.status === 'TRY_AGAIN_LATER') throw new Error('the network is busy');
    return r;
  });
  if (sent.status === 'ERROR') throw new Error(`${what}: refused by the network`);
  for (let i = 0; i < 90; i += 1) {
    const r = await server.getTransaction(id).catch(() => null);
    if (r?.status === 'SUCCESS') return id;
    if (r?.status === 'FAILED') throw new Error(`${what}: failed, see ${explorer('tx', id)}`);
    await sleep(1500);
  }
  throw new Error(`${what}: not confirmed in time`);
}

function contractIdOf(deployer, salt) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(PASSPHRASE)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
      address: new Address(deployer).toScAddress(), salt,
    })),
  }));
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

const freePort = (port) => new Promise((resolve) => {
  const s = net.createServer().once('error', () => resolve(freePort(port + 1)));
  s.listen(port, () => s.close(() => resolve(port)));
});

const stop = new AbortController();
let backend;
let dataDir;
function shutdown(code = 0) {
  if (stop.signal.aborted) return;
  stop.abort();
  const done = () => { if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); process.exit(code); };
  if (!backend || backend.exitCode !== null) return done();
  backend.once('exit', done);
  backend.kill('SIGTERM'); // waits for settlements under way
}
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { console.log('\nStopping…'); shutdown(); });

try {
  console.log('2/5  Creating throwaway testnet accounts');
  const [platform, issuer, asker] = [Keypair.random(), Keypair.random(), Keypair.random()];
  const workers = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([fund(platform.publicKey()), fund(issuer.publicKey())]);
  const usdc = new Asset('USDC', issuer.publicKey());
  await send('trustline', [Operation.changeTrust({ asset: usdc })], [platform]);

  console.log('3/5  Deploying the escrow contract');
  const sacId = usdc.contractId(PASSPHRASE);
  await send('test token contract', [Operation.createStellarAssetContract({ asset: usdc })], [issuer]);
  const salt = Buffer.from(Keypair.random().rawPublicKey());
  const contractId = contractIdOf(platform.publicKey(), salt);
  await send('escrow contract', [Operation.createCustomContract({
    address: new Address(platform.publicKey()), wasmHash: Buffer.from(WASM_HASH, 'hex'), salt,
    constructorArgs: [platform.publicKey(), sacId, platform.publicKey()].map((a) => new Address(a).toScVal()),
  })], [platform]);
  console.log(`     ${explorer('contract', contractId)}`);

  console.log('4/5  Starting the service and three simulated workers');
  const port = await freePort(Number(process.env.PORT ?? 4000));
  const url = `http://localhost:${port}`;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellarsage-demo-'));
  const log = fs.openSync(path.join(here, 'backend.log'), 'w');
  backend = spawn(process.execPath, [path.join(here, 'node_modules/stellarsage-backend/src/server.js')], {
    cwd: dataDir, // no .env there, so nothing but these settings applies
    stdio: ['ignore', log, log],
    env: {
      PATH: process.env.PATH, PORT: String(port), DATA_DIR: dataDir, APP_DIST: path.join(here, '../app/dist'),
      ORACLE_CONTRACT_ID: contractId, PLATFORM_SECRET: platform.secret(), USDC_SAC_ID: sacId, USDC_ASSET_ISSUER: issuer.publicKey(),
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? '',
    },
  });
  backend.on('exit', (code) => { if (!stop.signal.aborted) { console.error(`\nThe service stopped (${code}): see demo/backend.log`); shutdown(1); } });
  await retry('service', () => json(`${url}/health`), 8);

  process.env.BACKEND_URL = url;
  const { awaitResult, buildSignedSubmit, ok, onboard, request } = await import('../demo-agent/lib.js');
  const { runWorker } = await import('../demo-agent/worker.js');

  // Two agree and one does not. For the second question everybody says something else.
  // They take their time, so that you can answer a question yourself on /work.
  const DISPUTED = 'In one word, what is the main theme of Hamlet?';
  const answers = [[6000, 'Yes'], [8000, 'Yes'], [15000, 'No']].map(([ms, text], i) => ({ ms, say: (q) => {
    if (q.question === DISPUTED) return ['Revenge', 'Madness', 'Death'][i];
    if (!q.options) return i < 2 ? 'A simulated answer' : 'Another simulated answer';
    return i < 2 ? q.options.find((o) => o === text) ?? q.options[0] : q.options.at(-1);
  } }));
  let online = 0;
  for (const kp of [...workers, asker]) await retry('free account setup', () => onboard(kp, { backend: url })); // one at a time: they share the sponsor's sequence number
  for (const [i, kp] of workers.entries()) {
    runWorker(kp, answers[i].say, { backend: url, signal: stop.signal, log: () => {}, delay: answers[i].ms, onEvent: (e) => { if (e === 'connected') online += 1; } });
  }
  while (online < 3) await sleep(200);
  await send('test money', [Operation.payment({ destination: asker.publicKey(), asset: usdc, amount: '5' })], [issuer]);

  console.log('5/5  A student asks two questions, 0.25 test USDC each, holding no XLM');
  const balance = async () => (await json(`${HORIZON}/accounts/${asker.publicKey()}`)).balances.find((b) => b.asset_code === 'USDC').balance;
  for (const [question, options, want] of [['What is the derivative of x²?\n\nMy answer: 2x', ['Correct', 'Not correct'], 'resolved'], [DISPUTED, undefined, 'refunded']]) {
    const quote = await retry('asking', () => request('/oracle', { method: 'POST', body: { question, payer: asker.publicKey(), ...(options ? { options } : {}) } }));
    if (quote.status !== 402) throw new Error(`asking failed: HTTP ${quote.status} ${quote.body.error ?? ''}`);
    const c = quote.body;
    const tx = await retry('payment', () => buildSignedSubmit(asker, c));
    // The service answers within 150 seconds, when the payment has expired at the latest. Only a refusal is
    // final: after a lost reply it may well have been paid, so follow the question and never pay again.
    const paid = await ok(request('/sponsor/pay', {
      method: 'POST', body: { xdr: tx.toXDR(), payerAddress: asker.publicKey(), questionId: c.questionId }, signal: AbortSignal.timeout(180_000),
    }), 'payment').catch((e) => { if (e.status >= 400 && e.status < 500) throw e; return null; });
    console.log(`\n     “${question.replace('\n\n', ' ')}”\n     ${paid ? `paid      ${explorer('tx', paid.hash)}` : 'The network is slow to confirm the payment, still following it'}`);
    const { body: r } = await awaitResult(c);
    if (r.status !== want) throw new Error(`expected this question to be ${want}, got ${JSON.stringify(r)}`);
    if (r.status === 'resolved') console.log(`     answer    ${r.answer}: ${r.matchingWorkers} of ${r.totalAnswers} agreed and share 80%\n     paid out  ${explorer('tx', r.payoutTx)}`);
    else console.log(`     refunded  ${r.reason}, so the asker got everything back\n     refund    ${explorer('tx', r.refundTx)}`);
  }
  await sleep(3000); // Horizon is a few seconds behind
  const left = await retry('balance', balance);
  if (left !== '4.7500000') throw new Error(`the asker should have 4.75 left, not ${left}`);
  console.log(`\n     The asker started with 5.00, has ${Number(left).toFixed(2)}, and paid for one answer.`);

  console.log(`
Now try it yourself. Choose “Use a test wallet”: it gets 2 test USDC within seconds.
     Ask       ${url}/ask
     Answer    ${url}/work   (in another browser profile; the scripts take 6 to 15 seconds)
The workers are scripts, not people, and the money is a test token made for this demo. Ctrl-C stops everything.`);

  // Stands in for the USDC faucet: whoever sets up an account here gets 2 test USDC, once.
  const served = new Set([platform, asker, ...workers].map((k) => k.publicKey()));
  while (!stop.signal.aborted) {
    try {
      const page = await json(`${HORIZON}/accounts?asset=USDC:${issuer.publicKey()}&order=desc&limit=200`);
      for (const { account_id: id } of page._embedded.records) {
        if (served.has(id)) continue;
        await send('test money', [Operation.payment({ destination: id, asset: usdc, amount: '2' })], [issuer]);
        served.add(id);
      }
    } catch { /* tried again below */ }
    await sleep(3000);
  }
} catch (e) {
  if (!stop.signal.aborted) {
    console.error(`\nThe demo stopped: ${e.message}`);
    shutdown(1);
  }
}
