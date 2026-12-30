import './menu.js';
import { getConfig } from './lib/api.js';
import { contractLink } from './lib/config.js';
import { drawAccount } from './lib/gate.js';
import { extLink } from './lib/dom.js';

drawAccount();
try {
  const c = await getConfig();
  document.getElementById('contract-link').replaceChildren(extLink(contractLink(c.contractId), c.contractId));
  document.getElementById('answer-window').textContent = `${Math.round(c.quorumTimeoutMs / 1000)} seconds`;
  document.getElementById('price').textContent = `${c.price} testnet USDC`;
  document.getElementById('min-answers').textContent = String(c.minAnswers);
} catch {
  document.getElementById('contract-link').textContent = 'The service can’t be reached right now, so we can’t show the address.';
}
