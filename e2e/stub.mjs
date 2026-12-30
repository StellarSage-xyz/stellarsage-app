// A small in-memory stand-in for stellarsage-backend, Horizon and Stellar RPC, on one origin.
// It follows the v0.2 API and serves the built app with the backend's Content-Security-Policy.
// It moves no money: "payments" are checked for shape and then change a number in a Map.
// Run it alone to click around without a network: node stub.mjs [port]
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  Account, Address, Asset, Contract, Keypair, Networks, Operation, SorobanDataBuilder, TransactionBuilder, WebAuth, nativeToScVal, xdr,
} from '@stellar/stellar-sdk';

const PASSPHRASE = Networks.TESTNET;
const CONTRACT = 'CA2IFVQOVRHYKB3API5YYAA4OYOUY34WFZ4DZ72KTL7XQ2QIQIJR7PBW';
const SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const PRICE = 2_500_000n;
const DIST = path.resolve(import.meta.dirname, '../app/dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };

const token = () => crypto.randomBytes(24).toString('base64url');
const fakeHash = () => crypto.randomBytes(32).toString('hex');
const fail = (status, code, error) => Object.assign(new Error(error ?? code), { status, code });

export async function startStub({ port = 0, quorumSize = 3, minAnswers = 2, quorumTimeoutMs = 6000, settleMs = 150, dist = DIST } = {}) {
  const platform = Keypair.random();
  const usdc = new Asset('USDC', Keypair.random().publicKey());
  const accounts = new Map(); // address -> {trustline, balance, seq}
  const sessions = new Map(); // token -> address
  const usedChallenges = new Set();
  const questions = new Map();
  const streams = new Map(); // address -> response
  const answers = []; // every answer, for /app/me
  let origin;

  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const view = (q) => ({ questionId: q.id, status: q.status, question: q.question, options: q.options, ...q.result });
  const questionEvent = (q) => ({ questionId: q.id, question: q.question, options: q.options, quorumSize, expiresInMs: Math.max(0, q.deadline - Date.now()) });

  // ---------- the life of a question ----------
  function dispatch(q) {
    q.status = 'in_progress';
    q.deadline = Date.now() + quorumTimeoutMs;
    q.timer = setTimeout(() => settle(q), quorumTimeoutMs);
    for (const [address, res] of streams) if (address !== q.payer) send(res, 'question', questionEvent(q));
  }
  function settle(q) {
    if (q.closed) return;
    q.closed = true;
    clearTimeout(q.timer);
    for (const [address, res] of streams) if (address !== q.payer) send(res, 'closed', { questionId: q.id });
    setTimeout(() => {
      const mine = answers.filter((a) => a.questionId === q.id);
      const groups = Map.groupBy(mine, (a) => a.answer.toLowerCase());
      const best = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
      const confidence = mine.length ? best.length / mine.length : 0;
      const tx = fakeHash();
      if (mine.length >= minAnswers && best.length >= 2 && confidence >= 0.6) {
        const share = (PRICE - PRICE / 5n) / BigInt(best.length);
        for (const a of best) { a.matched = true; a.earned = share; accounts.get(a.worker).balance += share; }
        q.status = 'resolved';
        q.result = { answer: best[0].answer, confidence, reconciliationMethod: 'exact-match', totalAnswers: mine.length, matchingWorkers: best.length, payoutTx: tx };
      } else {
        accounts.get(q.payer).balance += PRICE;
        q.status = 'refunded';
        const reason = !mine.length ? 'no worker answered in time' : mine.length < minAnswers ? `only ${mine.length} of at least ${minAnswers} answers arrived in time` : best.length < 2 ? 'no two answers matched' : `agreement ${confidence.toFixed(2)} is below 0.6`;
        q.result = { reason, totalAnswers: mine.length, refundTx: tx };
      }
      for (const a of mine) {
        a.outcome = q.status; a.tx = tx;
        const res = streams.get(a.worker);
        if (res) send(res, 'result', { questionId: q.id, outcome: q.status, matched: a.matched, earnedStroops: String(a.earned), tx });
      }
    }, settleMs);
  }

  // ---------- Stellar RPC and Horizon ----------
  const account = (a) => accounts.get(a) ?? null;
  const auth = (payer, id) => {
    const call = (contract, functionName, args, subInvocations) => new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName, args })), subInvocations,
    });
    const amount = nativeToScVal(PRICE, { type: 'i128' });
    const from = new Address(payer).toScVal();
    const transfer = call(SAC, 'transfer', [from, new Address(CONTRACT).toScVal(), amount], []);
    return new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: call(CONTRACT, 'submit', [from, nativeToScVal(BigInt(id), { type: 'u64' }), amount], [transfer]) });
  };
  const submitFunc = (payer, id) => new TransactionBuilder(new Account(payer, '0'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(CONTRACT).call('submit', new Address(payer).toScVal(), nativeToScVal(BigInt(id), { type: 'u64' }), nativeToScVal(PRICE, { type: 'i128' })))
    .setTimeout(0).build().operations[0].func.toXDR('base64');
  // Which open question a submit() transaction pays for.
  const questionPaidBy = (tx) => [...questions.values()].find((q) => q.payer === tx.source && tx.operations[0]?.type === 'invokeHostFunction' && tx.operations[0].func.toXDR('base64') === submitFunc(q.payer, q.id));

  const rpcMethods = {
    getLedgerEntries({ keys }) {
      const entries = keys.flatMap((k) => {
        const key = xdr.LedgerKey.fromXDR(k, 'base64');
        const address = Address.account(key.value.accountId.value.toBytes?.() ?? key.value.accountId.value).toString();
        const a = account(address);
        if (!a) return [];
        const entry = xdr.LedgerEntryData.account(new xdr.AccountEntry({
          accountId: Keypair.fromPublicKey(address).xdrPublicKey(), balance: 0n, seqNum: a.seq, numSubEntries: 1, inflationDest: null, flags: 0,
          homeDomain: '', thresholds: new xdr.Thresholds(new Uint8Array([1, 0, 0, 0])), signers: [], ext: xdr.AccountEntryExt.v0(),
        }));
        return [{ key: k, xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 1 }];
      });
      return { entries, latestLedger: 100 };
    },
    simulateTransaction({ transaction }) {
      const tx = TransactionBuilder.fromXDR(transaction, PASSPHRASE);
      const q = questionPaidBy(tx);
      if (!q || accounts.get(q.payer).balance < PRICE) return { id: '1', latestLedger: 100, error: 'HostError: Error(Contract, #10)', events: [] };
      return {
        id: '1', latestLedger: 100, minResourceFee: '50000', events: [], transactionData: new SorobanDataBuilder().build().toXDR('base64'),
        results: [{ auth: [auth(q.payer, q.id).toXDR('base64')], xdr: xdr.ScVal.scvVoid().toXDR('base64') }],
      };
    },
  };

  // ---------- routes ----------
  const session = (req) => {
    const address = sessions.get(bearer(req));
    if (!address) throw fail(401, 'unauthorized', 'log in first');
    return address;
  };
  const bearer = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const own = (id, req) => {
    const q = questions.get(id);
    const t = bearer(req);
    if (!q || (t !== q.accessToken && sessions.get(t) !== q.payer)) throw fail(404, 'not_found', 'no such question for this token');
    return q;
  };

  const usable = (address) => { if (account(address)?.unusable) throw fail(403, 'trustline_unusable', account(address).unusable); };

  const routes = {
    'GET /health': () => ({ ok: true, onlineWorkers: streams.size, contractId: CONTRACT }),
    'GET /config': () => ({
      network: 'testnet', networkPassphrase: PASSPHRASE, horizonUrl: `${origin}/stub/horizon`, rpcUrl: `${origin}/stub/rpc`, contractId: CONTRACT,
      asset: { code: usdc.code, issuer: usdc.issuer, sacId: SAC }, price: '0.25', priceStroops: String(PRICE), quorumSize, minAnswers, quorumTimeoutMs, onlineWorkers: streams.size,
    }),
    'POST /oracle': (req, body) => {
      const id = req.headers['x-question-id'];
      if (id) {
        const q = own(id, req);
        if (q.status === 'awaiting_payment' && !q.paid) throw fail(402, 'payment_required', 'payment not found on-chain');
        if (q.status === 'awaiting_payment') dispatch(q);
        return q.status === 'in_progress' ? [202, { questionId: id, status: q.status }] : view(q);
      }
      if (!body.question?.trim() || !body.payer) throw fail(400, 'invalid_request', 'question and payer are required');
      const q = {
        id: crypto.randomBytes(8).readBigUInt64BE().toString(), payer: body.payer, question: body.question.trim(), options: body.options ?? null,
        accessToken: token(), status: 'awaiting_payment', createdAt: new Date().toISOString(),
      };
      questions.set(q.id, q);
      return [402, {
        questionId: q.id, payer: q.payer, options: q.options, amount: '0.25', amountStroops: String(PRICE), asset: { code: usdc.code, issuer: usdc.issuer, sacId: SAC }, contractId: CONTRACT,
        network: PASSPHRASE, accessToken: q.accessToken, expiresAt: new Date(Date.now() + 600_000).toISOString(), onlineWorkers: streams.size, instructions: '',
      }];
    },
    'GET /auth/challenge': (_req, _body, url) => ({
      transaction: WebAuth.buildChallengeTx(platform, url.searchParams.get('address'), 'localhost', 300, PASSPHRASE, 'localhost'), networkPassphrase: PASSPHRASE,
    }),
    'POST /auth/token': (_req, body) => {
      let address;
      try {
        ({ clientAccountID: address } = WebAuth.readChallengeTx(body.transaction, platform.publicKey(), PASSPHRASE, 'localhost', 'localhost'));
        WebAuth.verifyChallengeTxSigners(body.transaction, platform.publicKey(), PASSPHRASE, [address], 'localhost', 'localhost');
      } catch { throw fail(401, 'invalid_challenge', 'the login challenge is invalid, expired or already used'); }
      if (usedChallenges.has(body.transaction)) throw fail(401, 'invalid_challenge');
      usedChallenges.add(body.transaction);
      const t = token();
      sessions.set(t, address);
      return { token: t, address, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    },
    'POST /auth/logout': (req) => { sessions.delete(bearer(req)); return { ok: true }; },
    'POST /app/answer': (req, { questionId, answer }) => {
      const worker = session(req);
      usable(worker);
      const q = questions.get(questionId);
      if (!q || q.status !== 'in_progress' || q.closed) throw fail(409, 'question_closed', 'this question is closed');
      if (q.payer === worker) throw fail(403, 'own_question', 'you cannot answer your own question');
      if (q.options && !q.options.includes(answer)) throw fail(400, 'invalid_option', 'answer must be one of the options');
      if (answers.some((a) => a.questionId === q.id && a.worker === worker)) throw fail(409, 'already_answered', 'you already answered this question');
      answers.unshift({ questionId: q.id, worker, question: q.question, answer, matched: false, earned: 0n, outcome: 'in_progress', tx: null, at: new Date().toISOString() });
      if (answers.filter((a) => a.questionId === q.id).length >= quorumSize) settle(q);
      return { ok: true };
    },
    'GET /app/me': (req) => {
      const address = session(req);
      const mine = answers.filter((a) => a.worker === address);
      return {
        address, answered: mine.length, matched: mine.filter((a) => a.matched).length, earnedStroops: String(mine.reduce((s, a) => s + a.earned, 0n)),
        recent: mine.slice(0, 50).map(({ worker, earned, ...a }) => ({ ...a, earnedStroops: String(earned) })),
      };
    },
    'GET /me/questions': (req) => {
      const address = session(req);
      return { questions: [...questions.values()].filter((q) => q.payer === address).reverse().slice(0, 50).map((q) => ({ ...view(q), createdAt: q.createdAt })) };
    },
    'POST /sponsor/onboard/build': (_req, { address }) => {
      usable(address);
      if (account(address)?.trustline) throw fail(409, 'already_onboarded');
      const b = new TransactionBuilder(new Account(platform.publicKey(), '1'), { fee: '10000', networkPassphrase: PASSPHRASE })
        .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: address }));
      if (!account(address)) b.addOperation(Operation.createAccount({ destination: address, startingBalance: '0' }));
      return { xdr: b.addOperation(Operation.changeTrust({ asset: usdc, source: address })).addOperation(Operation.endSponsoringFutureReserves({ source: address })).setTimeout(300).build().toXDR() };
    },
    'POST /sponsor/onboard/submit': (_req, body) => {
      const tx = TransactionBuilder.fromXDR(body.xdr, PASSPHRASE);
      const address = tx.operations[0].sponsoredId;
      if (!Keypair.fromPublicKey(address).verify(tx.hash(), tx.signatures[0].signature)) throw fail(400, 'invalid_transaction');
      accounts.set(address, { trustline: true, balance: 0n, seq: 1n });
      return { hash: fakeHash() };
    },
    'POST /sponsor/pay': (_req, { xdr: signed, payerAddress, questionId }) => {
      const tx = TransactionBuilder.fromXDR(signed, PASSPHRASE);
      const q = questionPaidBy(tx);
      if (!q || q.id !== questionId || q.payer !== payerAddress || q.paid) throw fail(400, 'not_payable', 'unknown, expired or already paid question for this payer');
      if (!Keypair.fromPublicKey(payerAddress).verify(tx.hash(), tx.signatures[0].signature)) throw fail(400, 'invalid_transaction');
      const a = account(payerAddress);
      if (a.balance < PRICE) throw fail(400, 'payment_would_fail', 'the payment would fail: check the USDC balance');
      a.balance -= PRICE;
      a.seq += 1n;
      q.paid = true;
      return { hash: fakeHash() };
    },
    'POST /stub/rpc': (_req, { id, method, params }) => ({ jsonrpc: '2.0', id, result: rpcMethods[method](params) }),
    // Stands in for the faucet.
    'POST /stub/fund': (_req, { address, stroops }) => { accounts.get(address).balance += BigInt(stroops); return { ok: true }; },
  };

  function events(req, res) {
    const address = session(req);
    if (!account(address)?.trustline) throw fail(403, 'not_onboarded', 'this account needs an authorized USDC trustline first');
    usable(address);
    const older = streams.get(address);
    if (older) { send(older, 'replaced', {}); older.end(); }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    streams.set(address, res);
    res.on('close', () => { if (streams.get(address) === res) streams.delete(address); });
    send(res, 'connected', { worker: address });
    for (const q of questions.values()) {
      if (q.status === 'in_progress' && !q.closed && q.payer !== address && !answers.some((a) => a.questionId === q.id && a.worker === address)) send(res, 'question', questionEvent(q));
    }
  }

  const CSP = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "img-src 'self' data: blob: https:", "font-src 'self' data:",
    "connect-src 'self'", 'frame-src https://albedo.link', "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    res.setHeader('content-security-policy', CSP);
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (url.pathname === '/app/events') return events(req, res);
      const horizon = /^\/stub\/horizon\/accounts\/(G\w+)$/.exec(url.pathname);
      if (horizon) {
        const a = account(horizon[1]);
        if (!a) return json(404, { status: 404 });
        const units = a.balance.toString().padStart(8, '0');
        return json(200, { balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: usdc.issuer, balance: `${units.slice(0, -7)}.${units.slice(-7)}`, is_authorized: true }, { asset_type: 'native', balance: '0.0000000' }] });
      }
      const status = /^\/oracle\/(\d+)$/.exec(url.pathname);
      if (status && req.method === 'GET') return json(200, view(own(status[1], req)));
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const out = await route(req, raw ? JSON.parse(raw) : {}, url);
        return Array.isArray(out) ? json(...out) : json(200, out);
      }
      const name = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = [name, `${name}.html`].map((n) => path.join(dist, n)).find((f) => f.startsWith(dist) && fs.statSync(f, { throwIfNoEntry: false })?.isFile());
      if (!file) return json(404, { error: 'not found', code: 'not_found' });
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    } catch (e) {
      if (!e.status) console.error('[stub]', req.method, url.pathname, e);
      return json(e.status ?? 500, { error: e.message, code: e.code ?? 'internal' });
    }
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  origin = `http://localhost:${server.address().port}`;
  return {
    url: origin,
    // Makes the account unable to receive USDC, with the reason the API gives; null undoes it.
    setUnusable: (address, reason) => { accounts.get(address).unusable = reason; },
    // Cuts every open worker stream, as a restarting backend would.
    dropStreams: () => { for (const res of streams.values()) res.destroy(); },
    close: () => { server.closeAllConnections(); return new Promise((resolve) => { server.close(resolve); }); },
  };
}

if (process.argv[1] === import.meta.filename) {
  const stub = await startStub({ port: Number(process.argv[2] ?? 4000), quorumTimeoutMs: 45000 });
  console.log(`stub backend and app on ${stub.url}`);
}
