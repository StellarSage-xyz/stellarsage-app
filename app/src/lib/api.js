import { BACKEND, TESTNET } from './config.js';

export class ApiError extends Error {
  constructor(message, { status, code, body } = {}) {
    super(message);
    Object.assign(this, { status, code, body });
  }
}
export const offline = () => new ApiError('offline', { code: 'offline' });

// ok: extra statuses to return instead of throwing (the 402 challenge).
export async function api(path, { method = 'GET', body, headers = {}, token, signal, timeout = 30000, ok = [] } = {}) {
  // Not AbortSignal.any(): Safari has it only since 17.4.
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  const timer = setTimeout(stop, timeout);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  let res, data;
  try {
    res = await fetch(`${BACKEND}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      cache: 'no-store',
    });
    data = await res.json().catch((e) => { if (ctl.signal.aborted) throw e; return null; });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw offline();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  if (res.ok || ok.includes(res.status)) {
    if (!data) throw new ApiError('unexpected response', { status: 502, code: 'bad_response' });
    return { ...data, http: res.status };
  }
  throw new ApiError(data?.error || `HTTP ${res.status}`, { status: res.status, code: data?.code, body: data });
}

export async function getConfig() {
  const c = await api('/config');
  if (c.networkPassphrase !== TESTNET) throw new ApiError('This app only works with a StellarSage service on Stellar testnet.', { code: 'wrong_network' });
  return c;
}

// The account's USDC on Horizon. ready: the account exists and can hold USDC. frozen: it opted in, but the issuer blocked it.
export async function getFunds(config, address) {
  let res;
  try {
    res = await fetch(`${config.horizonUrl}/accounts/${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (res.status === 404) return { ready: false, balance: '0' };
    if (!res.ok) throw offline();
    const line = (await res.json()).balances?.find((b) => b.asset_code === config.asset.code && b.asset_issuer === config.asset.issuer);
    const frozen = line?.is_authorized === false;
    return { ready: !!line && !frozen, frozen, balance: line?.balance ?? '0' };
  } catch {
    throw new ApiError('We couldn’t read your balance from the Stellar network. Please try again.', { code: 'horizon' });
  }
}
