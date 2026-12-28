// Scripted buyer: full /oracle flow on testnet, signing with DEMO_PAYER_SECRET.
// usage: node ask.js "What is the capital of France?" [option option ...]
import { Keypair } from '@stellar/stellar-sdk';
import { ask, awaitResult, buildSignedSubmit, rpcServer, waitFor, link, printResult, assert } from './lib.js';

const [question = 'What is the capital of France?', ...options] = process.argv.slice(2);
assert(process.env.DEMO_PAYER_SECRET, 'DEMO_PAYER_SECRET is required');
const kp = Keypair.fromSecret(process.env.DEMO_PAYER_SECRET);

const challenge = await ask(kp, question, options.length ? options : undefined);
console.log(`✓ 402 Payment Required: ${challenge.amount} USDC, questionId=${challenge.questionId}, ${challenge.onlineWorkers} online`);

const tx = await buildSignedSubmit(kp, challenge);
const sent = await rpcServer.sendTransaction(tx);
assert(sent.status !== 'ERROR', `submit() rejected: ${JSON.stringify(sent.errorResult)}`);
await waitFor(sent.hash);
console.log(`✓ paid on-chain: ${link(sent.hash)}`);

console.log('… waiting for people to answer');
const result = await awaitResult(challenge);
printResult(result);
assert(result.status === 200, 'the question did not settle');
