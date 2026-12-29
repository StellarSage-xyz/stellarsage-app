// Builds DOM nodes. Strings always become text nodes, so server and user text can never turn into HTML.
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return node;
}

export const extLink = (href, text, cls = 'link') => h('a', { href, class: cls, target: '_blank', rel: 'noopener noreferrer' }, text, h('span', { class: 'sr-only' }, ' (opens in a new tab)'));

const announcer = () => document.getElementById('announce');
export function announce(text) {
  const el = announcer();
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 50); // so repeating the same text is announced again
}

// Swaps the main panel. Focus moves to the new heading so keyboard and screen-reader users follow along.
let painted = false;
export function show(name, ...nodes) {
  const view = document.getElementById('view');
  view.dataset.state = name;
  view.replaceChildren(...nodes.flat().filter(Boolean));
  view.removeAttribute('aria-busy');
  const heading = view.querySelector('h1, h2');
  if (heading) heading.tabIndex = -1;
  if (painted) heading?.focus({ preventScroll: true });
  if (painted && view.getBoundingClientRect().top < 0) view.scrollIntoView({ block: 'start' });
  if (name !== 'loading') painted = true;
}

export const notice = (kind, ...children) => h('p', { class: `notice ${kind}`, role: kind === 'err' ? 'alert' : null }, ...children);

export const primary = (label, onclick, props = {}) => h('button', { type: 'button', class: 'cta', onclick, ...props }, label);
export const secondary = (label, onclick, props = {}) => h('button', { type: 'button', class: 'quiet', onclick, ...props }, label);

// Removes only what run() added; a form's own message line stays.
export const clearFailure = (box) => box?.querySelector(':scope > [data-failure]')?.remove();

// Runs an async action from a button: blocks double clicks, shows progress, reports failure next to the button.
export async function run(btn, busyLabel, action, onError) {
  if (btn.getAttribute('aria-disabled') === 'true') return;
  const label = [...btn.childNodes];
  clearFailure(btn.parentElement);
  const say = (text) => btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
  btn.setAttribute('aria-disabled', 'true');
  say(busyLabel);
  announce(busyLabel);
  try {
    await action(say);
  } catch (e) {
    if (onError?.(e)) return;
    const failure = notice('err', friendly(e));
    failure.dataset.failure = '';
    btn.before(failure);
  } finally {
    btn.removeAttribute('aria-disabled');
    btn.replaceChildren(...label);
  }
}

const LIMITS = {
  too_many_unpaid: 'You have several questions you haven’t paid for yet. They expire after a few minutes. Please try again then.',
  fee_cap: 'We’ve paid all the network fees we can for today, so we can’t send your payment. Please try again tomorrow.',
  onboarding_cap: 'We’ve set up as many free accounts as we can today. Please try again tomorrow, or use a wallet that already holds USDC.',
};

export function friendly(e) {
  const text = e?.message || (typeof e === 'string' ? e : '');
  if (e?.code === 'offline') return 'We can’t reach StellarSage right now. Check your connection and try again.';
  if (LIMITS[e?.code]) return LIMITS[e.code];
  if (e?.status === 429) return 'Too many requests. Please wait a minute and try again.';
  if (e?.code === 'network_unavailable') return 'The Stellar network isn’t answering right now. Please try again in a moment.';
  if (e?.status >= 500) return 'Something went wrong on our side. Please try again in a moment.';
  if (!e?.status && /reject|declin|denied|cancel|closed/i.test(text)) return 'You cancelled in your wallet. Nothing happened.';
  return text || 'Something went wrong. Please try again.';
}

export async function copy(text, btn) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
    announce('Copied');
  } catch {
    btn.textContent = 'Select the text and copy it';
  }
  setTimeout(() => { btn.textContent = label; }, 2000);
}
