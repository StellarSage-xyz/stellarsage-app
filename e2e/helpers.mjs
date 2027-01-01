import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AxePuppeteer } from '@axe-core/puppeteer';
import puppeteer from 'puppeteer';
import { Keypair } from '../demo-agent/node_modules/@stellar/stellar-sdk/lib/esm/index.js';
import { onboard, request } from '../demo-agent/lib.js';
import { runWorker } from '../demo-agent/worker.js';
import { startStub } from './stub.mjs';

// BASE_URL: test a running backend (real testnet) instead of the stub. Needs PAYER_SECRET, a key holding testnet USDC.
export const LIVE = (process.env.BASE_URL ?? '').replace(/\/+$/, '');
const SHOTS = process.env.SHOTS; // folder for screenshots at 375 and 1280 px
const STEP = LIVE ? 120_000 : 20_000;

// A real backend limits sponsored accounts per hour, so live runs share three workers.
const pool = LIVE ? [0, 1, 2].map((i) => { const s = process.env.WORKER_SECRETS?.split(',')[i]?.trim(); return s ? Keypair.fromSecret(s) : Keypair.random(); }) : [];
const onboarded = new Set();
export const workerSecret = (i) => pool[i]?.secret();

let browser;
export const launch = async () => { browser = await puppeteer.launch({ headless: true, protocolTimeout: 180_000 }); };
export const quit = () => browser?.close();

// Each test gets its own backend (unless BASE_URL is set) and its own browser profile.
export async function setup(options) {
  const stub = LIVE ? null : await startStub(options);
  const url = LIVE || stub.url;
  const ctx = await browser.createBrowserContext();
  const stop = new AbortController();
  const problems = [];
  const pages = [];

  return {
    url, stub,
    async page(pathname, { secret } = {}) {
      const page = await ctx.newPage();
      page.setDefaultTimeout(STEP);
      pages.push(page);
      await page.setViewport({ width: 1280, height: 900 });
      page.on('pageerror', (e) => problems.push(`${pathname}: ${e.message}`));
      page.on('console', (m) => {
        // Failed requests are part of some tests; anything else in the error log is a bug, CSP violations included.
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${pathname}: ${m.text()}`);
      });
      if (secret) await page.evaluateOnNewDocument((s) => { localStorage['stellarsage.testKey'] ??= JSON.stringify(s); }, secret);
      await page.goto(`${url}${pathname}`);
      return page;
    },
    // A second person in a separate browser profile.
    async other() {
      const c = await browser.createBrowserContext();
      return { newPage: () => c.newPage(), close: () => c.close() };
    },
    // Scripted people who answer through the API. answers: one per person.
    async workers(answers) {
      await Promise.all(answers.map(async (answer, i) => {
        const kp = pool[i] ?? Keypair.random();
        if (!onboarded.has(kp.publicKey())) await onboard(kp, { backend: url });
        onboarded.add(kp.publicKey());
        await new Promise((ready) => {
          runWorker(kp, answer, { backend: url, signal: stop.signal, log: () => {}, onEvent: (e) => e === 'connected' && ready() });
        });
      }));
    },
    async fund(page, stroops = 10_000_000) {
      if (LIVE) return;
      const { address } = await page.evaluate(() => JSON.parse(localStorage['stellarsage.wallet']));
      const r = await request('/stub/fund', { method: 'POST', backend: url, body: { address, stroops } });
      assert.equal(r.status, 200);
    },
    // What was on screen when a test failed.
    async report() {
      for (const p of pages) console.error(`--- ${p.url()}\n${await text(p, 'body').catch((e) => e.message)}\n---`);
      if (problems.length) console.error(problems);
    },
    async done() {
      stop.abort();
      await ctx.close();
      await stub?.close();
      assert.deepEqual(problems, [], 'page errors');
    },
  };
}

export const payerSecret = () => {
  if (!LIVE) return undefined;
  assert.ok(process.env.PAYER_SECRET, 'PAYER_SECRET is required with BASE_URL');
  return process.env.PAYER_SECRET;
};

export const at = (page, ...states) => page.waitForFunction((s) => s.includes(document.getElementById('view').dataset.state), { polling: 100 }, states);
// Polls by timer: the default waits for animation frames, which background tabs don't get.
export const until = (page, fn, options = {}) => page.waitForFunction(fn, { polling: 100, ...options });
export const stateOf = (page) => page.$eval('#view', (v) => v.dataset.state);
export const text = (page, sel = '#view') => page.$eval(sel, (n) => n.innerText);
export const click = async (page, sel) => { const el = await page.waitForSelector(sel, { visible: true }); await el.click(); };
export async function clickText(page, label) {
  const el = await page.waitForSelector(`::-p-xpath(//button[normalize-space()="${label}"])`, { visible: true });
  await el.click();
}

// Connect a test wallet, sign in, set up. Ends on the page's own first screen.
export async function enter(page, inspect = false) {
  const look = (name) => inspect && check(page, name);
  await at(page, 'connect');
  await look('connect');
  await click(page, '#test-wallet-btn');
  await at(page, 'signin');
  await look('signin');
  await click(page, '#signin-btn');
  // On a real network a node can fail to answer. Then the app asks to try again, and so do we, twice at most.
  for (let i = 0; LIVE && i < 2; i += 1) {
    await until(page, () => document.getElementById('view').dataset.state !== 'signin' || /isn’t answering/.test(document.getElementById('view').innerText));
    if (await stateOf(page) !== 'signin') break;
    console.log('login: the network did not answer, trying again');
    await click(page, '#signin-btn');
    await until(page, () => !/isn’t answering/.test(document.getElementById('view').innerText));
  }
  await at(page, 'setup', 'compose', 'funds', 'offline');
  if (await stateOf(page) === 'setup') {
    await look('setup');
    await click(page, '#setup-btn');
    await at(page, 'compose', 'funds', 'offline');
  }
}

export async function askQuestion(page, question, { choice = 'yesno', mine } = {}) {
  await at(page, 'compose');
  await page.type('#question', question);
  await click(page, `input[name=kind][value=${choice}]`);
  if (mine) await page.type('#mine', mine);
  await click(page, '#review-btn');
  await at(page, 'review');
  await click(page, '#pay-btn');
}

// axe gives a page one second to respond, which a busy machine can miss. Only that error is retried.
async function scan(page) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await new AxePuppeteer(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
    } catch (e) {
      if (attempt >= 5 || !/Page\/Frame is not ready/.test(e.message)) throw e;
    }
  }
}

// axe on the current screen, at phone and desktop width, plus a screenshot of both when SHOTS is set.
export async function check(page, name) {
  await page.bringToFront();
  for (const width of [375, 1280]) {
    await page.setViewport({ width, height: width === 375 ? 740 : 900 });
    await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${name} overflows sideways by ${wide}px at ${width}px`);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    }
    const small = await page.evaluate(() => [...document.querySelectorAll('#view button, #view .cta')]
      .filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.textContent));
    assert.deepEqual(small, [], `${name}: touch targets under 44px`);
    const { violations } = await scan(page);
    assert.deepEqual(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`), [], `axe: ${name} at ${width}px`);
  }
}
