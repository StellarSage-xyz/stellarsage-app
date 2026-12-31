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

// Tries again, because a slow connection can drop one of the many downloads. `npm ci` starts from scratch.
async function install(dir, tries = 3) {
  for (let i = 1; ; i += 1) {
    try { return await npm(dir, 'ci', '--no-audit', '--no-fund'); } catch (e) {
      if (i >= tries) throw e;
      console.log(`     Installing ${dir}/ failed, trying again (${i + 1} of ${tries})`);
    }
  }
}

try {
  console.log('1/5  Installing and building (a few minutes the first time)');
  // Waits for all of them, also when one fails: an npm left running would break the next attempt.
  const steps = await Promise.allSettled([
    install('demo-agent'),
    install('demo'),
    install('app').then(() => npm('app', 'run', 'build')),
  ]);
  const failed = steps.find((s) => s.status === 'rejected');
  if (failed) throw failed.reason;
  await import('./run.mjs');
} catch (e) {
  console.error(`\nThe demo stopped: ${e.message}`);
  process.exit(1);
}
