// Fails when a page's initial JavaScript (its script tags and module preloads) exceeds 100 KB gzipped.
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

let ok = true;
for (const page of fs.readdirSync('dist').filter((f) => f.endsWith('.html'))) {
  const files = new Set(fs.readFileSync(`dist/${page}`, 'utf8').match(/\/assets\/[\w-]+\.js/g));
  const bytes = [...files].reduce((n, f) => n + gzipSync(fs.readFileSync(`dist${f}`)).length, 0);
  console.log(`${page}: ${(bytes / 1000).toFixed(1)} kB gzipped`);
  if (bytes > 100_000) ok = false;
}
process.exit(ok ? 0 : 1);
