// Browser tests of the built app. By default each test runs against its own stub backend, in parallel.
// Against a real backend on testnet:  BASE_URL=http://localhost:4000 PAYER_SECRET=S... npm test
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { LIVE, askQuestion, at, check, click, clickText, enter, launch, payerSecret, quit, setup, stateOf, text, until, workerSecret } from './helpers.mjs';

before(launch);
after(quit);
const stubOnly = { skip: LIVE ? 'needs the stub' : false };

// Runs body with a fresh setup and always cleans up; a failed body is reported before cleanup problems.
const scenario = (name, options, body, stub) => test(name, options, async () => {
  const s = await setup(stub);
  let failed = true;
  try { await body(s); failed = false; } catch (e) { await s.report(); throw e; } finally { await s.done().catch((e) => { if (!failed) throw e; console.error(e.message); }); }
});

describe('app', { concurrency: LIVE ? 1 : 2 }, () => {
  scenario('ask: resolved, with the answer, the agreement and the payout link', {}, async (s) => {
    const page = await s.page('/ask', { secret: payerSecret() });
    await enter(page, true);
    if (!LIVE) {
      await at(page, 'funds');
      await check(page, 'funds');
      assert.match(await page.$eval('#faucet-link', (a) => a.href), /^https:\/\/faucet\.circle\.com\/?$/);
      await s.fund(page);
      await clickText(page, 'Check again now');
    }
    await at(page, 'compose');
    if (!LIVE) {
      assert.match(await text(page), /Nobody is online right now.*probably be refunded/s);
      await check(page, 'compose-nobody');
    }
    await s.workers(['Yes', 'Yes', 'No']);
    await askQuestion(page, 'Is Paris the capital of France?');
    await at(page, 'resolved');
    const shown = await text(page);
    assert.match(shown, /Answered\s+Yes/);
    assert.match(shown, /2 of 3 people agreed \(67%\)/);
    assert.match(await page.$eval('#view a.link', (a) => a.href), /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/);
    await until(page, () => /Answer: Yes/.test(document.getElementById('history')?.innerText));
    await check(page, 'resolved');
    assert.equal(await page.evaluate(() => localStorage['stellarsage.pending']), '[]');
  });

  scenario('ask: check my answer, with the verdict and a clean form afterwards', {}, async (s) => {
    const page = await s.page('/ask', { secret: payerSecret() });
    await enter(page);
    if (!LIVE) { await s.fund(page); await clickText(page, 'Check again now'); }
    await at(page, 'compose');
    await page.type('#question', 'What is 7 × 8?');
    await click(page, '#review-btn'); // "Check my answer" is the first choice, and needs an answer
    await until(page, () => /Type your own answer too/.test(document.getElementById('view').innerText));
    await page.type('#mine', '54');
    assert.match(await text(page), /18 or over.*not verified teachers.*graded work/s); // said before paying
    await check(page, 'compose-check');
    await s.workers(['Not correct', 'Not correct', 'Correct']);
    await click(page, '#review-btn');
    await at(page, 'review');
    assert.match(await text(page), /What is 7 × 8\?\s+My answer: 54/);
    await click(page, '#pay-btn');
    await at(page, 'resolved');
    assert.match(await text(page), /Not correct.*2 of 3 people agreed.*not verified teachers/s);
  });

  scenario('ask: refunded, with the reason and the refund link', {}, async (s) => {
    const page = await s.page('/ask', { secret: payerSecret() });
    await enter(page);
    if (!LIVE) { await s.fund(page); await clickText(page, 'Check again now'); }
    await s.workers(['red', 'green', 'blue']);
    await askQuestion(page, '<img src=x onerror=alert(1)> Pick a colour', { choice: 'text' });
    await at(page, 'refunded');
    const shown = await text(page);
    assert.match(shown, /You got your money back/);
    assert.match(shown, LIVE ? /matched|agreed/ : /No two answers matched/);
    assert.match(shown, /<img src=x onerror=alert\(1\)>/); // shown as text, never as HTML
    assert.equal(await page.$('#view img, #extra img'), null);
    assert.ok(await page.$('#view a.link[href*="stellar.expert"]'));
    await check(page, 'refunded');
  });

  scenario('ask: choices, review, and recovery after reloads, a lost connection and a closed session', stubOnly, async (s) => {
    const page = await s.page('/ask');
    await enter(page);
    await s.fund(page);
    await clickText(page, 'Check again now');
    await at(page, 'compose');
    await page.type('#question', 'Which one is a fruit?');
    await click(page, 'input[name=kind][value=choices]');
    await click(page, '#review-btn');
    await until(page, () => /Add at least two choices/.test(document.getElementById('view').innerText));
    await page.type('input[aria-label="Choice 1"]', 'Apple');
    await page.type('input[aria-label="Choice 2"]', 'Brick');
    await click(page, '#add-choice');
    await page.type('input[aria-label="Choice 3"]', 'Cloud');
    await check(page, 'compose-choices');
    await s.workers(['Apple', 'Apple']); // two of three: closes only when the time is up
    await click(page, '#review-btn');
    await at(page, 'review');
    assert.match(await text(page), /0\.25 USDC/);
    await check(page, 'review');
    await click(page, '#pay-btn');
    await at(page, 'waiting');

    await page.reload(); // possibly before the payment was confirmed
    await at(page, 'waiting');
    await until(page, () => /is live/.test(document.getElementById('view').innerText));
    await check(page, 'waiting');
    await page.setOfflineMode(true);
    await until(page, () => /trouble reaching/.test(document.getElementById('view').innerText));
    await page.setOfflineMode(false);
    await page.evaluate(() => sessionStorage.clear()); // as in a new tab: the question is followed without signing in
    await page.reload();
    await at(page, 'resolved');
    assert.match(await text(page), /Apple.*2 of 2 people agreed/s);
    await click(page, '#again-btn');
    await at(page, 'signin');
  }, { quorumTimeoutMs: 9000 });

  scenario('ask: a payment lost on the way is sent again after a reload, once', stubOnly, async (s) => {
    const page = await s.page('/ask');
    await enter(page);
    await s.fund(page);
    await clickText(page, 'Check again now');
    let sent = 0;
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.url().endsWith('/sponsor/pay') && r.method() === 'POST' && ++sent === 1) r.abort();
      else r.continue();
    });
    await askQuestion(page, 'Does this survive?');
    await at(page, 'waiting');
    await until(page, () => /trouble reaching/.test(document.getElementById('view').innerText));
    await page.reload();
    await at(page, 'refunded'); // nobody is online
    assert.equal(sent, 2);
    assert.match(await text(page), /Nobody answered in time/);
    await until(page, () => /1\.00 USDC/.test(document.querySelector('.account-balance').textContent));
  }, { quorumTimeoutMs: 1500 });

  scenario('ask: refuses to sign when the service swaps the login or the payment', stubOnly, async (s) => {
    const page = await s.page('/ask');
    await page.setRequestInterception(true);
    let tamper = 'login';
    page.on('request', async (r) => {
      const u = new URL(r.url());
      if (tamper === 'login' && u.pathname === '/auth/challenge') {
        const { transaction } = await (await fetch(`${s.url}/auth/challenge?address=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`)).json();
        return r.respond({ contentType: 'application/json', body: JSON.stringify({ transaction, networkPassphrase: 'Test SDF Network ; September 2015' }) });
      }
      if (tamper === 'amount' && u.pathname === '/oracle') {
        const res = await fetch(r.url(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: r.postData() });
        return r.respond({ status: 402, contentType: 'application/json', body: JSON.stringify({ ...await res.json(), amountStroops: '99000000' }) });
      }
      return r.continue();
    });
    await at(page, 'connect');
    await click(page, '#test-wallet-btn');
    await click(page, '#signin-btn');
    await page.waitForSelector('.notice.err');
    assert.match(await text(page), /Nothing was signed/);
    await check(page, 'signin-refused');
    tamper = null;
    await click(page, '#signin-btn');
    await click(page, '#setup-btn');
    await at(page, 'funds');
    await s.fund(page);
    await clickText(page, 'Check again now');
    await at(page, 'compose');
    tamper = 'amount';
    await page.type('#question', 'Fair price?');
    await click(page, 'input[name=kind][value=yesno]');
    await click(page, '#review-btn');
    await page.waitForSelector('.notice.err:not([hidden])');
    assert.match(await text(page), /price or payment details changed/);
  });

  scenario('ask: failures, an old quote, leaving the review and a switched wallet never cost money by surprise', stubOnly, async (s) => {
    const page = await s.page('/ask');
    await enter(page);
    await s.fund(page);
    await clickText(page, 'Check again now');
    await at(page, 'compose');
    let mode = 'oracle-down';
    let quotes = 0;
    let paid = 0;
    let release;
    await page.setRequestInterception(true);
    page.on('request', async (r) => {
      const { pathname } = new URL(r.url());
      if (pathname === '/sponsor/pay') paid += 1;
      if (pathname === '/oracle' && !r.headers()['x-question-id']) {
        if (mode === 'oracle-down') return r.abort();
        quotes += 1;
        if (mode === 'old-quote') {
          mode = null;
          const res = await fetch(r.url(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: r.postData() });
          return r.respond({ status: 402, contentType: 'application/json', body: JSON.stringify({ ...await res.json(), expiresAt: new Date(Date.now() + 1000).toISOString() }) });
        }
      }
      if (pathname === '/stub/rpc' && mode === 'rpc-error') return r.respond({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal error' } }) });
      if (pathname === '/stub/rpc' && mode === 'rpc-slow') await new Promise((go) => { release = go; });
      return r.continue();
    });
    const says = (re) => page.waitForFunction((x) => new RegExp(x).test(document.getElementById('view').innerText), { polling: 100 }, re.source);

    // The form still explains itself after a failed request.
    await page.type('#question', 'Typo?');
    await click(page, 'input[name=kind][value=yesno]');
    await click(page, '#review-btn');
    await says(/can’t reach StellarSage/);
    await page.$eval('#question', (t) => { t.value = ''; });
    await click(page, '#review-btn');
    await says(/Type your question first/);
    assert.doesNotMatch(await text(page), /can’t reach/);

    // A node error says that nothing was charged.
    mode = 'rpc-error';
    await page.type('#question', 'Typo?');
    await click(page, 'input[name=kind][value=yesno]');
    await click(page, '#review-btn');
    await click(page, '#pay-btn');
    await says(/Nothing was charged/);

    // Leaving while the payment is being prepared cancels it.
    mode = 'rpc-slow';
    await click(page, '#pay-btn');
    while (!release) await new Promise((r) => { setTimeout(r, 20); });
    await click(page, '#edit-btn');
    mode = null;
    release();
    await new Promise((r) => { setTimeout(r, 1500); });
    assert.equal(await stateOf(page), 'compose');
    assert.equal(paid, 0);

    // Another tab switched wallets: sign in again instead of paying for someone else's quote.
    await click(page, '#review-btn');
    await at(page, 'review');
    const mine = await page.evaluate(() => localStorage['stellarsage.wallet']);
    await page.evaluate(() => { localStorage['stellarsage.wallet'] = JSON.stringify({ id: 'xbull', name: 'Other', address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }); });
    await click(page, '#pay-btn');
    await at(page, 'signin');
    assert.equal(paid, 0);

    // A quote that is about to expire is replaced before anything is signed.
    await page.evaluate((w) => { localStorage['stellarsage.wallet'] = w; }, mine);
    await page.reload();
    await at(page, 'compose');
    mode = 'old-quote';
    quotes = 0;
    await askQuestion(page, 'Still valid?');
    await at(page, 'refunded'); // nobody is online
    assert.equal(quotes, 2);
    assert.equal(paid, 1);
  }, { quorumTimeoutMs: 1500 });

  scenario('work: a result missed while offline is shown, and signing out does not wait for the network', stubOnly, async (s) => {
    const page = await s.page('/work');
    await enter(page);
    await click(page, '#online-btn');
    await until(page, () => /You’re online/.test(document.getElementById('link')?.textContent));
    const person = await s.other();
    const asker = await person.newPage();
    await asker.goto(`${s.url}/ask`);
    await enter(asker);
    await s.fund(asker);
    await clickText(asker, 'Check again now');
    await askQuestion(asker, 'Anyone there?');
    await at(page, 'question');
    await page.$eval('.option', (b) => b.click());
    await at(page, 'answered');
    await page.setOfflineMode(true);
    s.stub.dropStreams();
    await at(asker, 'refunded');
    await page.setOfflineMode(false);
    await until(page, () => /asker was refunded/.test(document.getElementById('view').innerText));

    await page.setRequestInterception(true);
    page.on('request', (r) => { if (!r.url().endsWith('/auth/logout')) r.continue(); }); // never answered
    await click(page, '.account');
    await click(page, '#sign-out');
    await page.waitForFunction(() => document.getElementById('view').dataset.state === 'connect', { polling: 50, timeout: 2000 });
    await person.close();
  }, { quorumTimeoutMs: 5000 });

  scenario('work: go online, answer with a button and by typing, get paid', {}, async (s) => {
    const page = await s.page('/work', { secret: workerSecret(2) });
    await enter(page);
    await check(page, 'work-offline');
    if (!LIVE) assert.match(await text(page, '#earnings'), /No payouts yet/);
    await click(page, '#online-btn');
    await until(page, () => /You’re online/.test(document.getElementById('link')?.textContent));
    await check(page, 'work-online');
    await s.workers(['Yes', 'Yes']);

    // The asker is another person: their own browser profile.
    const person = await s.other();
    const asker = await person.newPage();
    asker.setDefaultTimeout(LIVE ? 120_000 : 10_000);
    const secret = payerSecret();
    if (secret) await asker.evaluateOnNewDocument((k) => { localStorage['stellarsage.testKey'] ??= JSON.stringify(k); }, secret);
    await asker.goto(`${s.url}/ask`);
    await enter(asker);
    if (!LIVE) { await s.fund(asker); await clickText(asker, 'Check again now'); }
    await askQuestion(asker, 'Is water wet?');

    await at(page, 'question');
    assert.match(await text(page), /Is water wet\?/);
    assert.match(await page.title(), /New question/);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H2'); // focus follows the question
    if (!LIVE) await check(page, 'work-question-buttons');
    // Keyboard only: Tab to the first choice, Enter.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await until(page, () => /You’ve been paid/.test(document.getElementById('view').innerText));
    assert.match(await text(page), LIVE ? /\+0\.0\d+ USDC/ : /\+0\.0666666 USDC/);
    assert.ok(await page.$('.outcome a[href*="stellar.expert"]'));
    await until(page, () => /You said: Yes/.test(document.getElementById('earnings').innerText));
    await check(page, 'work-paid');
    await at(asker, 'resolved');

    if (!LIVE) {
      await click(asker, '#again-btn');
      await askQuestion(asker, 'Name a primary colour', { choice: 'text' });
      await at(page, 'question');
      await check(page, 'work-question-text');
      await page.type('#answer', 'red');
      await page.keyboard.press('Enter');
      await until(page, () => /didn’t match/.test(document.getElementById('view').innerText)); // the two others both said "Yes"
    }
    await person.close();
  }, { quorumTimeoutMs: 20000 });

  scenario('work: a newer tab takes over and the older one stays offline', {}, async (s) => {
    const first = await s.page('/work', { secret: workerSecret(0) });
    await enter(first);
    await click(first, '#online-btn');
    await until(first, () => /You’re online/.test(document.getElementById('link')?.textContent));
    const second = await s.page('/work');
    await at(second, 'signin'); // the wallet is remembered, the session belongs to one tab
    await click(second, '#signin-btn');
    await click(second, '#online-btn');
    await at(first, 'offline');
    assert.match(await text(first), /another tab or on another device/);
    await check(first, 'work-replaced');
    await new Promise((r) => { setTimeout(r, 2500); }); // longer than the first reconnect delay
    assert.equal(await stateOf(first), 'offline');
    assert.match(await text(second, '#link'), /You’re online/);
  });

  scenario('work: reconnects after a dropped stream and still gets the question', stubOnly, async (s) => {
    const page = await s.page('/work');
    await enter(page);
    await click(page, '#online-btn');
    await until(page, () => /You’re online/.test(document.getElementById('link')?.textContent));
    s.stub.dropStreams();
    await until(page, () => /Connecting/.test(document.getElementById('link')?.textContent));
    await until(page, () => /You’re online/.test(document.getElementById('link')?.textContent));
  });

  scenario('work: a trustline that cannot receive USDC shows the reason and a way to check again', stubOnly, async (s) => {
    const page = await s.page('/work');
    await enter(page);
    const address = await page.evaluate(() => JSON.parse(localStorage['stellarsage.wallet']).address);
    s.stub.setUnusable(address, 'your USDC trustline is full: raise its limit');
    await click(page, '#online-btn');
    await at(page, 'unusable');
    assert.match(await text(page), /Your USDC trustline is full/);
    await check(page, 'work-unusable');
    s.stub.setUnusable(address, null);
    await click(page, '#recheck-btn');
    await at(page, 'offline');
    await click(page, '#online-btn');
    await until(page, () => /You’re online/.test(document.getElementById('link')?.textContent));
  });

  scenario('wallet: the picker opens, and a remembered wallet that is gone leads back to connect', {}, async (s) => {
    const page = await s.page('/work');
    await click(page, '#connect-btn');
    await until(page, () => ['Albedo', 'xBull', 'LOBSTR'].every((n) => document.body.innerText.toLowerCase().includes(n.toLowerCase())), { timeout: 20_000 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/wallet-picker-1280.png` });
    await page.evaluate(() => { localStorage['stellarsage.wallet'] = JSON.stringify({ id: 'xbull-gone', name: 'Gone', address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }); });
    await page.reload();
    await at(page, 'signin');
    await click(page, '#signin-btn');
    await at(page, 'connect');
    assert.match(await text(page), /can’t find your wallet/);
  });

  scenario('account: export the test key, sign out, landing and about pages', {}, async (s) => {
    const page = await s.page('/work', { secret: workerSecret(0) });
    await enter(page);
    const address = await page.evaluate(() => JSON.parse(localStorage['stellarsage.wallet']).address);
    await page.reload();
    await at(page, 'offline'); // wallet and session both survive a reload
    await click(page, '.account');
    await click(page, '#show-key');
    assert.match(await page.$eval('.test-key input', (i) => i.value), /^S[A-Z2-7]{55}$/);
    await check(page, 'account-panel');
    await click(page, '#sign-out');
    await at(page, 'connect');
    assert.equal(await page.evaluate(() => localStorage['stellarsage.wallet'] ?? sessionStorage['stellarsage.session'] ?? null), null);
    await click(page, '#test-wallet-btn');
    await at(page, 'signin');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage['stellarsage.wallet']).address), address); // same test wallet again

    await page.goto(`${s.url}/about`);
    await page.waitForSelector('#contract-link a[href*="/contract/C"]');
    await check(page, 'about');
    await page.goto(`${s.url}/`);
    await check(page, 'landing');
    await page.setViewport({ width: 375, height: 740 });
    await click(page, '#menu-btn');
    assert.ok(await page.$('#menu:not([hidden]) a[href="/ask"]'));
    assert.deepEqual(await page.$$eval('main a.btn', (as) => as.map((a) => a.getAttribute('href')).filter((h) => h.startsWith('/'))), ['/ask', '/ask', '/work', '/ask']);
  });
});
