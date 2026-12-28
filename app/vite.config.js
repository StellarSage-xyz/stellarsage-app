import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import tailwindcss from 'tailwindcss';

const root = import.meta.dirname;

// <!--#include x.html --> pulls in partials/x.html, so the four pages share one header and footer.
const includes = {
  name: 'html-includes',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html.replace(/<!--#include ([\w-]+\.html) -->/g, (_, f) => fs.readFileSync(path.join(root, 'partials', f), 'utf8').trim()),
  },
};

export default defineConfig(({ command }) => ({
  plugins: [includes],
  define: {
    // The wallets kit's deps (wallet-connect, HOT) reference Node's `global`; without this the connect flow breaks.
    global: 'globalThis',
    // Read from the shell only, never from a leftover .env: a production build defaults to its own origin.
    'import.meta.env.VITE_BACKEND_URL': JSON.stringify(process.env.VITE_BACKEND_URL ?? (command === 'serve' ? 'http://localhost:4000' : '')),
  },
  css: {
    postcss: {
      plugins: [tailwindcss({ content: ['./*.html', './partials/*.html', './src/**/*.js'].map((p) => path.join(root, p)) })],
    },
  },
  build: {
    chunkSizeWarningLimit: 700, // the wallets kit; loaded only when Connect is clicked
    modulePreload: { polyfill: false },
    rolldownOptions: {
      input: Object.fromEntries(['index', 'ask', 'work', 'about'].map((p) => [p, path.join(root, `${p}.html`)])),
    },
  },
}));
