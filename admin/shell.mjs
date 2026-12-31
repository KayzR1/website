// The frame around every screen: a left sidebar from 900px wide (its search box opens the Cmd/Ctrl+K search), a bottom bar (Today, Pipeline, Search) below that, and the Menu screen on a phone.
const SVGNS = 'http://www.w3.org/2000/svg';
const icon = (...paths) => { // a 24px line icon; shapes are given as [tag, attributes]
  const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ico');
  for (const [tag, attrs] of paths) { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); s.append(e); }
  return s;
};
const ICONS = {
  today: () => icon(['circle', { cx: 12, cy: 12, r: 4 }], ['path', { d: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4' }]),
  pipeline: () => icon(['path', { d: 'M5 7h14M5 12h14M5 17h9' }]),
  search: () => icon(['circle', { cx: 11, cy: 11, r: 6 }], ['path', { d: 'm16 16 4.5 4.5' }]),
  new: () => icon(['path', { d: 'M4 13 6 6h12l2 7v5H4zM4 13h5l1 2h4l1-2h5' }]), // an inbox tray
};
// Where each screen sits in the frame: the bottom-bar tab that is lit, and whether a phone shows "Menu" above it to get back.
const TAB_OF = { today: 'today', menu: 'today', new: 'new', pipeline: 'pipeline', search: 'search' };
const FROM_MENU = ['notes', 'projects', 'home', 'posts', 'log', 'notifications'];

export function createShell({ h, go, signOut, openSearch }) {
  const side = document.getElementById('side'), tabbar = document.getElementById('tabbar'), back = document.getElementById('backbar');
  const marked = []; // [element, screen] pairs that light up with the current screen
  const item = (cls, screen, label, ...extra) => { const b = h('button', { type: 'button', class: cls, 'data-screen': screen, onclick: () => go(screen) }, label, ...extra); marked.push([b, screen]); return b; };

  // ---- sidebar (900px and wider)
  const hint = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K';
  const q = h('button', { type: 'button', id: 'side-search', class: 'side-search-btn', 'aria-keyshortcuts': 'Meta+K Control+K', onclick: () => openSearch() }, h('span', {}, 'Search or ask'), h('kbd', { 'aria-hidden': 'true' }, hint));
  const who = h('span', { class: 'meta side-who', id: 'who' });
  const group = (title, ...rows) => h('div', { class: 'side-group' }, title ? h('p', { class: 'side-title' }, title) : null, ...rows);
  side.replaceChildren(
    h('button', { type: 'button', class: 'side-name', onclick: () => go('today') }, 'Cortex'),
    h('div', { class: 'side-search' }, q),
    group('', item('side-item', 'today', 'Today'), item('side-item', 'pipeline', 'Pipeline'), item('side-item', 'new', 'New', h('span', { class: 'nbadge', hidden: true, 'data-new-badge': '' })), item('side-item', 'search', 'Ask and map'), item('side-item', 'log', 'Log')), // Search is the screen with Ask, All log entries and the Map
    group('Website', item('side-item', 'notes', 'Notes'), item('side-item', 'projects', 'Projects'), item('side-item', 'posts', 'Posts'), item('side-item', 'home', 'Home page text')),
    h('div', { class: 'side-foot' }, who, item('side-item', 'notifications', 'Notifications'), h('button', { type: 'button', class: 'side-item', id: 'signout', onclick: signOut }, 'Sign out')));

  // ---- bottom bar (below 900px)
  for (const [screen, label] of [['today', 'Today'], ['pipeline', 'Pipeline'], ['new', 'New'], ['search', 'Search']]) tabbar.append(item('tab', screen, h('span', { class: 'tab-ico' }, ICONS[screen](), screen === 'new' ? h('span', { class: 'nbadge', hidden: true, 'data-new-badge': '' }) : null), h('span', { class: 'tab-label' }, label)));
  // how many finds are waiting, shown on the New tab and the sidebar entry (Today and the New screen report it)
  window.addEventListener('cortex:new-count', (ev) => { const k = Number(ev.detail) || 0; for (const b of document.querySelectorAll('[data-new-badge]')) { b.textContent = k > 99 ? '99+' : String(k); b.hidden = !k; } });

  // ---- keyboard: the bar gets out of the way while a phone's keyboard is up (the screen got much shorter while a text box has the cursor)
  const coarse = window.matchMedia('(pointer: coarse)'), vv = window.visualViewport, cls = document.body.classList;
  const typing = (el) => !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file|range|color|image|reset)$/.test(el.type)));
  const height = () => (vv ? vv.height : window.innerHeight);
  let full = Math.max(window.innerHeight, height()); // the screen's height without a keyboard
  const keyboard = () => { if (!typing(document.activeElement)) full = Math.max(window.innerHeight, height()); cls.toggle('kb', coarse.matches && typing(document.activeElement) && full - height() > 150); };
  document.addEventListener('focusin', keyboard); document.addEventListener('focusout', () => setTimeout(keyboard, 60)); window.addEventListener('resize', keyboard); if (vv) vv.addEventListener('resize', keyboard);

  return {
    // Lights the current screen in the sidebar and the bottom bar, and shows the way back to Menu on a phone.
    mark(screen) {
      for (const [el, s] of marked) { const on = el.classList.contains('tab') ? TAB_OF[screen] === s : s === screen; if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); }
      document.body.dataset.screen = screen;
      if (FROM_MENU.includes(screen)) { back.replaceChildren(h('button', { type: 'button', class: 'linklike', onclick: () => go('menu') }, '‹ Menu')); back.hidden = false; } else { back.replaceChildren(); back.hidden = true; }
    },
    who(login) { who.textContent = login; },
    out() { cls.add('out'); }, // signed out: no navigation to offer
  };
}

// The Menu screen (a phone's way to the website group, the full log, Notifications and Sign out).
export function menuScreen({ h, main, request, go, signOut, notifyState }) {
  let n = 0;
  const row = (screen, label, right) => h('li', {}, h('button', { type: 'button', class: 'm-row', onclick: () => go(screen) }, h('span', { class: 'm-name' }, label), right));
  return async function show() {
    const mine = ++n;
    const newRight = h('span', { class: 'm-right' }), postsRight = h('span', { class: 'm-right' }), notifyRight = h('span', { class: 'm-right' });
    main.replaceChildren(
      h('div', { class: 'screen-head' }, h('h1', {}, 'Menu'), h('button', { type: 'button', class: 'linklike done', onclick: () => go('today') }, 'Done')),
      h('h2', { class: 'm-title' }, 'Website'),
      h('ul', { class: 'm-list' }, row('notes', 'Notes'), row('projects', 'Projects'), row('posts', 'Posts', postsRight), row('home', 'Home page text')),
      h('h2', { class: 'm-title' }, 'Cortex'),
      h('ul', { class: 'm-list' }, row('new', 'New', newRight), row('log', 'Full log'), row('notifications', 'Notifications', notifyRight), h('li', {}, h('button', { type: 'button', class: 'm-row', onclick: signOut }, h('span', { class: 'm-name' }, 'Sign out')))));
    // the two small answers on the right arrive on their own; the menu never waits for them
    request('/api/projects?opps=1').then((d) => { if (mine === n && d.opps.count) newRight.textContent = `${d.opps.count} waiting`; }).catch(() => {});
    request('/api/posts').then((d) => { const k = d.candidates.filter((c) => c.status === 'new').length; if (mine === n && k) postsRight.textContent = `${k} waiting`; }).catch(() => {});
    notifyState().then((t) => { if (mine === n) notifyRight.textContent = t; }).catch(() => {});
  };
}
