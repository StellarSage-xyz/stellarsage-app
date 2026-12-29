// Everything that needs stellar-sdk. Loaded with import() so pages stay small until a wallet is used.
// The check* functions decide whether a transaction is what the screen says it is, before a wallet signs it.
import {
  Account, Address, BASE_FEE, Contract, Keypair, StrKey, TransactionBuilder, nativeToScVal, rpc, xdr,
} from '@stellar/stellar-sdk';

export class UnsafeTransactionError extends Error {
  constructor(detail) {
    super('This transaction is not what StellarSage should be asking you to sign, so we stopped. Nothing was signed.');
    this.code = 'unsafe_transaction';
    this.detail = detail;
  }
}
const must = (ok, detail) => { if (!ok) throw new UnsafeTransactionError(detail); };

// 10 XLM. Most payments need far less, but one that also renews the contract's storage rent took 4.5 XLM on testnet.
// The platform pays it; the backend has its own, lower limit on what it sponsors.
const MAX_FEE_STROOPS = 100_000_000n;
const LOGIN_MAX_SECONDS = 15 * 60;

function parse(txXdr, passphrase) {
  let tx;
  try { tx = TransactionBuilder.fromXDR(txXdr, passphrase); } catch { throw new UnsafeTransactionError('unreadable transaction'); }
  must(!tx.innerTransaction, 'unexpected fee-bump transaction');
  return tx;
}

// SEP-10 login: sequence 0 can never be submitted, and every operation only writes data.
export function checkLogin(txXdr, { passphrase, address }) {
  const tx = parse(txXdr, passphrase);
  must(tx.sequence === '0', 'login transaction could be submitted');
  must(tx.source !== address, 'login transaction is sourced from your account');
  must(tx.operations.length >= 1 && tx.operations.every((o) => o.type === 'manageData'), 'login may only contain data operations');
  must(tx.operations[0].source === address, 'login is for another account');
  must(/ auth$/.test(tx.operations[0].name), 'not a login transaction');
  must(tx.operations.slice(1).every((o) => o.source && o.source !== address), 'unexpected operation on your account');
  const { minTime, maxTime } = tx.timeBounds ?? {};
  const from = Number(minTime) || Date.now() / 1000;
  must(Number(maxTime) > 0 && Number(maxTime) - from <= LOGIN_MAX_SECONDS, 'login has no short expiry');
  return tx;
}

// Sponsored onboarding: the platform pays; the user's account only gets a USDC trustline.
export function checkOnboarding(txXdr, { passphrase, address, asset }) {
  const tx = parse(txXdr, passphrase);
  must(tx.source !== address, 'you would pay for this transaction');
  const ops = tx.operations;
  const platform = (o) => !o.source || o.source === tx.source;
  must(ops.length === 3 || ops.length === 4, 'unexpected number of operations');
  must(ops[0].type === 'beginSponsoringFutureReserves' && ops[0].sponsoredId === address && platform(ops[0]), 'not a sponsored setup');
  if (ops.length === 4) {
    const create = ops[1];
    must(create.type === 'createAccount' && create.destination === address && Number(create.startingBalance) === 0 && platform(create), 'unexpected account creation');
  }
  const trust = ops.at(-2);
  must(trust.type === 'changeTrust' && trust.source === address && Number(trust.limit) > 0, 'unexpected trustline change');
  must(trust.line.code === asset.code && trust.line.issuer === asset.issuer, 'trustline is for another asset');
  must(ops.at(-1).type === 'endSponsoringFutureReserves' && ops.at(-1).source === address, 'not a sponsored setup');
  return tx;
}

const submitArgs = ({ payer, questionId, amountStroops }) => [
  new Address(payer).toScVal(),
  nativeToScVal(BigInt(questionId), { type: 'u64' }),
  nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
];

// The only authorization a payment may carry: submit(), and inside it one USDC transfer to the escrow.
export function expectedAuth(p) {
  const call = (contractId, functionName, args, subInvocations) => new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName, args }),
    ),
    subInvocations,
  });
  const transfer = call(p.sacId, 'transfer', [
    new Address(p.payer).toScVal(), new Address(p.contractId).toScVal(), nativeToScVal(BigInt(p.amountStroops), { type: 'i128' }),
  ], []);
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: call(p.contractId, 'submit', submitArgs(p), [transfer]),
  });
}

// p: {passphrase, contractId, sacId, payer, questionId, amountStroops}
export function checkSubmit(txXdr, p) {
  const tx = parse(txXdr, p.passphrase);
  must(tx.source === p.payer, 'payment is from another account');
  must(tx.operations.length === 1 && tx.operations[0].type === 'invokeHostFunction', 'payment must be one contract call');
  const op = tx.operations[0];
  must(!op.source || op.source === p.payer, 'payment is from another account');
  const reference = new TransactionBuilder(new Account(p.payer, '0'), { fee: BASE_FEE, networkPassphrase: p.passphrase })
    .addOperation(new Contract(p.contractId).call('submit', ...submitArgs(p))).setTimeout(0).build().operations[0];
  must(op.func.toXDR('base64') === reference.func.toXDR('base64'), 'payment has a different contract, payer, question or amount');
  must(op.auth?.length === 1 && op.auth[0].toXDR('base64') === expectedAuth(p).toXDR('base64'), 'payment authorizes something else');
  must(BigInt(tx.fee) <= MAX_FEE_STROOPS, 'network fee is too high');
  return tx;
}

export async function buildSubmit(p, rpcUrl) {
  const server = new rpc.Server(rpcUrl, { allowHttp: /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(rpcUrl) });
  const account = await server.getAccount(p.payer);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: p.passphrase })
    .addOperation(new Contract(p.contractId).call('submit', ...submitArgs(p)))
    .setTimeout(300)
    .build();
  const prepared = (await server.prepareTransaction(tx)).toXDR();
  checkSubmit(prepared, p); // the network node filled in fees and authorization: don't take its word for it
  return prepared;
}

// The wallet must return the same transaction, signed by the expected account on the expected network.
export function checkSigned(originalXdr, signedXdr, { passphrase, address }) {
  const original = parse(originalXdr, passphrase);
  const signed = parse(signedXdr, passphrase);
  must(signed.hash().toString() === original.hash().toString(), 'wallet changed the transaction');
  const key = Keypair.fromPublicKey(address);
  const ok = signed.signatures.some((s) => { try { return key.verify(signed.hash(), s.signature); } catch { return false; } });
  if (!ok) {
    throw Object.assign(new Error('Your wallet signed with a different account or network. Switch it to this account on testnet, then try again.'), { code: 'wrong_signer' });
  }
  return signedXdr;
}

export const expiresAt = (txXdr, passphrase) => Number(parse(txXdr, passphrase).timeBounds?.maxTime ?? 0) * 1000;

// ---------- test wallet ----------
export const newSecret = () => Keypair.random().secret();
export const isSecret = (s) => StrKey.isValidEd25519SecretSeed(s);
export const addressOf = (secret) => Keypair.fromSecret(secret).publicKey();
export function signWithSecret(secret, txXdr, passphrase) {
  const tx = parse(txXdr, passphrase);
  tx.sign(Keypair.fromSecret(secret));
  return tx.toXDR();
}
