// One scripted worker: logs in, goes online over SSE, answers every question, reconnects with backoff.
import { BACKEND, login, onboard, request } from './lib.js';

export const backoff = (attempt) => Math.min(30_000, 1000 * 2 ** attempt);

const pause = (ms, signal) => new Promise((res) => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal.removeEventListener('abort', done); res(); }
  signal.addEventListener('abort', done, { once: true });
});

// The simulated answer, or a matching choice when the question has choices.
export function pick(answer, options) {
  if (!options) return answer;
  return options.find((o) => o.toLowerCase() === answer.toLowerCase()) ?? options[0];
}

// answer: a string, or a function of the question event. Runs until `signal` aborts or another connection replaces it.
export async function runWorker(kp, answer, { signal, backend = BACKEND, log = console.log, onEvent = () => {}, wait = backoff, delay = 0 } = {}) {
  const name = kp.publicKey().slice(0, 6);
  let token = null;
  let attempt = 0;
  while (!signal.aborted) {
    try {
      token ??= await login(kp, { backend, signal });
      const res = await fetch(`${backend}/app/events`, { headers: { authorization: `Bearer ${token}` }, signal });
      if (!res.ok) {
        const { code, error } = await res.json().catch(() => ({}));
        if (res.status === 401) token = null; // expired: log in again
        if (code === 'not_onboarded') { log(`[${name}] onboarding`); await onboard(kp, { backend, signal }); continue; }
        throw Object.assign(new Error(`HTTP ${res.status} ${error ?? code ?? ''}`), { code });
      }
      for await (const { event, data } of frames(res.body)) {
        onEvent(event, data);
        if (event === 'connected') { attempt = 0; log(`[${name}] online`); }
        if (event === 'replaced') { log(`[${name}] replaced by a newer connection, stopping`); return; }
        if (event === 'question') {
          const text = typeof answer === 'function' ? answer(data) : pick(answer, data.options);
          if (text == null) continue;
          if (delay) await pause(delay, signal);
          const r = await request('/app/answer', { method: 'POST', token, backend, signal, body: { questionId: data.questionId, answer: text } });
          log(`[${name}] "${data.question}" → "${text}" (${r.status}${r.body.code ? ` ${r.body.code}` : ''})`);
        }
        if (event === 'result') log(`[${name}] ${data.outcome}, matched=${data.matched}, earned ${data.earnedStroops} stroops`);
      }
      throw new Error('stream closed');
    } catch (e) {
      if (signal.aborted) return;
      if (e.code === 'trustline_unusable') { log(`[${name}] ${e.message}; stopping`); return; } // retrying can't fix this
      const ms = wait(attempt++);
      log(`[${name}] ${e.message}; retrying in ${Math.round(ms / 1000)}s`);
      await pause(ms, signal);
    }
  }
}

async function* frames(body) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const lines = buf.slice(0, i).split('\n');
      buf = buf.slice(i + 2);
      const field = (k) => lines.filter((l) => l.startsWith(`${k}:`)).map((l) => l.slice(k.length + 1).trim()).join('\n');
      if (field('data')) yield { event: field('event') || 'message', data: JSON.parse(field('data')) };
    }
  }
}
