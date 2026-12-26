// Notes admin. All GitHub access happens on the server; this page never sees a token.
// Everything user-visible is set with textContent, and the preview uses the same renderer as the published notes.
import { render, renderBody, inline } from '/scripts/markdown.mjs';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(kid));
  return e;
};
const ACTIONS_URL = 'https://github.com/KayzR1/website/actions';
const VERIFY_MS = Number(sessionStorage.getItem('admin:verifyMs')) || 5 * 60 * 1000; // test hook, harmless
const POLL_MS = Number(sessionStorage.getItem('admin:pollMs')) || 4000;
const RESCUE = 'admin:rescue';
const main = $('#app'), statusBox = $('#status');
let ed = null;       // the open note: { kind: new|draft|note, slug, sha, f: fields, orig: snapshot, slugTouched }
let ended = false;   // session ended
let busy = false;

/* ---------- messages ---------- */
function notice(kind, ...kids) {
  const el = h('div', { class: `notice ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, ...kids, h('button', { class: 'linklike x', type: 'button', 'aria-label': 'Dismiss', onclick: () => el.remove() }, 'Dismiss'));
  statusBox.prepend(el);
  return el;
}
const clearNotices = () => statusBox.querySelectorAll('.notice:not(.keep)').forEach((n) => n.remove());

function confirmBox(text, okLabel) {
  return new Promise((resolve) => {
    const d = $('#dialog');
    $('#dialog-text').textContent = text;
    $('#dialog-ok').textContent = okLabel;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
    d.showModal();
  });
}

/* ---------- API: one request at a time (across tabs too), so token refreshes never race ---------- */
class ApiErr extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
async function once(path, opts) {
  try {
    const r = await fetch(path, opts);
    let data = {}; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
  } catch { return { status: 0, data: { error: 'network', message: 'No connection to the server.' } }; }
}
async function request(path, body) {
  const opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin': '1' }, body: JSON.stringify(body) } : {};
  const run = async () => {
    let r;
    for (let i = 0; i < 3; i++) { // a sibling request may have just rotated the cookie: retry before giving up
      r = await once(path, opts);
      if (!(r.status === 401 && r.data.error === 'refresh_failed')) break;
      await sleep(i ? 1200 : 400);
    }
    return r;
  };
  const r = await (navigator.locks ? navigator.locks.request('admin-api', run) : run());
  if (r.status >= 200 && r.status < 300) return r.data;
  if (r.status === 401) sessionEnded();
  throw new ApiErr(r.status, r.data.error || 'error', r.data.message || 'Request failed.');
}

/* ---------- session end: keep the text ---------- */
const hasContent = () => ed && (ed.f.title.trim() || ed.f.body.trim());
function saveRescue() {
  if (!hasContent()) return;
  try { sessionStorage.setItem(RESCUE, JSON.stringify({ kind: ed.kind, slug: ed.slug, sha: ed.sha, f: ed.f, orig: ed.orig, slugTouched: ed.slugTouched })); } catch { /* storage full or blocked */ }
}
const clearRescue = () => { try { sessionStorage.removeItem(RESCUE); } catch { /* ignore */ } };
function sessionEnded() {
  if (ended) return;
  ended = true;
  saveRescue();
  notice('err keep', hasContent() ? 'Your session ended. Your text is still on this screen and saved in this tab.' : 'Your session ended.',
    h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in again'));
  document.querySelectorAll('.actions button').forEach((b) => { b.disabled = true; });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && isDirty()) saveRescue(); }); // phones discard background tabs

/* ---------- unsaved text ---------- */
const snap = (f) => JSON.stringify([f.title, f.date, f.monthOnly, f.body]);
const isDirty = () => !!ed && (snap(ed.f) !== ed.orig || (ed.kind === 'new' && ed.slugTouched));
window.addEventListener('beforeunload', (e) => { if (isDirty() && !ended) { e.preventDefault(); e.returnValue = ''; } });
async function leaveEditor() {
  if (isDirty() && !(await confirmBox('You have unsaved changes. Leave and lose them?', 'Discard changes'))) return false;
  clearRescue(); ed = null; return true;
}

/* ---------- helpers ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pretty = (d) => { const [y, m, x] = d.split('-'); return x ? `${MONTHS[+m - 1]} ${+x}, ${y}` : `${MONTHS[+m - 1]} ${y}`; };
const fromFields = (f) => ({ title: f.title, date: f.monthOnly ? f.date.slice(0, 7) : f.date, body: f.body });

/* ---------- list ---------- */
async function showList() {
  ed = null; clearRescue();
  main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
  let d;
  try { d = await request('/api/notes?op=list'); } catch (e) { return showFail(e); }
  const section = (label, rows, kind) => [
    h('h2', {}, label),
    rows.length ? h('ul', { class: 'items' }, rows.map((n) => h('li', {}, h('button', { class: 'item', type: 'button', onclick: () => openExisting(kind, n.slug) },
      h('span', { class: 'meta' }, n.date ? pretty(n.date) : 'Unreadable'), h('span', { class: 't' }, n.title))))) : h('p', { class: 'empty' }, kind === 'note' ? 'Nothing published yet.' : 'No drafts.'),
  ];
  main.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Notes'), h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: showList }, 'Refresh'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => startEditor({ kind: 'new', title: '', date: today(), body: '' }) }, 'New note'))),
    ...section('Published', d.notes, 'note'), ...section('Drafts', d.drafts, 'draft'));
}
function showFail(e) {
  main.replaceChildren(h('h1', {}, 'Could not load'), h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: showList }, 'Try again'));
}
async function openExisting(kind, slug) {
  try { const { note } = await request(`/api/notes?op=get&kind=${encodeURIComponent(kind)}&slug=${encodeURIComponent(slug)}`); startEditor(note); }
  catch (e) {
    if (e.code === 'unreadable') { notice('err', e.message, h('button', { class: 'btn danger', type: 'button', onclick: () => removeBroken(kind, slug) }, 'Delete it')); } else if (!ended) notice('err', e.message);
  }
}
async function removeBroken(kind, slug) {
  const list = await request('/api/notes?op=list').catch(() => null); if (!list) return;
  const row = (kind === 'note' ? list.notes : list.drafts).find((n) => n.slug === slug); if (!row) return;
  if (!(await confirmBox(`Delete the unreadable ${kind} "${slug}"? This cannot be undone here.`, 'Delete'))) return;
  try { await request('/api/notes', { action: 'delete', kind, slug, sha: row.sha }); clearNotices(); showList(); } catch (e) { notice('err', e.message); }
}

/* ---------- editor ---------- */
function startEditor(n, restored) {
  if (restored) { ed = { kind: n.kind, slug: n.slug, sha: n.sha, f: n.f, orig: n.orig, slugTouched: n.slugTouched }; }
  else {
    const f = { title: n.title, date: n.date.length === 7 ? n.date + '-01' : n.date, monthOnly: n.date.length === 7, body: n.body };
    ed = { kind: n.kind, slug: n.slug || '', sha: n.sha, f, orig: snap(f), slugTouched: false };
  }
  drawEditor();
}

function drawEditor() {
  const f = ed.f;
  const title = h('input', { type: 'text', id: 'f-title', value: f.title, maxlength: 120, autocomplete: 'off', oninput: () => { f.title = title.value; if (ed.kind === 'new' && !ed.slugTouched) { ed.slug = slugify(f.title); slug.value = ed.slug; } changed(); } });
  const date = h('input', { type: 'date', id: 'f-date', value: f.date, required: true, oninput: () => { f.date = date.value; changed(); } });
  const month = h('input', { type: 'checkbox', id: 'f-month', checked: f.monthOnly, onchange: () => { f.monthOnly = month.checked; changed(); } });
  const slug = h('input', { type: 'text', id: 'f-slug', value: ed.slug, maxlength: 60, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', oninput: () => { ed.slug = slug.value; ed.slugTouched = true; changed(); } });
  const body = h('textarea', { id: 'f-body', spellcheck: 'true', oninput: () => { f.body = body.value; changed(); } });
  body.value = f.body;
  const prev = h('div', { class: 'pane pane-preview note-page', id: 'preview' });
  const btn = (label, cls, fn) => h('button', { type: 'button', class: `btn ${cls || ''}`, onclick: fn }, label);
  const tabEdit = h('button', { type: 'button', id: 'tab-edit', role: 'tab', 'aria-selected': 'true', onclick: () => tab('edit') }, 'Edit');
  const tabPrev = h('button', { type: 'button', id: 'tab-preview', role: 'tab', 'aria-selected': 'false', onclick: () => tab('preview') }, 'Preview');
  const wrap = h('div', { class: 'editor', 'data-tab': 'edit' },
    h('div', { class: 'bar' }, h('button', { class: 'linklike', type: 'button', onclick: async () => { if (await leaveEditor()) showList(); } }, '← All notes'),
      h('span', { class: 'meta', id: 'state' })),
    h('div', { class: 'fields' },
      h('div', {}, h('label', { for: 'f-title' }, 'Title'), title),
      h('div', { class: 'two' }, h('div', {}, h('label', { for: 'f-date' }, 'Date'), date), h('label', { class: 'check', for: 'f-month' }, month, 'Month only')),
      ed.kind === 'new'
        ? h('div', {}, h('label', { for: 'f-slug' }, 'Address (cannot change after saving)'), slug, h('div', { class: 'slug', id: 'slug-hint' }))
        : h('div', { class: 'slug' }, `/notes/${ed.slug}.html`)),
    h('div', { class: 'tabs', role: 'tablist' }, tabEdit, tabPrev),
    h('div', { class: 'panes' }, h('div', { class: 'pane pane-edit' }, h('label', { for: 'f-body' }, 'Markdown'), body), prev),
    h('div', { class: 'actions' },
      ed.kind !== 'note' && btn('Save draft', '', saveDraft),
      btn(ed.kind === 'note' ? 'Publish changes' : 'Publish', 'primary', publish),
      h('span', { class: 'spacer' }),
      ed.kind === 'note' && btn('Unpublish', '', unpublish),
      ed.kind !== 'new' && btn('Delete', 'danger', remove)));
  main.replaceChildren(wrap);
  function tab(t) { wrap.dataset.tab = t; tabEdit.setAttribute('aria-selected', t === 'edit'); tabPrev.setAttribute('aria-selected', t === 'preview'); }
  function changed() {
    prev.replaceChildren(h('div', { class: 'meta' }, f.date ? pretty(f.monthOnly ? f.date.slice(0, 7) : f.date) : ''), h('h1', { class: 'note-title' }, f.title || 'Untitled'));
    const box = h('div'); box.innerHTML = render(f.body).join('\n'); // markup comes from the escaping renderer
    box.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; }); // a click must not leave the editor
    prev.append(box);
    const st = $('#state'); if (st) st.textContent = ed.kind === 'new' ? 'New note' : ed.kind === 'draft' ? 'Draft' : 'Published';
    const hint = $('#slug-hint'); if (hint) hint.textContent = `/notes/${ed.slug || '…'}.html`;
    if (st && isDirty()) st.textContent += ' · unsaved changes';
  }
  changed();
  title.focus({ preventScroll: true });
}

function payload(extra) {
  const v = fromFields(ed.f);
  return { slug: ed.slug, title: v.title, date: v.date, body: v.body, ...extra };
}
async function act(fn) {
  if (busy || ended) return;
  busy = true; document.querySelectorAll('.actions button').forEach((b) => { b.disabled = true; });
  try { await fn(); } catch (e) { fail(e); } finally { busy = false; if (!ended) document.querySelectorAll('.actions button').forEach((b) => { b.disabled = false; }); }
}
function fail(e) {
  if (!(e instanceof ApiErr) || ended) { if (!ended) notice('err', 'Something went wrong. Your text is still here.'); return; }
  if (e.code === 'conflict') {
    notice('warn keep', 'This file changed on GitHub since you opened it. Nothing was overwritten, and your text is still here.',
      h('button', { class: 'btn', type: 'button', onclick: async (ev) => { if (await confirmBox('Load the latest version from GitHub? Your text in the editor will be replaced.', 'Load latest')) { ev.target.closest('.notice').remove(); clearRescue(); ed.kind === 'new' ? showList() : openExisting(ed.kind, ed.slug); } } }, 'Load latest version'));
    return;
  }
  notice('err', e.message || 'Request failed.');
}
function adopt(saved) { // the server's normalised copy becomes the baseline
  ed.kind = saved.kind; ed.slug = saved.slug; ed.sha = saved.sha;
  ed.f.title = saved.title; ed.f.body = saved.body; ed.f.date = saved.date.length === 7 ? saved.date + '-01' : saved.date; ed.f.monthOnly = saved.date.length === 7;
  ed.orig = snap(ed.f); ed.slugTouched = false; clearRescue();
}

const saveDraft = () => act(async () => {
  clearNotices();
  const r = await request('/api/notes', payload({ action: 'save', sha: ed.kind === 'draft' ? ed.sha : undefined }));
  adopt(r.saved); drawEditor(); notice('ok', 'Draft saved.');
});
const publish = () => act(async () => {
  clearNotices();
  const from = ed.kind;
  const r = await request('/api/notes', payload({ action: 'publish', from, sha: ed.sha }));
  adopt(r.saved); drawEditor();
  if (r.warning) notice('warn', r.warning);
  track({ mode: 'live', slug: r.saved.slug, title: r.saved.title, date: r.saved.date, body: r.saved.body, verb: from === 'note' ? 'Updated' : 'Published' });
});
const unpublish = () => act(async () => {
  const msg = `Unpublish "${ed.f.title}"?\n\nThe page, its list entry and its sitemap entry are removed from the site, and the note becomes a draft.\n\nOld versions stay in the website repository's public Git history, so anyone can still read them there.` + (isDirty() ? '\n\nUnsaved changes in the editor will be discarded.' : '');
  if (!(await confirmBox(msg, 'Unpublish'))) return;
  const slug = ed.slug; const title = ed.f.title;
  await request('/api/notes', { action: 'unpublish', slug, sha: ed.sha });
  clearNotices(); ed.orig = snap(ed.f); // leaving on purpose
  await openExisting('draft', slug);
  track({ mode: 'gone', slug, title, verb: 'Unpublished' });
});
const remove = () => act(async () => {
  const live = ed.kind === 'note';
  const msg = `Delete "${ed.f.title}"? This cannot be undone here.` + (live ? '\n\nIt will also be removed from the live site. Old versions stay in the website repository\'s public Git history.' : '');
  if (!(await confirmBox(msg, 'Delete'))) return;
  const { slug, kind } = ed; const title = ed.f.title;
  await request('/api/notes', { action: 'delete', kind, slug, sha: ed.sha });
  ed.orig = snap(ed.f); clearRescue(); ed = null; await showList();
  notice('ok', `Deleted "${title}".`);
  if (live) track({ mode: 'gone', slug, title, verb: 'Deleted' });
});

/* ---------- is it really live? ---------- */
async function fetchText(url) {
  try { const r = await fetch(`${url}?_=${Date.now()}`, { cache: 'no-store' }); return { status: r.status, text: r.ok ? await r.text() : '' }; } catch { return { status: 0, text: '' }; }
}
async function isLive(j) {
  const [page, list] = [await fetchText(`/notes/${j.slug}.html`), await fetchText('/notes.html')];
  const linked = list.text.includes(`href="/notes/${j.slug}.html"`);
  if (j.mode === 'gone') return page.status === 404 && list.status === 200 && !linked;
  // the page must hold THIS version: same rendering as the build, not just "the URL loads"
  return page.status === 200 && linked
    && page.text.includes(`<h1 class="note-title">${inline(j.title)}</h1>`)
    && page.text.includes(`datetime="${j.date}"`)
    && page.text.includes(renderBody(j.body));
}
function track(j) {
  const link = `/notes/${j.slug}.html`;
  const el = notice('info keep', `${j.verb}. Waiting for the site to rebuild…`);
  const set = (cls, ...kids) => { el.className = `notice ${cls} keep`; el.replaceChildren(...kids.flat(), h('button', { class: 'linklike x', type: 'button', onclick: () => el.remove() }, 'Dismiss')); };
  (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < VERIFY_MS) {
      if (await isLive(j)) {
        return set('ok', j.mode === 'live' ? [`${j.verb} and live: `, h('a', { href: link, target: '_blank', rel: 'noopener' }, link)] : [`${j.verb}. The page, list entry and sitemap entry are gone from the site.`]);
      }
      await sleep(POLL_MS);
    }
    set('err', `Not live after ${VERIFY_MS >= 60000 ? `${Math.round(VERIFY_MS / 60000)} minutes` : `${Math.round(VERIFY_MS / 1000)} seconds`}. The build may have failed or still be queued. `, h('a', { href: ACTIONS_URL, target: '_blank', rel: 'noopener' }, 'Check the Actions page'), '.');
  })();
}

/* ---------- sign out ---------- */
$('#signout').addEventListener('click', async () => {
  if (isDirty() && !ended && !(await confirmBox('You have unsaved changes. Sign out and lose them?', 'Sign out'))) return;
  let revoked = false;
  try { revoked = (await request('/api/auth/logout', {})).revoked; } catch { /* cookie is cleared server side when reachable */ }
  ed = null; ended = true; clearRescue(); clearNotices();
  $('#who').textContent = '';
  main.replaceChildren(h('h1', {}, 'Signed out'),
    h('p', { class: 'lead' }, revoked ? 'The GitHub token was revoked and this browser was signed out.' : 'This browser was signed out, but GitHub did not confirm the revoke. You can remove the app at github.com/settings/apps/authorizations.'),
    h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in'));
});

/* ---------- start ---------- */
(async function boot() {
  try {
    const me = await request('/api/notes?op=me');
    $('#who').textContent = me.user.login;
  } catch { main.replaceChildren(h('h1', {}, 'Signed out'), h('p', { class: 'lead' }, 'Your session ended.'), h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in')); return; }
  let rescue = null;
  try { rescue = JSON.parse(sessionStorage.getItem(RESCUE) || 'null'); } catch { /* ignore */ }
  if (rescue && rescue.f) {
    clearRescue(); // restored below, and the editor now guards it
    startEditor(rescue, true);
    notice('warn', 'Your unsaved text from before was restored. Save or publish it to keep it.');
  } else showList();
})();
