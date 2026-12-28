// Scripted workers that go online and give a fixed answer.
// usage: node worker-sim.js "<answer>" [--count N]
// Keys: WORKER_SECRET (comma-separated for several). Missing ones are generated, onboarded for free and forgotten on exit.
import { parseArgs } from 'node:util';
import { Keypair } from '@stellar/stellar-sdk';
import { runWorker } from './worker.js';

const { values, positionals: [answer] } = parseArgs({ allowPositionals: true, options: { count: { type: 'string' } } });
const secrets = (process.env.WORKER_SECRET ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const count = Number(values.count ?? (secrets.length || 1));
if (!answer || !Number.isInteger(count) || count < 1 || count > 50) {
  console.error('usage: node worker-sim.js "<answer>" [--count 1..50]');
  process.exit(1);
}

const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { console.log('\nstopping'); stop.abort(); });

const keys = Array.from({ length: count }, (_, i) => (secrets[i] ? Keypair.fromSecret(secrets[i]) : Keypair.random()));
await Promise.all(keys.map((kp) => runWorker(kp, answer, { signal: stop.signal })));
process.exit(0);
