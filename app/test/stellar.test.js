// What the app must refuse to sign. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Contract, Address, Keypair, Memo, Networks, Operation, TransactionBuilder, nativeToScVal, SorobanDataBuilder } from '@stellar/stellar-sdk';
import { checkLogin, checkOnboarding, checkSubmit, checkSigned, expectedAuth, signWithSecret, addressOf, newSecret, isSecret } from '../src/lib/stellar.js';

const passphrase = Networks.TESTNET;
const platform = Keypair.random();
const user = Keypair.random();
const other = Keypair.random();
const address = user.publicKey();
const issuer = Keypair.random().publicKey();
const asset = { code: 'USDC', issuer };
const contractId = 'CA2IFVQOVRHYKB3API5YYAA4OYOUY34WFZ4DZ72KTL7XQ2QIQIJR7PBW';
const sacId = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const unsafe = { code: 'unsafe_transaction' };

const build = (ops, { source = platform.publicKey(), seq = '5', timeout = 300, fee = '100' } = {}) => {
  const b = new TransactionBuilder(new Account(source, seq), { fee, networkPassphrase: passphrase });
  for (const o of ops) b.addOperation(o);
  return b.setTimeout(timeout).build().toXDR();
};
const data = (name, source, value = 'x') => Operation.manageData({ name, value, source });

test('login: accepts a SEP-10 challenge', () => {
  checkLogin(build([data('stellarsage auth', address), data('web_auth_domain', platform.publicKey())], { seq: '-1' }), { passphrase, address });
});
test('login: refuses anything that could move funds or be submitted', () => {
  const bad = [
    build([data('stellarsage auth', address)]), // real sequence number
    build([data('stellarsage auth', other.publicKey())], { seq: '-1' }),
    build([data('stellarsage auth', address), Operation.payment({ destination: other.publicKey(), asset: Asset.native(), amount: '1', source: address })], { seq: '-1' }),
    build([data('stellarsage auth', address), data('surprise', address)], { seq: '-1' }),
    build([data('something else', address)], { seq: '-1' }),
    build([data('stellarsage auth', address)], { seq: '-1', timeout: 86400 }),
    'not xdr',
  ];
  for (const b of bad) assert.throws(() => checkLogin(b, { passphrase, address }), unsafe);
});

const usdc = new Asset('USDC', issuer);
const begin = () => Operation.beginSponsoringFutureReserves({ sponsoredId: address });
const create = (startingBalance = '0') => Operation.createAccount({ destination: address, startingBalance });
const trust = (a = usdc, extra = {}) => Operation.changeTrust({ asset: a, source: address, ...extra });
const end = () => Operation.endSponsoringFutureReserves({ source: address });

test('onboarding: accepts new and existing accounts', () => {
  checkOnboarding(build([begin(), create(), trust(), end()]), { passphrase, address, asset });
  checkOnboarding(build([begin(), trust(), end()]), { passphrase, address, asset });
});
test('onboarding: refuses other shapes', () => {
  const pay = Operation.payment({ destination: other.publicKey(), asset: usdc, amount: '1', source: address });
  const bad = [
    build([begin(), trust(new Asset('USDC', other.publicKey())), end()]),
    build([begin(), trust(usdc, { limit: '0' }), end()]),
    build([begin(), pay, trust(), end()]),
    build([begin(), trust(), pay, end()]),
    build([begin(), trust(), end()], { source: address }),
    build([begin(), Operation.setOptions({ source: address, signer: { ed25519PublicKey: other.publicKey(), weight: 1 } }), trust(), end()]),
    build([trust()]),
  ];
  for (const b of bad) assert.throws(() => checkOnboarding(b, { passphrase, address, asset }), unsafe);
});

const p = { passphrase, contractId, sacId, payer: address, questionId: '18446744073709551615', amountStroops: '2500000' };
const submitTx = (over = {}, { auth, source = address, fee = '1000', fn = 'submit' } = {}) => {
  const q = { ...p, ...over };
  const call = new Contract(q.contractId).call(fn, new Address(q.payer).toScVal(),
    nativeToScVal(BigInt(q.questionId), { type: 'u64' }), nativeToScVal(BigInt(q.amountStroops), { type: 'i128' }));
  const plain = new TransactionBuilder(new Account(source, '5'), { fee, networkPassphrase: passphrase }).addOperation(call).setTimeout(300).build();
  return new TransactionBuilder(new Account(source, '5'), { fee, networkPassphrase: passphrase })
    .addOperation(Operation.invokeHostFunction({ func: plain.operations[0].func, auth: auth ?? [expectedAuth(q)] }))
    .setSorobanData(new SorobanDataBuilder().build()).setTimeout(300).build().toXDR();
};

test('payment: accepts exactly the reviewed payment', () => { checkSubmit(submitTx(), p); });
test('payment: refuses a different contract, id, amount, payer, function, authorization or fee', () => {
  const bad = [
    submitTx({ contractId: sacId }),
    submitTx({ questionId: '7' }),
    submitTx({ amountStroops: '25000000' }),
    submitTx({ payer: other.publicKey() }),
    submitTx({}, { source: other.publicKey() }),
    submitTx({}, { fn: 'transfer' }),
    submitTx({}, { auth: [] }),
    submitTx({}, { auth: [expectedAuth(p), expectedAuth(p)] }),
    submitTx({}, { auth: [expectedAuth({ ...p, amountStroops: '99999999' })] }),
    submitTx({}, { auth: [expectedAuth({ ...p, sacId: contractId })] }),
    submitTx({}, { fee: '300000000' }),
    build([Operation.payment({ destination: other.publicKey(), asset: usdc, amount: '0.25' })], { source: address }),
  ];
  bad.forEach((b, i) => assert.throws(() => checkSubmit(b, p), unsafe, `case ${i}`));
});

test('signed result: same transaction, right key, right network', () => {
  const tx = submitTx();
  checkSigned(tx, signWithSecret(user.secret(), tx, passphrase), { passphrase, address });
  assert.throws(() => checkSigned(tx, tx, { passphrase, address }), { code: 'wrong_signer' });
  assert.throws(() => checkSigned(tx, signWithSecret(other.secret(), tx, passphrase), { passphrase, address }), { code: 'wrong_signer' });
  assert.throws(() => checkSigned(tx, signWithSecret(user.secret(), tx, Networks.PUBLIC), { passphrase, address }), { code: 'wrong_signer' });
  const changed = submitTx({ amountStroops: '1' });
  assert.throws(() => checkSigned(tx, signWithSecret(user.secret(), changed, passphrase), { passphrase, address }), unsafe);
});

test('test wallet keys', () => {
  const s = newSecret();
  assert.ok(isSecret(s) && !isSecret('nope'));
  assert.match(addressOf(s), /^G[A-Z2-7]{55}$/);
});
