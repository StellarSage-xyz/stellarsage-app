// One command, the whole product, on the real Stellar testnet:  npm run demo
// Installs and builds what is needed, then hands over to run.mjs.
import { spawn } from 'node:child_process';
import path from 'node:path';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node.js 22.13 or later is needed, this is ${process.version}`);
  process.exit(1);
}
const root = path.resolve(import.meta.dirname, '..');
const npm = (dir, ...args) => new Promise((resolve, reject) => {
  const p = spawn('npm', args, { cwd: path.join(root, dir), shell: process.platform === 'win32' });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
  p.on('error', reject);
  p.on('close', (code) => (code ? reject(new Error(`npm ${args.join(' ')} failed in ${dir}/\n${out.slice(-2000)}`)) : resolve()));
});

try {
  console.log('1/5  Installing and building (a few minutes the first time)');
  await Promise.all([
    npm('demo-agent', 'ci', '--no-audit', '--no-fund'),
    npm('demo', 'ci', '--no-audit', '--no-fund'),
    npm('app', 'ci', '--no-audit', '--no-fund').then(() => npm('app', 'run', 'build')),
  ]);
  await import('./run.mjs');
} catch (e) {
  console.error(`\nThe demo stopped: ${e.message}`);
  process.exit(1);
}
