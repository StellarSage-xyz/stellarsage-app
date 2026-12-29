// Server-Sent Events over fetch: EventSource can't send an Authorization header.
export function createSseParser(onEvent) {
  let buf = '';
  return (text) => {
    buf = (buf + text).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      const data = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue; // keep-alive comment
      let payload;
      try { payload = JSON.parse(data.join('\n')); } catch { continue; }
      onEvent(event, payload);
    }
  };
}

const SILENCE_MS = 45000; // the server sends a keep-alive every 15s
export const backoffMs = (attempt, random = Math.random) => Math.round(Math.min(30000, 1000 * 2 ** attempt) * (0.75 + random() * 0.5));

// Stays connected until close(), a "replaced" event, or a refusal (401/403).
// onState: 'online' | 'reconnecting' | 'replaced' | 'refused' (with {status, code, message}).
export function connectStream({ url, token, onEvent, onState, fetchImpl = (...a) => fetch(...a), wait = backoffMs }) {
  const ctl = new AbortController();
  let wake = () => {};
  const stop = (state, info) => { if (!ctl.signal.aborted) { ctl.abort(); onState(state, info); } };

  (async () => {
    for (let attempt = 0; !ctl.signal.aborted; attempt++) {
      const conn = new AbortController();
      const cancel = () => conn.abort();
      ctl.signal.addEventListener('abort', cancel);
      let silence = setTimeout(cancel, SILENCE_MS);
      try {
        const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' }, signal: conn.signal, cache: 'no-store' });
        if (res.status === 401 || res.status === 403) {
          const body = await res.json().catch(() => ({}));
          return stop('refused', { status: res.status, code: body.code, message: body.error });
        }
        if (res.ok && res.body) {
          const parse = createSseParser((event, data) => {
            if (ctl.signal.aborted) return;
            if (event === 'replaced') return stop('replaced');
            if (event === 'connected') { attempt = 0; onState('online'); }
            onEvent(event, data);
          });
          const decoder = new TextDecoder();
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            clearTimeout(silence);
            silence = setTimeout(cancel, SILENCE_MS);
            parse(decoder.decode(value, { stream: true }));
          }
        }
      } catch { /* dropped: retry below */ } finally {
        clearTimeout(silence);
        ctl.signal.removeEventListener('abort', cancel);
      }
      if (ctl.signal.aborted) return;
      onState('reconnecting');
      await new Promise((r) => { wake = r; setTimeout(r, wait(attempt)); });
    }
  })();

  return { close: () => { ctl.abort(); wake(); }, retryNow: () => wake() };
}
