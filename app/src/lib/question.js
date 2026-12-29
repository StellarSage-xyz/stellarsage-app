// Follows one question from "signed" to its ending. Every step can be repeated safely, so a reload or a
// dropped connection only means starting again from the top: the same signed payment can't be charged twice.
import { api, ApiError } from './api.js';

export const ENDINGS = ['resolved', 'refunded', 'not_paid', 'unknown'];
// Refusals after which this signed payment can never go through.
const FATAL_PAY_CODES = ['payment_would_fail', 'invalid_transaction', 'invalid_request', 'not_payable', 'fee_cap'];
const LANDING_GRACE_MS = 20000; // a payment sent at the last second may need a few seconds to show up

// p: {questionId, payer, accessToken?, signedXdr?, xdrExpiresAt?}. Without signedXdr we only watch.
// onStage(stage, info): paying | checking | live | delayed | offline. Resolves with {status, ...result}.
export async function follow(p, { onStage = () => {}, signal, session, call = api, sleep = wait, now = Date.now } = {}) {
  const token = p.accessToken ?? session;
  let paidFor = !p.signedXdr;
  let fresh = p.fresh === true; // just signed on this screen, so nothing has been sent yet
  let refusal = null;
  let misses = 0;
  let failures = 0;

  for (;;) {
    signal?.throwIfAborted();
    try {
      if (!fresh) {
        const r = paidFor
          ? await call(`/oracle/${encodeURIComponent(p.questionId)}`, { token, signal })
          : await call('/oracle', { method: 'POST', body: {}, token, signal, headers: { 'x-question-id': p.questionId, prefer: 'respond-async' }, ok: [402] });
        failures = misses = 0;
        const status = r.http === 402 ? 'awaiting_payment' : r.status;
        if (status === 'resolved' || status === 'refunded') return { ...r, status };
        if (status === 'in_progress') { paidFor = true; onStage('live'); await sleep(2000, signal); continue; }
        if (status === 'settlement_failed') { paidFor = true; onStage('delayed'); await sleep(10000, signal); continue; }
        // Not paid as far as the service can see.
        if (!p.signedXdr) return { status: 'not_paid', questionId: p.questionId };
        paidFor = false;
        if (refusal || now() > p.xdrExpiresAt + LANDING_GRACE_MS) return { status: 'not_paid', questionId: p.questionId, error: refusal };
      }
      if (now() < p.xdrExpiresAt) {
        onStage('paying');
        const first = fresh;
        fresh = false;
        try {
          await call('/sponsor/pay', { method: 'POST', signal, timeout: 90000, body: { xdr: p.signedXdr, payerAddress: p.payer, questionId: p.questionId } });
        } catch (e) {
          if (signal?.aborted) throw e;
          // After a reload an earlier copy may still be landing, so only a first attempt can be refused for good.
          if (first && FATAL_PAY_CODES.includes(e.code)) refusal = e;
          else if (e.code === 'offline') throw e;
          else await sleep(3000, signal);
        }
      } else {
        await sleep(3000, signal);
      }
      onStage('checking');
    } catch (e) {
      if (signal?.aborted) throw e;
      fresh = false;
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 401 && !p.accessToken) throw e; // the session ended, not the question
      if ([401, 403, 404].includes(e.status)) {
        misses += 1;
        if (misses >= 3) return { status: 'unknown', questionId: p.questionId };
      }
      failures += 1;
      onStage('offline');
      await sleep(Math.min(15000, 1000 * 2 ** Math.min(failures, 4)), signal);
    }
  }
}

export function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(t); reject(signal.reason); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
