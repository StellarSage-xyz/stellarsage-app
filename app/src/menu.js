// Header behaviour shared by every page.
const btn = document.getElementById('menu-btn');
const menu = document.getElementById('menu');
const setOpen = (open) => {
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
};
btn?.addEventListener('click', () => setOpen(menu.hidden));
menu?.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu && !menu.hidden) { setOpen(false); btn.focus(); } });

for (const a of document.querySelectorAll('nav a')) {
  if (a.getAttribute('href') === location.pathname.replace(/\.html$/, '')) a.setAttribute('aria-current', 'page');
}
