// Zero-XLM proof: a keypair that never holds XLM onboards, gets USDC, pays, and gets settled.
// Needs a running backend with online workers (see worker-sim.js) and FUNDING_PAYER_SECRET.
import { Keypair, TransactionBuilder, Operation, Asset, BASE_FEE, Horizon } from '@stellar/stellar-sdk';
import { ask, awaitResult, buildSignedSubmit, link, ok, onboard, printResult, request, assert, HORIZON, PASSPHRASE } from './lib.js';

assert(process.env.FUNDING_PAYER_SECRET, 'FUNDING_PAYER_SECRET is required');
const horizon = new Horizon.Server(HORIZON);
const funder = Keypair.fromSecret(process.env.FUNDING_PAYER_SECRET);
const fresh = Keypair.random();
const xlmOf = async (addr) => (await horizon.loadAccount(addr)).balances.find((b) => b.asset_type === 'native').balance;
console.log(`fresh keypair: ${fresh.publicKey()} (never funded with XLM)`);

// 1. Sponsored account + USDC trustline
const hash = await onboard(fresh);
console.log(`✓ sponsored onboarding: ${link(hash)}  XLM=${await xlmOf(fresh.publicKey())}`);

// 2. Fund with USDC; the sender pays its own fee
const challenge = await ask(fresh, process.argv[2] ?? 'What is the capital of France?');
const { asset, amount } = challenge;
const fundTx = new TransactionBuilder(await horizon.loadAccount(funder.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
  .addOperation(Operation.payment({ destination: fresh.publicKey(), asset: new Asset(asset.code, asset.issuer), amount }))
  .setTimeout(60).build();
fundTx.sign(funder);
console.log(`✓ funded ${amount} USDC: ${link((await horizon.submitTransaction(fundTx)).hash)}`);

// 3. Sign submit() with the XLM-less key; the platform fee-bumps it
const submitTx = await buildSignedSubmit(fresh, challenge);
const paid = await ok(request('/sponsor/pay', {
  method: 'POST', body: { xdr: submitTx.toXDR(), payerAddress: fresh.publicKey(), questionId: challenge.questionId },
}), 'sponsor/pay');
console.log(`✓ fee-bumped payment: ${link(paid.hash)}`);

// 4. Full oracle flow
const result = await awaitResult(challenge);
printResult(result);
assert(result.status === 200, 'oracle did not settle');

// 5. Still zero XLM
const xlm = await xlmOf(fresh.publicKey());
assert(Number(xlm) === 0, `expected 0 XLM, found ${xlm}`);
console.log(`\n✓ PROOF: ${fresh.publicKey()} onboarded, paid and was settled holding exactly ${xlm} XLM`);
