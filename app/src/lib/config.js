// Backend address: same origin in production, localhost:4000 in dev. See vite.config.js.
export const BACKEND = (typeof __BACKEND_URL__ === 'string' ? __BACKEND_URL__ : '').replace(/\/+$/, '');

// The app signs for this network only. A backend on any other network is refused.
export const TESTNET = 'Test SDF Network ; September 2015';
export const FAUCET = 'https://faucet.circle.com';

export const txLink = (hash) => `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}`;
export const contractLink = (id) => `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(id)}`;
