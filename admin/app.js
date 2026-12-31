// Cortex. All GitHub access happens on the server; this page never sees a token.
// Everything user-visible is set with textContent, and the preview uses the same renderer as the published notes.
import { render, renderBody, inline, IMAGE_SRC } from '/scripts/markdown.mjs';
import { scrub } from '/scripts/image-scrub.mjs';
import { createAutosaver } from '/admin/autosave.mjs';
import { createPipeline } from '/admin/pipeline.mjs';
import { createNotify } from '/admin/notify.mjs';
import { createShell, menuScreen, postsWaiting } from '/admin/shell.mjs';
import { createToday } from '/admin/today.mjs';
import { createTodayBrain } from '/admin/today-brain.mjs';
import { createNew } from '/admin/new.mjs';
import { createSearch } from '/admin/search.mjs';
import { slugify, ideaDraft } from '/admin/idea.mjs';
import { projectItem } from '/scripts/projects-html.mjs';
import { homeCopy } from '/scripts/home-html.mjs';
import { linkedinText } from '/scripts/linkedin.mjs';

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
const AWAY_MS = Number(sessionStorage.getItem('admin:awayMs')) || 5 * 60 * 1000; // test hook, harmless
const VERIFY_MS = Number(sessionStorage.getItem('admin:verifyMs')) || 5 * 60 * 1000; // test hook, harmless
const POLL_MS = Number(sessionStorage.getItem('admin:pollMs')) || 4000;
const RESCUE = 'admin:rescue', RESCUE_PJ = 'admin:rescue-projects', RESCUE_HOME = 'admin:rescue-home', RESCUE_LOG = 'admin:rescue-log', RESCUE_POSTS = 'admin:rescue-posts', RESCUE_TODAY = 'admin:rescue-today'; // RESCUE (the open note) lives in localStorage so a closed or discarded tab keeps it
const LOCAL_MS = Number(sessionStorage.getItem('admin:localAutosaveMs')) || 1500, SERVER_MS = Number(sessionStorage.getItem('admin:serverAutosaveMs')) || 60000; // test hooks, harmless
const main = $('#app'), statusBox = $('#status');
let ed = null;       // the open note: { kind: new|draft|note, slug, sha, f: fields, orig: snapshot, slugTouched }
let ended = false;   // session ended
let busy = false;
let auto = null;     // the autosaver of the open editor
let autoRun = null;  // the drafts-repo autosave in flight, if any
let refreshButtons = () => {}; // the open tab's way to re-apply which of its buttons are enabled once an action ends
let home = null;    // the open Home tab: { limits, site: { sha, list, orig }, readme: { sha, text, orig } or { problem } }
let posts = null;   // the open Posts tab: { limits, sha, review, candidates, drafts: { id: unsaved answer, 'text:id': unsaved post, 'comment:id': unsaved first comment } }
let log = null;     // the open Full log screen: { types, limits, today, months, month, sha, entries, edit: id being edited, draft: { text, date } }
let pj = null;      // the open projects tab: { sha, origin, list: working copy, orig: snapshot, open: Set of expanded slugs }

/* ---------- phones: the page scrolls, not the text boxes ---------- */
const phone = window.matchMedia('(max-width: 720px)');
function fitText() {
  for (const t of main.querySelectorAll('textarea')) { t.style.height = ''; if (phone.matches && t.offsetParent !== null) t.style.height = `${t.scrollHeight + 2}px`; }
}
const queueFit = () => requestAnimationFrame(fitText);
main.addEventListener('input', queueFit); main.addEventListener('toggle', queueFit, true); phone.addEventListener('change', fitText);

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
class ApiErr extends Error { constructor(status, code, message, data) { super(message); this.status = status; this.code = code; this.data = data; } }
async function once(path, opts) {
  try {
    const r = await fetch(path, opts);
    let data = {}; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
  } catch { return { status: 0, data: { error: 'network', message: 'No connection to the server.' } }; }
}
async function request(path, body, picture) {
  const opts = picture ? { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Admin': '1' }, body: picture }
    : body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin': '1' }, body: JSON.stringify(body) } : {};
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
  throw new ApiErr(r.status, r.data.error || 'error', r.data.message || 'Request failed.', r.data);
}

/* ---------- session end: keep the text ---------- */
const hasContent = () => ed && (ed.f.title.trim() || ed.f.body.trim());
const edDirty = () => !!ed && (snap(ed.f) !== ed.orig || (ed.kind === 'new' && ed.slugTouched));
function saveEdRescue() {
  if (!ed) return;
  if (!edDirty() || !hasContent()) return clearRescue();
  try { localStorage.setItem(RESCUE, JSON.stringify({ space: ed.space, kind: ed.kind, slug: ed.slug, sha: ed.sha, f: ed.f, orig: ed.orig, slugTouched: ed.slugTouched })); } catch { /* storage full or blocked */ }
}
function savePostsRescue() { try { if (postsDirty()) sessionStorage.setItem(RESCUE_POSTS, JSON.stringify(posts.drafts)); } catch { /* storage full or blocked */ } }
function saveTodayRescue() { try { if (todayScreen.dirty()) sessionStorage.setItem(RESCUE_TODAY, JSON.stringify(todayScreen.draft())); } catch { /* storage full or blocked */ } }
function saveLogRescue() { try { if (logDirty()) sessionStorage.setItem(RESCUE_LOG, JSON.stringify(log.draft)); } catch { /* storage full or blocked */ } }
function saveHomeRescue() { try { if (homeDirty()) sessionStorage.setItem(RESCUE_HOME, JSON.stringify({ site: home.site, readme: home.readme })); } catch { /* storage full or blocked */ } }
function savePjRescue() { try { if (pjDirty()) sessionStorage.setItem(RESCUE_PJ, JSON.stringify({ sha: pj.sha, list: pj.list })); } catch { /* storage full or blocked */ } }
const clearRescue = () => { try { localStorage.removeItem(RESCUE); } catch { /* ignore */ } };
const clearRescuePosts = () => { try { sessionStorage.removeItem(RESCUE_POSTS); } catch { /* ignore */ } };
const clearRescueToday = () => { try { sessionStorage.removeItem(RESCUE_TODAY); } catch { /* ignore */ } };
const clearRescueLog = () => { try { sessionStorage.removeItem(RESCUE_LOG); } catch { /* ignore */ } };
const clearRescueHome = () => { try { sessionStorage.removeItem(RESCUE_HOME); } catch { /* ignore */ } };
const clearRescuePj = () => { try { sessionStorage.removeItem(RESCUE_PJ); } catch { /* ignore */ } };
function sessionEnded() {
  if (ended) return;
  ended = true;
  auto?.flushLocal(); savePjRescue(); saveHomeRescue(); saveLogRescue(); saveTodayRescue(); savePostsRescue();
  notice('err keep', hasContent() || pjDirty() || homeDirty() || logDirty() || todayScreen.dirty() || postsDirty() ? 'Your session ended. Your text is still on this screen and saved in this tab.' : 'Your session ended.',
    h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in again'));
  document.querySelectorAll('.actions button').forEach((b) => { b.disabled = true; });
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); auto?.flushLocal(); savePjRescue(); saveHomeRescue(); saveLogRescue(); saveTodayRescue(); savePostsRescue(); return; } // phones discard background tabs
  if (!ended && hiddenAt && Date.now() - hiddenAt > AWAY_MS) request('/api/notes?op=me').then(reloadCurrent, () => {}); // an app left open for hours: notice a finished session now, not on the next tap, and show fresh data when the session is fine
});

/* ---------- unsaved text ---------- */
const snap = (f) => JSON.stringify([f.title, f.date, f.monthOnly, f.body]);
const pjSnap = (list) => JSON.stringify(list);
const pjDirty = () => !!pj && pjSnap(pj.list) !== pj.orig;
const logDirty = () => !!log && log.draft.text.trim() !== '';
const postsDirty = () => !!posts && Object.keys(posts.drafts).length > 0;
const isDirty = () => edDirty() || pjDirty() || homeDirty() || logDirty() || todayScreen.dirty() || postsDirty();
window.addEventListener('beforeunload', (e) => { if (isDirty() && !ended) { e.preventDefault(); e.returnValue = ''; } });
async function leaveEditor() {
  if (isDirty() && !(await confirmBox('You have unsaved changes. Leave and lose them?', 'Discard changes'))) return false;
  closeEditor(); return true;
}

function closeEditor() { auto?.stop(); auto = null; ed = null; clearRescue(); }

/* ---------- helpers ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pretty = (d) => { const [y, m, x] = d.split('-'); return x ? `${MONTHS[+m - 1]} ${+x}, ${y}` : `${MONTHS[+m - 1]} ${y}`; };
const fromFields = (f) => ({ title: f.title, date: f.monthOnly ? f.date.slice(0, 7) : f.date, body: f.body });

/* ---------- list ---------- */
async function showList() {
  closeEditor(); mark('notes');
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
      h('button', { class: 'btn primary', type: 'button', onclick: () => startEditor({ kind: 'new', title: '', date: today(), body: '' }) }, 'New note'))),
    ideaBox(new Set([...d.notes, ...d.drafts].map((n) => n.slug))),
    ...section('Published', d.notes, 'note'), ...section('Drafts', d.drafts, 'draft'));
}
// pipeline.mjs still puts this where the old row of section buttons was; the shell (shell.mjs) is the navigation now, so it adds nothing
const sectionTabs = () => document.createDocumentFragment();
const current = { name: null }; // the screen on show
const mark = (name) => { current.name = name; shell.mark(name); };
const SCREENS = {
  today: () => todayScreen.show(), pipeline: (view) => pipeline.show(view), search: (q) => { if (q === undefined) mapWasOpen = false; return searchScreen.show(q); }, menu: () => showMenu(), notifications: () => showNotifications(), new: () => newScreen.show(),
  notes: () => showList(), projects: () => showProjects(), home: () => showHome(), log: (month) => showLog(month), posts: () => showPosts(),
};
// view: a Pipeline tab, a month of the log, or text to search for. Giving one (even '') opens the screen again when it is already showing.
async function goSection(name, view) {
  if (!SCREENS[name] || ended) return false;
  if (name === current.name && view === undefined && !ed) return true; // already here
  if (ed && !(await leaveEditor())) return false;
  if (pjDirty() && !(await confirmBox('You have unsaved project changes. Leave and lose them?', 'Discard changes'))) return false;
  if (homeDirty() && !(await confirmBox('You have unsaved home page changes. Leave and lose them?', 'Discard changes'))) return false;
  if (logDirty() && !(await confirmBox('You have an unsaved daily log. Leave and lose it?', 'Discard it'))) return false;
  if (postsDirty() && !(await confirmBox('You have unsaved answers on Posts. Leave and lose them?', 'Discard them'))) return false;
  // Today's own box is not asked about: its text stays in the box (and in this tab's storage) while you look elsewhere
  pj = null; home = null; log = null; posts = null; refreshButtons = () => {}; clearRescuePj(); clearRescueHome(); clearRescueLog(); clearRescuePosts();
  mark(name); window.scrollTo(0, 0);
  await SCREENS[name](view); return true; // true: the screen was opened (false: you chose to stay)
}
// Back to the screen's own data after a long time away, unless that could cost anything you typed.
function reloadCurrent() {
  if (ended || busy || ed || isDirty() || document.querySelector('dialog[open]') || !SCREENS[current.name]) return;
  const n = current.name;
  if (n === 'pipeline') { const on = main.querySelector('.subtabs [aria-current=page]'); return pipeline.show(on ? on.textContent.toLowerCase() : undefined); }
  if (n === 'log') return showLog(log && log.month);
  if (n === 'today') return todayScreen.show();
  if (n === 'new') return newScreen.show();
  if (['notes', 'projects', 'home', 'posts'].includes(n)) return SCREENS[n]();
}
function ideaBox(taken) {
  const input = h('input', { type: 'text', id: 'idea', maxlength: 120, autocomplete: 'off', enterkeyhint: 'done' });
  let working = false;
  const save = async (ev) => {
    ev.preventDefault(); if (working || ended) return;
    const used = new Set(taken); let idea = ideaDraft(input.value, used, today());
    if (!idea) return notice('warn', 'Type a line first.');
    working = true; clearNotices();
    try {
      for (let tries = 0; ; tries++) {
        try { await request('/api/notes', { action: 'save', slug: idea.slug, title: idea.title, date: idea.date, body: '' }); break; }
        catch (e) { if (!['conflict', 'slug_taken'].includes(e.code) || tries >= 4) throw e; used.add(idea.slug); idea = ideaDraft(input.value, used, today()); } // that address appeared meanwhile
      }
      await showList(); notice('ok', `Saved as a draft: "${idea.title}".`);
    } catch (e) { if (!ended) notice('err', e.message || 'Could not save the idea.'); } finally { working = false; }
  };
  return h('form', { class: 'idea', onsubmit: save }, h('label', { for: 'idea' }, 'Quick idea'), h('div', { class: 'field' }, input, h('button', { class: 'btn primary', type: 'submit' }, 'Save idea')));
}
function showFail(e) {
  main.replaceChildren(h('h1', {}, 'Could not load'), h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: showList }, 'Try again'));
}
async function openExisting(kind, slug, space = 'notes') {
  try { const { note } = await request(`/api/notes?op=get&space=${space}&kind=${encodeURIComponent(kind)}&slug=${encodeURIComponent(slug)}`); startEditor({ ...note, space }); }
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
  if (restored) { ed = { space: n.space || 'notes', kind: n.kind, slug: n.slug, sha: n.sha, f: n.f, orig: n.orig, slugTouched: n.slugTouched }; }
  else {
    const f = { title: n.title, date: n.date.length === 7 ? n.date + '-01' : n.date, monthOnly: n.date.length === 7, body: n.body };
    ed = { space: n.space || 'notes', kind: n.kind, slug: n.slug || '', sha: n.sha, f, orig: snap(f), slugTouched: false };
  }
  drawEditor();
}

const timeNow = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function renderState() {
  const st = $('#state'); if (!st || !ed) return;
  st.textContent = (ed.kind === 'new' ? (ed.space === 'projects' ? 'New page' : 'New note') : ed.kind === 'draft' ? 'Draft' : 'Published') + (edDirty() ? ' · unsaved changes' : ed.autoAt ? ` · autosaved ${ed.autoAt}` : '') + (ed.autoErr ? ` · ${ed.autoErr}` : '');
}
// never for a published note, and only when the note could be saved as a draft right now
const draftReady = () => { const v = fromFields(ed.f); return !!v.title.trim() && /^\d{4}-\d{2}(-\d{2})?$/.test(v.date) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(ed.slug) && ed.slug.length <= 60; };
const canAutosave = () => !!ed && !ended && !busy && ed.kind !== 'note' && !ed.autoHalt && edDirty() && draftReady();
function autosaveDraft() {
  const mine = ed, v = fromFields(mine.f), sentSnap = snap(mine.f);
  autoRun = (async () => {
    try {
      const r = await request('/api/notes', { action: 'save', space: mine.space, slug: mine.slug, title: v.title, date: v.date, body: v.body, sha: mine.kind === 'draft' ? mine.sha : undefined });
      if (ed !== mine) return;
      mine.kind = 'draft'; mine.sha = r.saved.sha; mine.orig = sentSnap; mine.slugTouched = false; mine.autoErr = ''; mine.autoAt = timeNow();
      const slugBox = $('#f-slug'); if (slugBox) slugBox.readOnly = true; // the address is fixed once the draft exists
      saveEdRescue(); // clears the browser copy unless more was typed meanwhile
    } catch (e) {
      if (ed !== mine || ended) return;
      if (e.code === 'conflict' || e.code === 'slug_taken') { mine.autoHalt = true; mine.autoErr = 'autosave stopped: this note changed on GitHub (Save draft shows the details)'; }
      else mine.autoErr = 'autosave failed, your text is kept in this browser';
    } finally { autoRun = null; renderState(); }
  })();
  return autoRun;
}

function drawEditor() {
  const f = ed.f; const isPage = ed.space === 'projects'; // a project's page, not a note
  auto?.stop(); auto = createAutosaver({ localMs: LOCAL_MS, serverMs: SERVER_MS, quietMs: Math.min(5000, SERVER_MS), saveLocal: saveEdRescue, eligible: canAutosave, saveServer: autosaveDraft });
  const title = h('input', { type: 'text', id: 'f-title', value: f.title, maxlength: 120, autocomplete: 'off', oninput: () => { f.title = title.value; if (ed.kind === 'new' && ed.space === 'notes' && !ed.slugTouched) { ed.slug = slugify(f.title); slug.value = ed.slug; } changed(); } });
  const date = h('input', { type: 'date', id: 'f-date', value: f.date, required: true, oninput: () => { f.date = date.value; changed(); } });
  const month = h('input', { type: 'checkbox', id: 'f-month', checked: f.monthOnly, onchange: () => { f.monthOnly = month.checked; changed(); } });
  const slug = h('input', { type: 'text', id: 'f-slug', value: ed.slug, maxlength: 60, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', oninput: () => { if (ed.kind !== 'new') return; ed.slug = slug.value; ed.slugTouched = true; changed(); } });
  const body = h('textarea', { id: 'f-body', spellcheck: 'true', oninput: () => { f.body = body.value; changed(); } });
  body.value = f.body;
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'offscreen', tabindex: '-1', 'aria-hidden': 'true', onchange: () => { const files = [...picker.files]; picker.value = ''; addPictures(files, body, changed); } });
  const addBtn = h('button', { type: 'button', class: 'btn', id: 'add-picture', onclick: () => picker.click() }, 'Add picture');
  const paneEdit = h('div', { class: 'pane pane-edit' }, h('div', { class: 'head' }, h('label', { for: 'f-body' }, 'Markdown'), addBtn, picker), body);
  body.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files || [])].filter((x) => x.type.startsWith('image/')); if (files.length) { e.preventDefault(); addPictures(files, body, changed); } });
  paneEdit.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); paneEdit.classList.add('drop'); } });
  paneEdit.addEventListener('dragleave', () => paneEdit.classList.remove('drop'));
  paneEdit.addEventListener('drop', (e) => { e.preventDefault(); paneEdit.classList.remove('drop'); addPictures([...(e.dataTransfer?.files || [])], body, changed); });
  const prev = h('div', { class: 'pane pane-preview note-page', id: 'preview' });
  const btn = (label, cls, fn) => h('button', { type: 'button', class: `btn ${cls || ''}`, onclick: fn }, label);
  const tabEdit = h('button', { type: 'button', id: 'tab-edit', role: 'tab', 'aria-selected': 'true', onclick: () => tab('edit') }, 'Edit');
  const tabPrev = h('button', { type: 'button', id: 'tab-preview', role: 'tab', 'aria-selected': 'false', onclick: () => tab('preview') }, 'Preview');
  const wrap = h('div', { class: 'editor', 'data-tab': 'edit' },
    h('div', { class: 'bar' }, h('button', { class: 'linklike', type: 'button', onclick: async () => { if (await leaveEditor()) (isPage ? showProjects : showList)(); } }, isPage ? '← Projects' : '← All notes'),
      ed.kind === 'note' && !isPage ? h('button', { class: 'linklike', type: 'button', onclick: () => showOnMap('note', ed.slug) }, 'In the brain') : null,
      h('span', { class: 'meta', id: 'state' })),
    h('div', { class: 'fields' },
      h('div', {}, h('label', { for: 'f-title' }, 'Title'), title),
      h('div', { class: 'two' }, h('div', {}, h('label', { for: 'f-date' }, 'Date'), date), h('label', { class: 'check', for: 'f-month' }, month, 'Month only')),
      ed.kind === 'new' && ed.space === 'notes' // a project page has its project's address
        ? h('div', {}, h('label', { for: 'f-slug' }, 'Address'), slug, h('div', { class: 'slug', id: 'slug-hint' }))
        : h('div', { class: 'slug' }, `/${ed.space}/${ed.slug}.html`)),
    h('div', { class: 'tabs', role: 'tablist' }, tabEdit, tabPrev),
    h('div', { class: 'panes' }, paneEdit, prev),
    h('div', { class: 'actions' },
      ed.kind !== 'note' && btn('Save draft', '', saveDraft),
      btn(ed.kind === 'note' ? 'Publish changes' : 'Publish', 'primary', publish),
      h('span', { class: 'spacer' }),
      ed.kind === 'note' && btn('Unpublish', '', unpublish),
      ed.kind !== 'new' && btn('Delete', 'danger', remove)));
  main.replaceChildren(wrap);
  function tab(t) { wrap.dataset.tab = t; tabEdit.setAttribute('aria-selected', t === 'edit'); tabPrev.setAttribute('aria-selected', t === 'preview'); queueFit(); }
  function changed(initial) {
    prev.replaceChildren(h('div', { class: 'meta' }, f.date ? pretty(f.monthOnly ? f.date.slice(0, 7) : f.date) : ''), h('h1', { class: 'note-title' }, f.title || 'Untitled'));
    const box = h('div'); box.innerHTML = render(f.body).join('\n'); // markup comes from the escaping renderer
    box.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; }); // a click must not leave the editor
    box.querySelectorAll('img').forEach((im) => { const m = IMAGE_SRC.exec(im.getAttribute('src')); if (m) im.src = `/api/images?space=${m[1]}&slug=${m[2]}&name=${m[3]}`; }); // not published yet: show it from the private copy
    prev.append(box);
    const hint = $('#slug-hint'); if (hint) hint.textContent = `/${ed.space}/${ed.slug || '…'}.html`;
    renderState(); queueFit();
    if (!initial) auto.touch();
  }
  changed(true);
  title.focus({ preventScroll: true });
}

/* ---------- pictures ---------- */
const PICTURE_SIDE = 1600, PICTURE_MAX = 800000;
const encode = (canvas, type, q) => new Promise((ok) => canvas.toBlob(ok, type, q));
// decode, shrink, re-encode as JPEG or PNG and strip every extra block, so no camera, place or time data is ever uploaded
async function preparePicture(file) {
  if (!file.type.startsWith('image/') || /svg/i.test(file.type) || /\.svgz?$/i.test(file.name)) throw new Error('Only photos and pictures work here (JPEG, PNG, WebP, GIF or HEIC). SVG files are not allowed.');
  let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('This browser cannot read that picture. Try a JPEG or PNG.'); }
  try {
    let scale = Math.min(1, PICTURE_SIDE / Math.max(bmp.width, bmp.height));
    for (let tries = 0; tries < 8; tries++) {
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
      const x = c.getContext('2d');
      const png = file.type === 'image/png' && tries === 0;
      if (!png) { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); } // JPEG has no see-through
      x.drawImage(bmp, 0, 0, c.width, c.height);
      for (const q of png ? [undefined] : [0.85, 0.72, 0.6]) {
        const blob = await encode(c, png ? 'image/png' : 'image/jpeg', q);
        if (!blob) throw new Error('This browser could not prepare that picture.');
        const bytes = scrub(new Uint8Array(await blob.arrayBuffer()));
        if (bytes.length <= PICTURE_MAX) return bytes;
      }
      scale *= 0.8; // still too big: try smaller (a big PNG then becomes a JPEG)
    }
  } finally { bmp.close?.(); }
  throw new Error('That picture is too big even after shrinking it.');
}
function askAlt(name) {
  return new Promise((resolve) => {
    const d = $('#alt-dialog'), input = $('#alt-text');
    $('#alt-intro').textContent = name; input.value = ''; d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok' ? input.value : null), { once: true });
    d.showModal(); input.focus();
  });
}
const altText = (s) => s.replace(/[\u0000-\u001f\u007f\[\]<>`*]/g, ' ').replace(/\s+/g, ' ').trim();
let addingPictures = false;
async function addPictures(files, box, changed) {
  files = files.filter((f) => f.type.startsWith('image/') || /\.(svgz?|heic|heif|jpe?g|png|webp|gif)$/i.test(f.name));
  if (!files.length || addingPictures || ended || !ed) return;
  if (ed.kind === 'new') { notice('warn', 'Save the draft first, then add pictures. They are stored with the page.'); return; }
  addingPictures = true; const slug = ed.slug; const btn = $('#add-picture'); if (btn) btn.disabled = true;
  try {
    for (const file of files) {
      if (!ed || ed.slug !== slug) break;
      let bytes; try { bytes = await preparePicture(file); } catch (e) { notice('err', `${file.name || 'Picture'}: ${e.message}`); continue; }
      const alt = await askAlt(file.name || 'Picture'); if (alt === null) continue;
      try {
        const r = await request(`/api/images?space=${ed.space}&slug=${encodeURIComponent(slug)}`, null, bytes);
        if (!ed || ed.slug !== slug) break;
        const at = box.selectionStart ?? box.value.length, before = box.value.slice(0, at).replace(/\s+$/, ''), after = box.value.slice(box.selectionEnd ?? at).replace(/^\s+/, '');
        const md = `![${altText(alt)}](${r.path})`;
        box.value = `${before}${before ? '\n\n' : ''}${md}${after ? '\n\n' : ''}${after}`; ed.f.body = box.value;
        const pos = (before ? before.length + 2 : 0) + md.length; box.setSelectionRange(pos, pos); changed();
      } catch (e) { if (!ended) notice('err', `${file.name || 'Picture'}: ${e.message || 'Upload failed.'}`); }
    }
  } finally { addingPictures = false; const b = $('#add-picture'); if (b) b.disabled = false; }
}

function payload(extra) {
  const v = fromFields(ed.f);
  return { space: ed.space, slug: ed.slug, title: v.title, date: v.date, body: v.body, ...extra };
}
async function act(fn) {
  if (busy || ended) return;
  busy = true; document.querySelectorAll('.actions button').forEach((b) => { b.disabled = true; });
  try { if (autoRun) await autoRun; await fn(); } catch (e) { fail(e); } finally { busy = false; if (!ended) document.querySelectorAll('.actions button').forEach((b) => { b.disabled = false; }); refreshButtons(); }
}
function fail(e) {
  if (!(e instanceof ApiErr) || ended) { if (!ended) notice('err', 'Something went wrong. Your text is still here.'); return; }
  if (e.code === 'conflict' && current.name === 'today') {
    notice('warn keep', 'The log changed on GitHub since Today was loaded (the daily capture may have added entries). Nothing was overwritten, and what you typed is still here.',
      h('button', { class: 'btn', type: 'button', onclick: (ev) => { ev.target.closest('.notice').remove(); todayScreen.load(); } }, 'Load latest'));
    return;
  }
  if (e.code === 'conflict' && posts) {
    notice('warn keep', 'The posts changed on GitHub since you opened them (a check may have just run). Nothing was overwritten, and what you typed is still here.',
      h('button', { class: 'btn', type: 'button', onclick: async (ev) => { ev.target.closest('.notice').remove(); await reloadPosts(); } }, 'Load latest'));
    return;
  }
  if (e.code === 'conflict' && log) {
    notice('warn keep', 'The log changed on GitHub since you opened it (the daily capture may have added entries). Nothing was overwritten, and what you typed is still here.',
      h('button', { class: 'btn', type: 'button', onclick: async (ev) => { ev.target.closest('.notice').remove(); await reloadLog(); } }, 'Load latest'));
    return;
  }
  if (e.code === 'conflict' && home) {
    notice('warn keep', 'This changed on GitHub since you opened it. Nothing was overwritten, and your edits are still here.',
      h('button', { class: 'btn', type: 'button', onclick: async (ev) => { if (await confirmBox('Load the latest from GitHub? Your unsaved edits on this tab will be replaced.', 'Load latest')) { ev.target.closest('.notice').remove(); clearRescueHome(); await showHome(); } } }, 'Load latest'));
    return;
  }
  if (e.code === 'conflict' && pj) {
    notice('warn keep', 'The projects changed on GitHub since you opened them (the hourly sync may have added one). Nothing was overwritten, and your edits are still here.',
      h('button', { class: 'btn', type: 'button', onclick: async (ev) => { if (await confirmBox('Load the latest projects from GitHub? Your unsaved edits will be replaced.', 'Load latest')) { ev.target.closest('.notice').remove(); pj.orig = pjSnap(pj.list); clearRescuePj(); showProjects(); } } }, 'Load latest version'));
    return;
  }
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
  ed.orig = snap(ed.f); ed.slugTouched = false; ed.autoHalt = false; ed.autoErr = ''; clearRescue();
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
  track({ mode: 'live', space: ed.space, slug: r.saved.slug, title: r.saved.title, date: r.saved.date, body: r.saved.body, verb: from === 'note' ? 'Updated' : 'Published' });
});
const unpublish = () => act(async () => {
  const msg = `Unpublish "${ed.f.title}"?\n\n${ed.space === 'projects' ? 'The page and its sitemap entry are removed from the site, the Read more link leaves the Projects page, and the page becomes a draft.' : 'The page, its list entry and its sitemap entry are removed from the site, and the note becomes a draft.'}\n\nOld versions stay in the website repository's public Git history, so anyone can still read them there.` + (isDirty() ? '\n\nUnsaved changes in the editor will be discarded.' : '');
  if (!(await confirmBox(msg, 'Unpublish'))) return;
  const { slug, space } = ed; const title = ed.f.title;
  await request('/api/notes', { action: 'unpublish', space, slug, sha: ed.sha });
  clearNotices(); ed.orig = snap(ed.f); // leaving on purpose
  await openExisting('draft', slug, space);
  track({ mode: 'gone', space, slug, title, verb: 'Unpublished' });
});
const remove = () => act(async () => {
  const live = ed.kind === 'note';
  const msg = `Delete "${ed.f.title}"? This cannot be undone here.` + (live ? '\n\nIt will also be removed from the live site. Old versions stay in the website repository\'s public Git history.' : '');
  if (!(await confirmBox(msg, 'Delete'))) return;
  const { slug, kind, space } = ed; const title = ed.f.title;
  await request('/api/notes', { action: 'delete', kind, space, slug, sha: ed.sha });
  ed.orig = snap(ed.f); closeEditor(); await (space === 'projects' ? showProjects() : showList());
  notice('ok', `Deleted "${title}".`);
  if (live) track({ mode: 'gone', space, slug, title, verb: 'Deleted' });
});

/* ---------- projects ---------- */
async function showProjects() {
  mark('projects');
  main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
  let d;
  try { d = await request('/api/projects'); } catch (e) { return main.replaceChildren(h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: showProjects }, 'Try again')); }
  pj = { sha: d.sha, origin: d.origin, list: d.projects, orig: pjSnap(d.projects), open: new Set([...d.projects.filter((p) => p.new).map((p) => p.slug), ...(focusProject ? [focusProject] : [])]) };
  ideasEl = ideasSection(d.ideas);
  drawProjects();
  if (focusProject) { main.querySelector(`details.proj[data-slug="${CSS.escape(focusProject)}"]`)?.scrollIntoView({ block: 'start' }); focusProject = null; }
}
// Write or edit the page that belongs to a project. A new one starts with the four headings and nothing else.
const PAGE_HEADINGS = ['The problem', 'How it works', 'What broke', "What I'd do differently"];
async function openPage(p) {
  if (pjDirty() && !(await confirmBox('You have unsaved project changes. Leave and lose them?', 'Discard changes'))) return;
  pj = null; clearRescuePj();
  if (p.page) return openExisting(p.page === 'published' ? 'note' : 'draft', p.slug, 'projects');
  startEditor({ space: 'projects', kind: 'new', slug: p.slug, title: p.name, date: today(), body: PAGE_HEADINGS.map((t) => `## ${t}\n\n`).join('\n') });
}
const pjPayload = () => pj.list.map((p) => ({ slug: p.slug, name: p.name, url: p.url, live: p.live || '', website: p.website, readme: p.readme, hidden: p.hidden, new: p.new }));
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall back below */ }
  const ta = h('textarea', { class: 'offscreen', readonly: true, 'aria-hidden': 'true' }); ta.value = t; document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
  ta.remove(); return ok;
}
// Project ideas, kept in the private drafts repo. Every change saves at once, so there is nothing unsaved to lose. The element is built
// once per visit and reused each time the Projects tab redraws.
let ideasEl = null;
function ideasSection(first) {
  let cur = first; const STATUS_LABEL = { idea: 'Idea', building: 'Building', parked: 'Parked', done: 'Done' };
  const el = h('details', { class: 'entry-detail ideas', id: 'ideas-details' });
  const save = (items, ok) => act(async () => { clearNotices(); const r = await request('/api/projects', { action: 'ideas', sha: cur.sha, ideas: items }); cur = r.ideas; draw(true); if (ok) notice('ok', ok); });
  const title = h('input', { type: 'text', id: 'idea-title', maxlength: cur.limits.title, 'aria-label': 'Idea title', autocomplete: 'off' });
  const note = h('textarea', { id: 'idea-note', rows: 3, maxlength: cur.limits.note, 'aria-label': 'Idea note' });
  const add = h('button', { class: 'btn primary', type: 'button', onclick: () => { if (!title.value.trim()) return notice('warn', 'Give the idea a title.'); const items = [{ title: title.value, note: note.value, status: 'idea' }, ...cur.items]; title.value = ''; note.value = ''; save(items, 'Added.'); } }, 'Add idea');
  const row = (it, i) => {
    const sel = h('select', { 'aria-label': `Status of ${it.title}`, onchange: () => save(cur.items.map((x, j) => (j === i ? { ...x, status: sel.value } : x))) }, cur.statuses.map((s) => h('option', { value: s, selected: s === it.status }, STATUS_LABEL[s])));
    const edit = h('button', { class: 'btn', type: 'button', onclick: () => {
      const t = h('input', { type: 'text', maxlength: cur.limits.title, 'aria-label': 'Title' }), n = h('textarea', { rows: 4, maxlength: cur.limits.note, 'aria-label': 'Note' }); t.value = it.title; n.value = it.note;
      box.replaceChildren(t, n, h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => save(cur.items.map((x, j) => (j === i ? { ...x, title: t.value, note: n.value } : x)), 'Saved.') }, 'Save'), h('button', { class: 'btn', type: 'button', onclick: () => draw(true) }, 'Cancel')));
    } }, 'Edit');
    const del = h('button', { class: 'btn', type: 'button', onclick: async () => { if (await confirmBox(`Delete "${it.title}"?`, 'Delete')) save(cur.items.filter((_, j) => j !== i), 'Deleted.'); } }, 'Delete');
    const box = h('div', { class: 'entry' }, h('p', { class: 'entry-title' }, it.title), it.note ? h('p', { class: 'idea-note' }, it.note) : null, h('p', { class: 'meta' }, `Added ${prettyDate(it.added)}`), h('div', { class: 'actions' }, sel, edit, del));
    return box;
  };
  const draw = (keepOpen) => {
    const open = keepOpen ? el.open : false;
    el.replaceChildren(h('summary', {}, `Ideas (${cur.items.length})`),
      ...(cur.problem ? [h('p', { class: 'meta' }, cur.problem)] : [
        h('label', { for: 'idea-title' }, 'Title'), title, h('label', { for: 'idea-note' }, 'Note'), note, h('div', { class: 'actions' }, add),
        ...(cur.items.length ? cur.items.map(row) : [])]));
    el.open = open;
  };
  draw(false); return el;
}
function drawProjects() {
  const L = pj.list;
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= L.length) return; [L[i], L[j]] = [L[j], L[i]]; drawProjects(); };
  const card = (p, i) => {
    const field = (key, label, rows) => {
      const id = `p-${p.slug}-${key}`;
      const el = h(rows ? 'textarea' : 'input', { id, ...(rows ? {} : { type: 'text', autocomplete: 'off' }), maxlength: key === 'website' ? 1000 : key === 'readme' ? 500 : key === 'name' ? 60 : 300, spellcheck: rows ? 'true' : 'false', oninput: () => { p[key] = el.value; state(); if (key === 'name') nm.textContent = el.value || p.slug; } });
      el.value = p[key] ?? '';
      return h('div', {}, h('label', { for: id }, label), el);
    };
    const nm = h('span', { class: 'nm' }, p.name || p.slug);
    const d = h('details', { class: `proj${p.hidden ? ' is-hidden' : ''}`, 'data-slug': p.slug, open: pj.open.has(p.slug), ontoggle: () => { d.open ? pj.open.add(p.slug) : pj.open.delete(p.slug); } },
      h('summary', {}, nm, p.new && h('span', { class: 'badge new' }, 'New'), p.hidden && h('span', { class: 'badge hid' }, 'Hidden'), p.page && h('span', { class: 'badge' }, p.page === 'published' ? 'Page' : 'Page draft')),
      h('div', { class: 'body' },
        field('name', 'Name'), field('url', 'Link'), field('live', 'Live link (optional)'),
        field('website', 'Website blurb', true), field('readme', 'GitHub README line', true),
        h('div', { class: 'row page-row' },
          h('span', { class: 'meta' }, p.page === 'published' ? ['Page: ', h('a', { href: `/projects/${p.slug}.html`, target: '_blank', rel: 'noopener' }, `/projects/${p.slug}.html`)] : p.page ? 'Page: draft, not on the site' : 'No page yet'),
          h('span', { class: 'spacer' }),
          p.hidden ? null : h('button', { class: 'btn', type: 'button', onclick: () => showOnMap('project', p.slug) }, 'In the brain'),
          h('button', { class: 'btn', type: 'button', onclick: () => openPage(p) }, p.page ? 'Edit page' : 'Write page')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', disabled: i === 0, 'aria-label': `Move ${p.name} up`, onclick: () => move(i, -1) }, '↑ Up'),
          h('button', { class: 'btn', type: 'button', disabled: i === L.length - 1, 'aria-label': `Move ${p.name} down`, onclick: () => move(i, 1) }, '↓ Down'),
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            if (!p.hidden && p.page === 'published' && !(await confirmBox(`Hide "${p.name}"?\n\nIts page comes down from the site when you click Save changes. The text is kept as a draft.`, 'Hide'))) return;
            p.hidden = !p.hidden; drawProjects();
          } }, p.hidden ? 'Unhide' : 'Hide'),
          p.new && h('button', { class: 'btn', type: 'button', onclick: () => { p.new = false; drawProjects(); } }, 'Reviewed')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            const t = linkedinText(p, pj.origin);
            if (await copyText(t)) return notice('ok', 'LinkedIn text copied.');
            const box = h('textarea', { class: 'copybox', readonly: true }); box.value = t;
            notice('warn', 'Could not copy automatically. Select this text and copy it:', box); box.focus(); box.select();
          } }, 'Copy LinkedIn text'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn danger', type: 'button', onclick: async () => {
            const msg = `Delete "${p.name}" from the site?\n\nIt is removed from the Projects page and the GitHub README, and the hourly sync will not add it back. Hide it instead if you might want it again.${p.page ? `\n\nIts ${p.page === 'published' ? 'published page' : 'draft page'} and pictures are deleted with it, which cannot be undone. Hiding keeps the text as a draft.` : ''}\n\nOld versions stay in the website repository's public Git history.\n\nClick Save changes to apply.`;
            if (!(await confirmBox(msg, 'Delete'))) return;
            L.splice(L.indexOf(p), 1); pj.open.delete(p.slug); drawProjects();
          } }, 'Delete'))));
    return d;
  };
  const newCount = L.filter((p) => p.new).length;
  const stateEl = h('span', { class: 'meta', id: 'state' });
  const state = () => { stateEl.textContent = pjDirty() ? 'Unsaved changes' : ''; };
  main.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Projects'), h('div', { class: 'row' },
      h('button', { class: 'btn', id: 'sync-now', type: 'button', disabled: syncBusy, onclick: syncNow }, syncBusy ? 'Syncing…' : 'Sync now'))),
    ...(newCount > 0 ? [h('p', { class: 'meta' }, `${newCount} new from the sync. Read the blurbs, fix anything, then click Reviewed and Save.`)] : []), // replaceChildren would print a bare false
    L.length ? h('div', { class: 'projects' }, L.map(card)) : h('p', { class: 'empty' }, 'No projects.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: saveProjects }, 'Save changes'), h('span', { class: 'spacer' }), stateEl),
    ideasEl);
  state(); queueFit();
}
const saveProjects = () => act(async () => {
  clearNotices();
  const r = await request('/api/projects', { action: 'save', sha: pj.sha, projects: pjPayload() });
  const open = pj.open;
  pj = { sha: r.sha, origin: r.origin, list: r.projects, orig: pjSnap(r.projects), open }; clearRescuePj();
  drawProjects();
  if (!r.changed) return notice('ok', 'Nothing changed.');
  track({ mode: 'projects', items: r.projects.filter((p) => !p.hidden), verb: 'Saved' });
  if (r.readme.problem) notice('warn', `Saved. The GitHub README was not updated: ${r.readme.problem}`);
  else follow('readme', 'GitHub README', r.readme.after).catch(fail); // not awaited: the buttons come back while it runs
  if (r.pagesDown.length) notice('ok', r.pagesDown.map((x) => (x.how === 'hidden' ? `"${x.name}": its page came down and is kept as a draft.` : `"${x.name}": its page was deleted.`)).join(' '));
  for (const w of r.warnings) notice('warn', w);
});

/* ---------- home: the home page paragraphs and the README's Currently line ---------- */
async function showHome() {
  mark('home');
  main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
  let d;
  try { d = await request('/api/home'); } catch (e) { return main.replaceChildren(h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: showHome }, 'Try again')); }
  home = { limits: d.limits, site: { sha: d.site.sha, list: [...d.site.paragraphs], orig: JSON.stringify(d.site.paragraphs) },
    readme: d.readme.problem ? { problem: d.readme.problem } : { sha: d.readme.sha, text: d.readme.currently, orig: d.readme.currently } };
  drawHome();
}
const siteDirty = () => !!home && JSON.stringify(home.site.list) !== home.site.orig;
const readmeDirty = () => !!home && !home.readme.problem && home.readme.text !== home.readme.orig;
const homeDirty = () => siteDirty() || readmeDirty();
function drawHome() {
  const { limits: L, site, readme } = home;
  const siteSave = h('button', { class: 'btn primary', type: 'button', onclick: saveHomeSite }, 'Save home page text');
  const readmeSave = h('button', { class: 'btn primary', type: 'button', onclick: saveHomeReadme }, 'Save README line');
  const sitePreview = h('div', { class: 'home-preview', 'aria-label': 'Preview of the home page text' });
  const readmePreview = h('p', { class: 'home-preview' });
  const siteState = h('span', { class: 'meta' }), readmeState = h('span', { class: 'meta' });
  const refresh = () => {
    sitePreview.innerHTML = homeCopy(site.list); // markup comes from the escaping helper the build uses
    const longest = Math.max(0, ...site.list.map((t) => t.length)), bad = site.list.length > L.maxParagraphs || longest > L.maxParagraph;
    count.textContent = `${site.list.length} of ${L.maxParagraphs} paragraphs · longest ${longest} of ${L.maxParagraph} characters`; count.classList.toggle('over', bad);
    siteSave.disabled = !siteDirty() || bad || !site.list.length; siteState.textContent = siteDirty() ? 'Unsaved changes' : '';
    if (!readme.problem) { readmePreview.replaceChildren(h('strong', {}, 'Currently: '), readme.text); readmeSave.disabled = !readmeDirty(); readmeState.textContent = readmeDirty() ? 'Unsaved changes' : ''; }
  };
  // one box: a blank line starts a new paragraph, a single line break is just a space
  const toList = (v) => v.split(/\n\s*\n/).map((t) => t.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const area = h('textarea', { id: 'home-text', spellcheck: 'true', 'aria-label': 'Home page text', oninput: () => { site.list = toList(area.value); refresh(); queueFit(); } });
  area.value = site.list.join('\n\n');
  const count = h('span', { class: 'meta' });
  let readmePart;
  if (readme.problem) readmePart = h('p', { class: 'lead' }, readme.problem);
  else {
    const input = h('input', { type: 'text', id: 'home-currently', maxlength: L.maxCurrently, autocomplete: 'off', oninput: () => { readme.text = input.value; count.textContent = `${input.value.length} / ${L.maxCurrently}`; refresh(); } });
    input.value = readme.text;
    const count = h('span', { class: 'meta' }, `${readme.text.length} / ${L.maxCurrently}`);
    readmePart = [h('div', {}, h('label', { for: 'home-currently' }, 'Currently'), input, count), readmePreview,
      h('div', { class: 'actions' }, readmeSave, h('span', { class: 'spacer' }), readmeState)];
  }
  main.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Home page text')),
    h('section', { class: 'home-section' },
      area, count,
      h('h2', {}, 'Preview'), sitePreview,
      h('div', { class: 'actions' }, siteSave, h('span', { class: 'spacer' }), siteState)),
    h('section', { class: 'home-section' }, h('h2', {}, 'GitHub README'), readmePart));
  refreshButtons = refresh; refresh(); queueFit();
}
const saveHomeSite = () => act(async () => {
  clearNotices();
  const r = await request('/api/home', { action: 'saveSite', sha: home.site.sha, paragraphs: home.site.list });
  home.site = { sha: r.site.sha, list: [...r.site.paragraphs], orig: JSON.stringify(r.site.paragraphs) }; drawHome();
  if (!r.changed) return notice('ok', 'Nothing changed.');
  track({ mode: 'home', paragraphs: r.site.paragraphs, verb: 'Saved' });
});
const saveHomeReadme = () => act(async () => {
  clearNotices();
  const r = await request('/api/home', { action: 'saveReadme', sha: home.readme.sha, currently: home.readme.text });
  home.readme = { sha: r.readme.sha, text: r.readme.currently, orig: r.readme.currently }; drawHome();
  notice('ok', r.changed ? ['Saved. The Currently line on ', h('a', { href: 'https://github.com/KayzR1', target: '_blank', rel: 'noopener' }, 'your GitHub profile'), ' now reads: ', r.readme.currently] : 'Nothing changed.');
});

/* ---------- log: what you did, kept by the daily capture and by you ---------- */
const TYPE_LABEL = { shipped: 'Shipped', fixed: 'Fixed', started: 'Started', released: 'Released', learned: 'Learned', competition: 'Competition', hackathon: 'Hackathon', event: 'Event', win: 'Win', daily: 'Daily log', note: 'Note', week: 'Weekly summary' };
const prettyDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
async function showLog(month) {
  mark('log');
  main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
  let d;
  try { d = await request(`/api/memory${month ? `?month=${month}` : ''}`); } catch (e) { return main.replaceChildren(h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: () => showLog(month) }, 'Try again')); }
  d.today = today(); // your own date, not the server's (it is already tomorrow in UTC on a US evening)
  let draft = { text: '', date: d.today };
  try { const r = JSON.parse(sessionStorage.getItem(RESCUE_LOG) || 'null'); if (r && typeof r.text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) { draft = { text: r.text, date: r.date }; clearRescueLog(); notice('warn', 'Your unsaved daily log from before was restored. Save it to keep it.'); } } catch { /* ignore */ }
  log = { ...d, edit: null, draft, addOpen: false };
  drawLog();
}
const reloadLog = async () => { const keep = log && log.draft; const m = log && log.month; await showLog(m); if (keep && log) { log.draft = keep; drawLog(); } };
const WEEK_NAME = (monday) => { // "This week", "Dec 21–27" or "Dec 28 – Jan 3"
  const d = (n) => new Date(new Date(`${monday}T12:00:00`).getTime() + n * 86400000), short = (x) => x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), a = d(0), b = d(6);
  return monday === mondayOf(log.today) ? 'This week' : a.getMonth() === b.getMonth() ? `${short(a)}–${b.getDate()}` : `${short(a)} – ${short(b)}`;
};
const mondayOf = (day) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); };
function drawLog() {
  const form = addForm();
  refreshButtons = form.refresh;
  const add = h('details', { class: 'log-other', id: 'log-add', open: log.addOpen || logDirty(), ontoggle: (ev) => { if (log) log.addOpen = ev.currentTarget.open; } }, h('summary', {}, 'Add'), form.el);
  const monthSel = h('select', { id: 'log-month', 'aria-label': 'Month', onchange: async () => { if (!(await leaveDraft())) { monthSel.value = log.month; return; } showLog(monthSel.value); } },
    log.months.map((m) => h('option', { value: m, selected: m === log.month }, new Date(`${m}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))));
  // newest week first: its summary, then its days
  const weeks = [...new Set(log.entries.map((e) => mondayOf(e.date)))].map((monday) => {
    const all = log.entries.filter((e) => mondayOf(e.date) === monday), rest = all.filter((e) => e.type !== 'week');
    return h('section', { class: 'log-week' }, h('h2', {}, WEEK_NAME(monday)), all.filter((e) => e.type === 'week').map(entryCard),
      [...new Set(rest.map((e) => e.date))].map((day) => h('div', { class: 'log-day' }, h('h3', {}, new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })), h('div', { class: 'log-list' }, rest.filter((e) => e.date === day).map(entryCard)))));
  });
  main.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Log'), h('div', { class: 'bar-actions' }, monthSel, h('button', { class: 'btn', type: 'button', id: 'capture-now', onclick: (ev) => captureNow(ev.currentTarget, 'Capture now', async () => { if (log && !logDirty()) { await showLog(log.month); } return 'New entries are in the list.'; }) }, 'Capture now'))),
    add, ...(weeks.length ? weeks : [h('p', { class: 'meta' }, 'Nothing this month.')]));
  form.refresh(); queueFit();
}
/* ---------- the map: how everything connects ---------- */
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids.filter(Boolean)); return el; };
// A brain seen from the side, facing left. Each kind of memory is stored in the region that does that kind of work. It is a
// picture, not neuroscience: frontal = planning and building, temporal = knowledge and language, parietal = putting things
// together, occipital = what you took in from the world, hippocampus = new memories, cerebellum = practice and refining.
const BRAIN_W = 460, BRAIN_H = 340;
const OUTLINE = 'M 38 170 C 20 110 55 52 125 38 C 180 14 270 8 335 38 C 405 62 448 120 440 180 C 434 222 400 238 360 232 C 335 228 318 240 296 238 C 270 236 262 222 236 226 C 205 232 190 250 160 244 C 120 238 52 222 38 170 Z';
const REGIONS = {
  frontal: { name: 'Frontal lobe', does: 'planning and building', cx: 112, cy: 138, rx: 76, ry: 78 },
  parietal: { name: 'Parietal lobe', does: 'putting things together', cx: 250, cy: 76, rx: 84, ry: 44 },
  occipital: { name: 'Occipital lobe', does: 'what you took in from the world', cx: 375, cy: 148, rx: 56, ry: 66 },
  temporal: { name: 'Temporal lobe', does: 'knowledge and language', cx: 238, cy: 196, rx: 96, ry: 30 },
  hippocampus: { name: 'Hippocampus', does: 'new memories', cx: 236, cy: 140, rx: 46, ry: 26 },
  cerebellum: { name: 'Cerebellum', does: 'practice and refining', cx: 362, cy: 276, rx: 58, ry: 28 },
};
const TYPE_REGION = { started: 'frontal', shipped: 'frontal', released: 'frontal', fixed: 'cerebellum', learned: 'temporal', note: 'temporal', competition: 'occipital', hackathon: 'occipital', event: 'occipital', win: 'occipital', daily: 'hippocampus', week: 'parietal' };
const regionOf = (n) => (n.kind === 'project' ? 'frontal' : n.kind === 'note' ? 'temporal' : n.kind === 'pipeline' ? 'parietal' : TYPE_REGION[n.type] || 'temporal');
function layout(nodes, edges) { // a small force simulation, run once: every dot stays inside its region; connected dots pull together
  const reg = nodes.map(regionOf), n = nodes.length;
  const p = nodes.map((_, i) => { const R = REGIONS[reg[i]], a = i * 2.399; return { x: R.cx + Math.cos(a) * R.rx * 0.5, y: R.cy + Math.sin(a) * R.ry * 0.5, vx: 0, vy: 0 }; });
  for (let step = 0; step < 220; step++) {
    const cool = 1 - step / 220;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { let dx = p[i].x - p[j].x, dy = p[i].y - p[j].y; const d2 = dx * dx + dy * dy + 0.01, f = 90 / d2, d = Math.sqrt(d2); dx /= d; dy /= d; p[i].vx += dx * f; p[i].vy += dy * f; p[j].vx -= dx * f; p[j].vy -= dy * f; }
    for (const e of edges) { const a = p[e.a], b = p[e.b], dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1, f = d * 0.004; a.vx += (dx / d) * f * d * 0.2; a.vy += (dy / d) * f * d * 0.2; b.vx -= (dx / d) * f * d * 0.2; b.vy -= (dy / d) * f * d * 0.2; }
    nodes.forEach((_, i) => {
      const q = p[i], R = REGIONS[reg[i]]; q.vx += (R.cx - q.x) * 0.01; q.vy += (R.cy - q.y) * 0.01;
      q.x += Math.max(-4, Math.min(4, q.vx)) * cool; q.y += Math.max(-4, Math.min(4, q.vy)) * cool; q.vx *= 0.6; q.vy *= 0.6;
      const ex = (q.x - R.cx) / (R.rx - 9), ey = (q.y - R.cy) / (R.ry - 9), m = Math.hypot(ex, ey); if (m > 1) { q.x = R.cx + ex / m * (R.rx - 9); q.y = R.cy + ey / m * (R.ry - 9); } // stay inside the region
    });
  }
  return { pos: p, reg };
}
function flatBrain(g, pos, reg, pickNode, pickRegion, pickNothing) { // the same brain drawn flat, for a phone that cannot do WebGL
  const shapes = Object.entries(REGIONS).map(([key, R]) => {
    const el = svg('ellipse', { class: `region ${key}`, cx: R.cx, cy: R.cy, rx: R.rx, ry: R.ry, tabindex: 0, role: 'button', 'aria-label': `${R.name}: ${R.does}` });
    el.addEventListener('click', (ev) => { ev.stopPropagation(); pickRegion(key); }); el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickRegion(key); } });
    return el;
  });
  const names = Object.entries(REGIONS).map(([, R]) => svg('text', { class: 'rname', x: R.cx, y: R.cy - R.ry + 13, 'text-anchor': 'middle' }, R.name.replace(' lobe', '')));
  const curve = (a, b) => { const mx = (pos[a].x + pos[b].x) / 2, my = (pos[a].y + pos[b].y) / 2, dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y; return `M ${pos[a].x.toFixed(1)} ${pos[a].y.toFixed(1)} Q ${(mx - dy * 0.18).toFixed(1)} ${(my + dx * 0.18).toFixed(1)} ${pos[b].x.toFixed(1)} ${pos[b].y.toFixed(1)}`; };
  const lines = g.edges.map((e) => svg('path', { class: `edge ${e.kind}${e.main ? '' : ' minor'}`, d: curve(e.a, e.b), fill: 'none' }));
  const dots = g.nodes.map((n, i) => {
    const r = n.kind === 'project' ? 8 : n.kind === 'note' || n.type === 'week' ? 6 : 4 + Math.min(n.degree, 4) * 0.45;
    const el = svg('circle', { class: `node ${n.kind}${n.type === 'week' ? ' week' : ''}`, cx: pos[i].x.toFixed(1), cy: pos[i].y.toFixed(1), r, tabindex: 0, role: 'button', 'aria-label': `${n.kind === 'entry' ? TYPE_LABEL[n.type] : n.kind}: ${n.label}` });
    el.append(svg('title', {}, n.label));
    el.addEventListener('click', (ev) => { ev.stopPropagation(); pickNode(i); }); el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickNode(i); } });
    return el;
  });
  const mark = svg('text', { class: 'tag', 'text-anchor': 'middle' });
  const board = svg('svg', { class: 'map brain', viewBox: `0 0 ${BRAIN_W} ${BRAIN_H}`, role: 'group', 'aria-label': 'Your memory stored in the regions of a brain' },
    svg('defs', {}, svg('clipPath', { id: 'brain-clip' }, svg('path', { d: OUTLINE }))),
    svg('path', { class: 'stem', d: 'M 258 232 C 262 266 266 292 274 324 L 298 324 C 292 294 288 264 284 234 Z' }),
    svg('path', { class: 'cerebrum', d: OUTLINE }),
    svg('g', { 'clip-path': 'url(#brain-clip)' }, ...shapes.filter((r) => !r.classList.contains('cerebellum'))),
    ...shapes.filter((r) => r.classList.contains('cerebellum')),
    svg('path', { class: 'cerebrum-line', d: OUTLINE }), ...names, ...lines, ...dots, mark);
  board.addEventListener('click', pickNothing);
  return { el: board,
    clear() { mark.textContent = ''; dots.forEach((d) => d.classList.remove('sel', 'dim')); lines.forEach((l) => l.classList.remove('dim', 'hot')); shapes.forEach((r) => r.classList.remove('sel', 'dim')); },
    node(i, hot) {
      dots.forEach((d, k) => { d.classList.toggle('sel', k === i); d.classList.toggle('dim', !hot.has(k)); });
      mark.setAttribute('x', Math.min(BRAIN_W - 60, Math.max(60, pos[i].x)).toFixed(1)); mark.setAttribute('y', (pos[i].y - 10).toFixed(1)); mark.textContent = g.nodes[i].label.length > 28 ? `${g.nodes[i].label.slice(0, 27)}…` : g.nodes[i].label;
      lines.forEach((l, k) => { const e = g.edges[k]; l.classList.toggle('dim', e.a !== i && e.b !== i); l.classList.toggle('hot', e.a === i || e.b === i); });
      shapes.forEach((r) => r.classList.toggle('sel', r.classList.contains(reg[i])));
    },
    light(ids) { const on = new Set(ids); dots.forEach((d, k) => { d.classList.toggle('sel', on.has(k)); d.classList.toggle('dim', on.size > 0 && !on.has(k)); }); lines.forEach((l, k) => { const e = g.edges[k]; l.classList.toggle('hot', on.has(e.a) && on.has(e.b)); l.classList.toggle('dim', on.size > 0 && !(on.has(e.a) && on.has(e.b))); }); },
    region(key) {
      dots.forEach((d, k) => d.classList.toggle('dim', reg[k] !== key)); lines.forEach((l, k) => { const e = g.edges[k]; l.classList.toggle('dim', reg[e.a] !== key && reg[e.b] !== key); l.classList.toggle('hot', reg[e.a] === key || reg[e.b] === key); });
      shapes.forEach((r) => { r.classList.toggle('sel', r.classList.contains(key)); r.classList.toggle('dim', !r.classList.contains(key)); });
    } };
}
// "In the brain" links from anywhere: the Ask screen opens with the brain open and that one thing picked.
let mapTarget = null, focusProject = null;
async function showOnMap(kind, id) { mapTarget = { kind, id, at: Date.now() }; mapWasOpen = true; await goSection('search', ''); }
const notify = createNotify({ h, request, act, notice, clearNotices });
const speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const showMenu = menuScreen({ h, main, request, go: (name) => goSection(name), signOut, notifyState: () => notify.state() });
const showNotifications = () => { main.replaceChildren(h('div', { class: 'screen-head' }, h('h1', {}, 'Notifications')), notify.section()); };
// What the brain shows, read without waiting its turn behind other requests or holding them up, so a save is never kept waiting by it. Only a session that has to be renewed first goes the usual way.
async function quiet(path) { const r = await once(path, {}); return r.status === 200 ? r.data : request(path); }
async function quietGraph(fresh) {
  if (!fresh && graph && Date.now() - graph.at < 600000) return graph.data;
  const data = await quiet('/api/links');
  graph = { at: Date.now(), data }; return data;
}
const todayBrain = createTodayBrain({ h, prettyDate, graph: quietGraph, regions: (g) => layout(g.nodes, g.edges).reg, open: (n) => openHit(n),
  flat: (g, onNode, onClear) => { const { pos, reg } = layout(g.nodes, g.edges); return flatBrain(g, pos, reg, onNode, onClear, onClear); } });
const todayScreen = createToday({ mountBrain: todayBrain.mount, related: (id) => quiet(`/api/memory?related=${encodeURIComponent(id)}`), openHit: (r) => openHit(r), h, main, request, act, notice, clearNotices, today, prettyDate, toggleMic, speech, queueFit, mark,
  rescue: { read: () => { try { const r = JSON.parse(sessionStorage.getItem(RESCUE_TODAY) || 'null'); return r && typeof r.text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r : null; } catch { return null; } }, clear: clearRescueToday },
  openPipeline: (view) => goSection('pipeline', view), openMenu: () => goSection('menu'), openNew: () => goSection('new'), openPosts: () => goSection('posts'), openNotes: () => goSection('notes') });
const newScreen = createNew({ h, main, request, notice, clearNotices, fail, mark, go: (name) => goSection(name), findNow: (...a) => findNow(...a) });
// A search result opens its own item, always through goSection so unsaved text is asked about first. how: { edit, status } for a Pipeline row.
async function openHit(r, how = {}) {
  if (r.kind === 'entry') return goSection('log', r.date.slice(0, 7));
  if (r.kind === 'pipeline') return goSection('pipeline', { view: r.type, open: r.id, ...how });
  if (r.kind === 'note') { if (await goSection('notes')) await openExisting('note', r.id); return; }
  focusProject = r.id; if (!(await goSection('projects'))) focusProject = null;
}
const searchScreen = createSearch({ h, main, request, typeLabel: TYPE_LABEL, prettyDate, openHit, goSearch: () => goSection('search', ''), mapSection });
const shell = createShell({ h, go: (name, view) => goSection(name, view), signOut });
const pipeline = createPipeline({ h, main, request, act, notice, clearNotices, confirmBox, sectionTabs, today, queueFit });
let graph = null; // { at, data }: what the brain shows, kept for a minute so opening Ask again is instant
let mapWasOpen = false; // an "In the brain" link opens it on the Ask screen; otherwise it is open beside the answer from 1200px wide, and closed under it below that
const BESIDE = matchMedia('(min-width:1200px)');
// -> { el, pick(kind, id): show that one thing, light(sources): light what an answer came from ([] for nothing) }
function mapSection() {
  const box = h('div', { class: 'map-box' });
  let loaded = false, now = null, lit = []; // now: what is drawn, { g, view, pickNode }
  const WHY = { project: 'same project', mention: 'mentions', week: 'same week', similar: 'similar meaning' };
  const draw = async (g) => {
    if (!g.nodes.length) { box.replaceChildren(h('p', { class: 'meta' }, 'Nothing to connect yet.')); return; }
    const { pos, reg } = layout(g.nodes, g.edges); const info = h('div', { class: 'map-info', 'aria-live': 'polite' }), chips = h('div', { class: 'region-chips' });
    let view = null;
    const pickNothing = () => { view.clear(); info.replaceChildren(); chips.querySelectorAll('.on').forEach((c) => c.classList.remove('on')); };
    const pickNode = (i) => {
      pickNothing(); const n = g.nodes[i]; const near = g.edges.filter((e) => e.a === i || e.b === i).map((e) => ({ j: e.a === i ? e.b : e.a, kind: e.kind }));
      view.node(i, new Set([i, ...near.map((x) => x.j)]));
      info.replaceChildren(
        h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, n.kind === 'entry' ? TYPE_LABEL[n.type] : n.kind === 'note' ? 'Note' : n.kind === 'pipeline' ? 'Pipeline' : 'Project'), h('span', { class: 'meta' }, REGIONS[reg[i]].name), n.date ? h('span', { class: 'meta' }, n.date.length === 10 ? prettyDate(n.date) : n.date) : null),
        h('p', { class: 'entry-title' }, n.label), n.snippet ? h('p', { class: 'meta' }, n.snippet) : null,
        h('button', { class: 'btn', type: 'button', onclick: () => { if (n.kind === 'entry') goSection('log', n.date.slice(0, 7)); else if (n.kind === 'note') openExisting('note', n.id); else if (n.kind === 'pipeline') goSection('pipeline'); else { focusProject = n.id; goSection('projects'); } } }, n.kind === 'entry' ? 'Open in the log' : n.kind === 'note' ? 'Open the note' : n.kind === 'pipeline' ? 'Open the Pipeline' : 'Open the project'),
        near.length ? h('ul', { class: 'map-near' }, near.map((x) => h('li', {}, h('button', { class: 'linklike', type: 'button', onclick: () => pickNode(x.j) }, g.nodes[x.j].label), h('span', { class: 'meta' }, ` ${WHY[x.kind]}, ${REGIONS[reg[x.j]].name.toLowerCase()}`)))) : h('p', { class: 'meta' }, 'Nothing connects to this yet.'));
    };
    const pickRegion = (key) => {
      pickNothing(); view.region(key); chips.querySelector(`.${key}`).classList.add('on'); const inside = g.nodes.map((_, i) => i).filter((i) => reg[i] === key);
      info.replaceChildren(h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, REGIONS[key].name), h('span', { class: 'meta' }, `${REGIONS[key].does}, ${inside.length} ${inside.length === 1 ? 'memory' : 'memories'}`)),
        inside.length ? h('ul', { class: 'map-near' }, inside.slice(0, 40).map((i) => h('li', {}, h('button', { class: 'linklike', type: 'button', onclick: () => pickNode(i) }, g.nodes[i].label)))) : h('p', { class: 'meta' }, 'Nothing stored here yet.'));
    };
    for (const key of Object.keys(REGIONS)) chips.append(h('button', { class: `chip ${key}`, type: 'button', onclick: () => pickRegion(key) }, REGIONS[key].name.replace(' lobe', '')));
    // the 3D brain when the phone can do WebGL, otherwise the flat one
    let tools = null, board = null;
    try {
      const { createBrain } = await import('/admin/brain3d.mjs'); const canvas = h('canvas', { class: 'brain3d', tabindex: 0, role: 'img', 'aria-label': 'A 3D brain holding your memories. Drag to turn it, pinch to zoom, tap a dot or a lobe.' });
      const nodes3 = g.nodes.map((n, i) => ({ region: reg[i], kind: n.kind, degree: n.degree, week: n.type === 'week' }));
      board = h('div', { class: 'brain3d-wrap' }, canvas); box.replaceChildren(board);
      const api = await createBrain(canvas, { nodes: nodes3, edges: g.edges, onNode: pickNode, onRegion: pickRegion, onClear: pickNothing });
      if (!api) throw new Error('no webgl');
      view = { el: board, clear: () => api.clear(), node: (i) => api.select(i), region: (k) => api.focus(k), light: (ids) => api.light(ids) };
      let cut = false; tools = h('div', { class: 'brain-tools' },
        h('button', { class: 'btn', type: 'button', onclick: (ev) => { cut = !cut; api.cut(cut); ev.currentTarget.textContent = cut ? 'Close it' : 'Cut open'; if (cut) pickRegion('hippocampus'); } }, 'Cut open'),
        h('button', { class: 'btn', type: 'button', onclick: () => { cut = false; api.cut(false); tools.firstChild.textContent = 'Cut open'; api.reset(); pickNothing(); } }, 'Reset view'));
    } catch { board = null; }
    if (!board) { const flat = flatBrain(g, pos, reg, pickNode, pickRegion, () => { if (view) pickNothing(); }); view = flat; box.replaceChildren(flat.el); }
    box.append(...[tools, chips, info, h('p', { class: 'meta map-key' }, `${g.nodes.length} things, ${g.edges.length} connections`)].filter(Boolean));
    now = { g, view, pickNode }; applyLight();
    find();
  };
  const applyLight = () => { if (now) now.view.light(lit.map((s) => now.g.nodes.findIndex((n) => n.kind === s.kind && n.id === s.id)).filter((i) => i >= 0)); };
  const find = () => {
    const want = mapTarget; mapTarget = null; const { g, pickNode } = now;
    if (want && Date.now() - want.at < 15000) {
      const i = g.nodes.findIndex((n) => n.kind === want.kind && n.id === want.id);
      if (i >= 0) { pickNode(i); if (!BESIDE.matches) el.scrollIntoView({ block: 'start' }); } else notice('warn', 'That is not in the brain: it holds your 120 newest log entries, published notes, your projects and your applications.');
    }
  };
  const load = async () => {
    loaded = true; box.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
    try { if (!graph || mapTarget || Date.now() - graph.at > 60000) graph = { at: Date.now(), data: await request('/api/links') }; await draw(graph.data); } catch (e) { loaded = false; box.replaceChildren(h('p', { class: 'meta' }, e.message)); }
  };
  const el = h('details', { class: 'map-details', ontoggle: (ev) => { mapWasOpen = ev.currentTarget.open; if (mapWasOpen && !loaded) load(); } }, h('summary', {}, 'Brain'), box);
  if (mapWasOpen || BESIDE.matches) { el.open = true; load(); }
  return { el,
    pick(kind, id) { mapTarget = { kind, id, at: Date.now() }; if (now) { el.open = true; find(); } else if (!el.open) el.open = true; }, // still loading: draw() picks it
    light(sources) { lit = sources; applyLight(); } };
}
const leaveDraft = async () => !logDirty() || confirmBox('You have an unsaved daily log. Leave and lose it?', 'Discard it').then((ok) => { if (ok) { log.draft.text = ''; clearRescueLog(); } return ok; }); // Full log's month picker

function toggleMic(btn, area, draft, refresh, Speech) {
  if (btn._stop) { btn._stop(); return; }
  // Safari and Chrome end a recognition on their own after a pause, or at once; keep listening until Stop is tapped, and say why if it will not start
  let on = true, rec = null, quick = 0, began = 0;
  const done = () => { on = false; btn._stop = null; btn.setAttribute('aria-pressed', 'false'); btn.textContent = 'Speak'; };
  const start = () => {
    rec = new Speech(); rec.lang = navigator.language || 'en-US'; rec.continuous = true; rec.interimResults = false;
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) { const t = ev.results[i][0].transcript.trim(); if (t) area.value = `${area.value}${area.value && !/\s$/.test(area.value) ? ' ' : ''}${t}`; }
      draft.text = area.value; refresh(); queueFit(); quick = 0;
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return; // onend restarts it
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') notice('warn', 'The microphone is not allowed for this page. You can still tap the microphone on your keyboard.');
      else notice('warn', `Speaking stopped (${e.error}). You can still tap the microphone on your keyboard.`);
      done();
    };
    rec.onend = () => {
      if (!on) return;
      quick = Date.now() - began < 1500 ? quick + 1 : 0;
      if (quick >= 3) { notice('warn', 'Speaking keeps stopping on this device. You can still tap the microphone on your keyboard.'); done(); return; }
      setTimeout(() => { if (on) go(); }, 250);
    };
    go();
  };
  const go = () => { began = Date.now(); try { rec.start(); } catch { setTimeout(() => { if (on) { try { rec.start(); } catch { done(); } } }, 400); } };
  btn._stop = () => { const r = rec; done(); try { r && r.stop(); } catch {} };
  btn.setAttribute('aria-pressed', 'true'); btn.textContent = 'Stop';
  start();
}

// Add: a daily log for any day (Today only writes today's), or something no tool can see, like a competition. The daily text is log.draft, which is what is kept and asked about.
function addForm() {
  const { limits: L, draft } = log, f = { type: 'daily', title: '', facts: '' };
  const type = h('select', { id: 'other-type', onchange: () => { f.type = type.value; swap(); refresh(); } }, log.types.filter((t) => t !== 'week').sort((a, b) => (b === 'daily') - (a === 'daily')).map((t) => h('option', { value: t }, TYPE_LABEL[t])));
  const date = h('input', { type: 'date', id: 'log-date', value: draft.date, max: log.today, oninput: () => { draft.date = date.value; refresh(); } });
  const text = h('textarea', { id: 'log-text', maxlength: L.detail, spellcheck: 'true', oninput: () => { draft.text = text.value; refresh(); } }); text.value = draft.text;
  const mic = speech ? h('button', { class: 'btn', type: 'button', id: 'log-mic', 'aria-pressed': 'false', onclick: () => toggleMic(mic, text, draft, refresh, speech) }, 'Speak') : null;
  const title = h('input', { type: 'text', id: 'other-title', maxlength: L.title, autocomplete: 'off', oninput: () => { f.title = title.value; refresh(); } });
  const facts = h('textarea', { id: 'other-facts', oninput: () => { f.facts = facts.value; } });
  const save = h('button', { class: 'btn primary', type: 'button', id: 'log-save', onclick: () => (f.type === 'daily' ? saveDaily() : act(async () => {
    clearNotices();
    const r = await request('/api/memory', { action: 'add', entry: { type: f.type, date: draft.date, title: f.title, facts: splitFacts(f.facts) } });
    notice('ok', `Added to ${r.month}.`); await reloadLog();
  })) }, 'Save');
  const daily = h('div', { class: 'log-part' }, h('label', { for: 'log-text' }, 'Text'), text), other = h('div', { class: 'log-part' }, h('label', { for: 'other-title' }, 'Title'), title, h('label', { for: 'other-facts' }, 'Facts'), facts);
  const swap = () => { daily.hidden = f.type !== 'daily'; other.hidden = f.type === 'daily'; if (mic) mic.hidden = daily.hidden; };
  const refresh = () => { save.disabled = !date.value || !(f.type === 'daily' ? draft.text : f.title).trim(); };
  swap(); refresh();
  return { refresh, el: h('div', { class: 'log-form' }, h('div', { class: 'two' }, h('div', {}, h('label', { for: 'other-type' }, 'Type'), type), h('div', {}, h('label', { for: 'log-date' }, 'Date'), date)), daily, other, h('div', { class: 'actions' }, save, mic)) };
}
const splitFacts = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);

const MARK_LABEL = { decisions: 'Decided', blockers: 'Blocked', lessons: 'Learned' };
function markLines(m) { // what was pulled out of a daily recap: decisions, blockers, lessons, to-dos
  if (!m) return null;
  const rows = [...['decisions', 'blockers', 'lessons'].flatMap((k) => m[k].map((t) => [MARK_LABEL[k], t])), ...m.todos.map((t) => [t.done ? 'Done' : 'To do', t.text])];
  return rows.length ? h('ul', { class: 'entry-marks' }, rows.map(([k, t]) => h('li', {}, h('span', { class: 'meta' }, `${k} `), t))) : null;
}
function entryCard(e) {
  if (log.edit === e.id) return editCard(e);
  return h('article', { class: 'entry', 'data-id': e.id },
    h('div', { class: 'entry-top' }, h('span', { class: `badge t-${e.type}` }, TYPE_LABEL[e.type]), e.repo ? h('span', { class: 'meta' }, e.repo.split('/')[1]) : null, e.source === 'github' ? h('span', { class: 'meta' }, 'from GitHub') : e.source === 'auto' ? h('span', { class: 'meta' }, 'written for you') : null, e.edited ? h('span', { class: 'meta' }, 'edited') : null),
    e.type === 'daily' ? null : h('p', { class: 'entry-title' }, e.title),
    e.facts.length ? h('ul', { class: 'entry-facts' }, e.facts.map((f) => h('li', {}, f))) : null,
    e.detail && e.type === 'daily' ? h('p', { class: 'entry-title entry-said' }, e.detail) : null,
    markLines(e.marks),
    e.detail && e.type !== 'daily' ? h('details', { class: 'entry-detail' }, h('summary', {}, 'Source text'), h('p', {}, e.detail)) : null,
    e.links.length ? h('p', { class: 'entry-links' }, e.links.map((l, i) => h('a', { href: l, target: '_blank', rel: 'noopener' }, e.links.length > 1 ? `Link ${i + 1}` : 'Link'))) : null,
    h('div', { class: 'entry-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => { log.edit = e.id; drawLog(); } }, 'Edit'),
      h('button', { class: 'btn', type: 'button', onclick: () => showOnMap('entry', e.id) }, 'In the brain'),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await confirmBox('Delete this entry? It is hidden here and the daily capture will not add it back.', 'Delete')) act(async () => { clearNotices(); const r = await request('/api/memory', { action: 'delete', month: log.month, sha: log.sha, id: e.id }); log.sha = r.sha; log.entries = r.entries; drawLog(); }); } }, 'Delete')));
}
function editCard(e) {
  const f = { title: e.title, facts: e.facts.join('\n'), detail: e.detail, type: e.type };
  const title = h('input', { type: 'text', maxlength: log.limits.title, 'aria-label': 'Title', oninput: () => { f.title = title.value; refresh(); } });
  title.value = f.title;
  const facts = h('textarea', { 'aria-label': 'Facts, one per line', oninput: () => { f.facts = facts.value; } }); facts.value = f.facts;
  const detail = h('textarea', { 'aria-label': 'Details', maxlength: log.limits.detail, oninput: () => { f.detail = detail.value; } }); detail.value = f.detail;
  const type = h('select', { 'aria-label': 'Type', onchange: () => { f.type = type.value; } }, log.types.map((t) => h('option', { value: t, selected: t === f.type }, TYPE_LABEL[t])));
  const save = h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => {
    clearNotices();
    const r = await request('/api/memory', { action: 'edit', month: log.month, sha: log.sha, id: e.id, patch: { title: f.title, facts: splitFacts(f.facts), detail: f.detail, type: f.type } });
    log.sha = r.sha; log.entries = r.entries; log.edit = null; drawLog();
  }) }, 'Save');
  const refresh = () => { save.disabled = !f.title.trim(); }; refresh();
  return h('article', { class: 'entry editing', 'data-id': e.id }, h('label', {}, 'Type', type), h('label', {}, 'Title', title), h('label', {}, 'Facts (one per line)', facts), h('label', {}, 'Details', detail),
    h('div', { class: 'actions' }, save, h('button', { class: 'btn', type: 'button', onclick: () => { log.edit = null; drawLog(); } }, 'Cancel')));
}
const saveDaily = () => act(async () => {
  clearNotices();
  const { text, date } = log.draft;
  const r = await request('/api/memory', { action: 'add', entry: { type: 'daily', date, detail: text } });
  log.draft.text = ''; clearRescueLog(); notice('ok', `Saved to your log for ${prettyDate(date)}.`);
  await showLog(r.month);
});
// Starts one of the drafts repo's jobs (Capture now, Find now) and follows it; a second tap while one is going follows that one instead of starting another.
async function runNow(kind, label, btn, idle, onDone) {
  if (btn.disabled || ended) return;
  btn.disabled = true; btn.textContent = 'Working…';
  try {
    let after;
    try { after = (await request('/api/sync', { action: kind })).after; } catch (e) {
      if (e.code !== 'already_running') throw e;
      after = e.data.after; notice('warn', 'It was already running. Following that run.');
    }
    await follow(kind, label, after, onDone);
  } catch (e) { fail(e); } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = idle; } }
}
const captureNow = (btn, idle, onDone) => runNow('memory', 'Capture', btn, idle, onDone);
const findNow = (btn, idle, onDone) => runNow('find', 'Search', btn, idle, onDone);

/* ---------- posts: stories the memory thinks are worth a post ---------- */
const POST_BADGE = { new: 'Worth a post', answered: 'Answered', drafted: 'Draft ready' };
const CHECK_NOTE = { none: 'Nothing worth posting', 'below-bar': 'Nothing strong enough yet', candidate: 'Found a story worth a post' };
const postsCount = (candidates) => window.dispatchEvent(new CustomEvent('cortex:posts-count', { detail: postsWaiting(candidates) }));
async function showPosts() {
  mark('posts');
  main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
  let d;
  try { d = await request('/api/posts'); } catch (e) { return main.replaceChildren(h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: showPosts }, 'Try again')); }
  let drafts = {};
  try { const r = JSON.parse(sessionStorage.getItem(RESCUE_POSTS) || 'null'); if (r && typeof r === 'object') { drafts = Object.fromEntries(Object.entries(r).filter(([id, t]) => typeof t === 'string' && d.candidates.some((c) => c.id === id.replace(/^(text|comment):/, '') && c.status !== 'skipped' && c.status !== 'posted'))); clearRescuePosts(); if (Object.keys(drafts).length) notice('warn', 'Your unsaved answers from before were restored. Save them to keep them.'); } } catch { /* ignore */ }
  posts = { ...d, drafts };
  drawPosts();
}
const reloadPosts = async () => { const keep = posts && posts.drafts; await showPosts(); if (keep && posts) { posts.drafts = { ...posts.drafts, ...keep }; drawPosts(); } };
// Your profile and the posts you already made, pasted once, so suggestions and drafts fit what is already there.
function linkedinCard() {
  const LL = posts.linkedinLimits, saved = posts.linkedin; let list = [...saved.posts];
  const profile = h('textarea', { id: 'li-profile', rows: 6, maxlength: LL.profile, 'aria-label': 'Your LinkedIn profile: headline and About' }); profile.value = saved.profile;
  const date = h('input', { type: 'date', id: 'li-date', max: today(), 'aria-label': 'Date you posted' }), text = h('textarea', { id: 'li-text', rows: 5, maxlength: LL.text, 'aria-label': 'The post, as you posted it' }), note = h('input', { type: 'text', id: 'li-note', maxlength: LL.note, 'aria-label': 'The story behind it (optional)' });
  const rows = h('div'), save = h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => { clearNotices(); const r = await request('/api/posts', { action: 'linkedin', sha: saved.sha, profile: profile.value, posts: list.map(({ date: d, text: t, note: n }) => ({ date: d, text: t, note: n })) }); posts.linkedin = r.linkedin; drawPosts(); document.getElementById('li-details').open = true; notice('ok', 'Saved your LinkedIn notes.'); }) }, 'Save');
  const add = h('button', { class: 'btn', type: 'button', onclick: () => { if (!date.value || !text.value.trim()) return notice('warn', 'A past post needs a date and its text.'); list = [{ date: date.value, text: text.value.trim(), note: note.value.trim() }, ...list].sort((x, y) => (x.date < y.date ? 1 : -1)); text.value = ''; note.value = ''; draw(); } }, 'Add this post');
  const draw = () => {
    rows.replaceChildren(...list.map((p, i) => h('div', { class: 'entry' }, h('p', { class: 'entry-title' }, `${prettyDate(p.date)}: ${p.text.length > 140 ? `${p.text.slice(0, 139)}…` : p.text}`), p.note ? h('p', { class: 'meta' }, p.note) : null, h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => { list.splice(i, 1); draw(); } }, 'Remove')))));
    save.disabled = false;
  };
  draw();
  return h('details', { class: 'entry-detail', id: 'li-details' }, h('summary', {}, `Your LinkedIn (${saved.posts.length} past ${saved.posts.length === 1 ? 'post' : 'posts'})`),
    h('label', { class: 'story-q', for: 'li-profile' }, 'Profile'), profile,
    h('p', { class: 'story-q' }, 'Past posts'), rows,
    h('label', { class: 'story-q', for: 'li-date' }, 'Date'), date, h('label', { class: 'story-q', for: 'li-text' }, 'Post'), text, h('label', { class: 'story-q', for: 'li-note' }, 'Story'), note, h('div', { class: 'actions' }, add),
    h('div', { class: 'actions' }, save));
}
function drawPosts() {
  const { review, candidates, limits: L } = posts;
  postsCount(candidates);
  const live = candidates.filter((c) => c.status !== 'skipped' && c.status !== 'posted'), skipped = candidates.filter((c) => c.status === 'skipped'), posted = candidates.filter((c) => c.status === 'posted');
  const r = review.result;
  const status = r ? h('p', { class: 'meta' }, h('strong', {}, `${CHECK_NOTE[r.kind]}. `), `Last checked ${prettyDate(r.at.slice(0, 10))}. `, r.kind === 'candidate' ? '' : r.reason)
    : h('p', { class: 'meta' }, 'Not checked yet.');
  const refreshers = [];
  refreshButtons = () => refreshers.forEach((f) => f());
  const run = (body, ok) => act(async () => { clearNotices(); const res = await request('/api/posts', { sha: posts.sha, ...body }); posts.sha = res.sha; posts.candidates = res.candidates; for (const k of ['text', 'comment']) delete posts.drafts[`${k}:${body.id}`]; drawPosts(); if (ok) notice('ok', ok); });
  const copyBtn = (label, get, said) => h('button', { class: 'btn', type: 'button', onclick: async () => { const t = get(); if (!t) return notice('warn', 'There is nothing to copy yet.'); if (await copyText(t)) notice('ok', said); else notice('warn', 'Your browser would not copy it. Select the text and copy it by hand.'); } }, label);
  const draftCard = (c) => {
    const d = c.draft, tk = `text:${c.id}`, ck = `comment:${c.id}`;
    const post = h('textarea', { id: `post-${c.id}`, class: 'post-text', rows: 12, maxlength: L.post, 'aria-label': 'The post', oninput: () => { track(tk, post.value, d.text); } });
    const comment = h('textarea', { id: `comment-${c.id}`, class: 'post-comment', rows: 3, maxlength: L.comment, 'aria-label': 'First comment, where your links go', oninput: () => { track(ck, comment.value, d.comment); } });
    post.value = posts.drafts[tk] ?? d.text; comment.value = posts.drafts[ck] ?? d.comment;
    const count = h('span', { class: 'meta' }, '');
    const track = (k, v, saved) => { if (v === saved) delete posts.drafts[k]; else posts.drafts[k] = v; refresh(); };
    const save = h('button', { class: 'btn primary', type: 'button', onclick: () => run({ action: 'edit-draft', id: c.id, text: post.value, comment: comment.value }, 'Saved your edits.') }, 'Save my edits');
    const refresh = () => { count.textContent = `${post.value.length} / ${L.post}`; save.disabled = post.value === d.text && comment.value === d.comment; done.disabled = !save.disabled || !post.value.trim(); };
    const done = h('button', { class: 'btn', type: 'button', onclick: () => run({ action: 'posted', id: c.id }, 'Marked as posted.') }, 'I posted it');
    refreshers.push(refresh);
    const again = h('button', { class: 'btn', type: 'button', onclick: async () => { if (await confirmBox('Throw this draft away? The next run writes a new one from your answer.', 'Write again')) run({ action: 'redraft', id: c.id }, 'It will be rewritten on the next run. Press Write draft to do it now.'); } }, 'Write again');
    const skip = h('button', { class: 'btn', type: 'button', onclick: async () => { if (await confirmBox('Mark this as not a post? It moves to Skipped, where you can bring it back.', 'Not a post')) run({ action: 'skip', id: c.id }); } }, 'Not a post');
    const pic = posts.pictures.includes(c.id) ? h('figure', { class: 'post-pic' }, h('img', { src: `/api/posts?image=${encodeURIComponent(c.id)}`, alt: 'A screenshot of the live demo, to attach to the post' }), h('figcaption', { class: 'meta' }, 'A picture of the live demo for the post. ', h('a', { href: `/api/posts?image=${encodeURIComponent(c.id)}`, download: '' }, 'Download image'))) : null;
    const el = h('article', { class: 'entry story drafted', 'data-id': c.id },
      h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, 'Draft ready'), h('span', { class: 'meta' }, `${d.edited ? 'edited by you' : 'first draft'}, ${prettyDate(d.created.slice(0, 10))}`)),
      h('h3', { class: 'story-title' }, c.title),
      h('label', { class: 'story-q', for: `post-${c.id}` }, 'Post'), post, count,
      pic,
      h('label', { class: 'story-q', for: `comment-${c.id}` }, 'First comment'), comment,
      h('div', { class: 'actions' }, save, copyBtn('Copy post', () => post.value, 'Post copied.'), copyBtn('Copy first comment', () => comment.value, 'First comment copied.'), done),
      h('div', { class: 'actions' }, again, skip));
    refresh(); return el;
  };
  const card = (c) => {
    if (c.status === 'drafted') return draftCard(c);
    const saved = c.answer, text = h('textarea', { id: `answer-${c.id}`, maxlength: L.answer, 'aria-label': `Your answer: ${c.question}`, oninput: () => { const t = text.value; if (t === saved) delete posts.drafts[c.id]; else posts.drafts[c.id] = t; count.textContent = `${t.length} / ${L.answer}`; refresh(); } });
    text.value = posts.drafts[c.id] ?? saved;
    const count = h('span', { class: 'meta' }, `${text.value.length} / ${L.answer}`);
    const save = h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => { clearNotices(); const res = await request('/api/posts', { action: 'answer', sha: posts.sha, id: c.id, answer: text.value }); posts.sha = res.sha; posts.candidates = res.candidates; delete posts.drafts[c.id]; drawPosts(); notice('ok', 'Saved your answer.'); }) }, 'Save my answer');
    const refresh = () => { save.disabled = text.value.trim() === saved.trim(); }; refreshers.push(refresh); refresh();
    const skip = h('button', { class: 'btn', type: 'button', onclick: async () => { if (await confirmBox('Mark this as not a post? It moves to Skipped, where you can bring it back.', 'Not a post')) act(async () => { clearNotices(); const res = await request('/api/posts', { action: 'skip', sha: posts.sha, id: c.id }); posts.sha = res.sha; posts.candidates = res.candidates; delete posts.drafts[c.id]; drawPosts(); }); } }, 'Not a post');
    return h('article', { class: 'entry story', 'data-id': c.id },
      h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, POST_BADGE[c.status]), h('span', { class: 'meta' }, `scored ${c.score} of 10`)),
      h('h3', { class: 'story-title' }, c.title),
      h('ul', { class: 'entry-facts' }, c.why.map((w) => h('li', {}, w))),
      h('details', { class: 'entry-detail story-evidence' }, h('summary', {}, `What it is based on (${c.entries.length})`),
        c.entries.map((e) => h('div', { class: 'ev' }, h('p', { class: 'meta' }, `${prettyDate(e.date)} · ${TYPE_LABEL[e.type]}${e.repo ? ` · ${e.repo.split('/')[1]}` : ''}`), h('p', {}, e.title),
          e.facts.length ? h('ul', { class: 'entry-facts' }, e.facts.map((f) => h('li', {}, f))) : null,
          e.links.length ? h('p', { class: 'entry-links' }, e.links.map((l, i) => h('a', { href: l, target: '_blank', rel: 'noopener' }, e.links.length > 1 ? `Link ${i + 1}` : 'Link'))) : null))),
      h('label', { class: 'story-q', for: `answer-${c.id}` }, c.question), text, count,
      h('div', { class: 'actions' }, save, c.status === 'answered' ? h('button', { class: 'btn', type: 'button', id: `write-${c.id}`, onclick: (ev) => captureNow(ev.currentTarget, 'Write draft', async () => { if (posts && !postsDirty()) await showPosts(); return 'The draft is ready.'; }) }, 'Write draft') : null, skip));
  };
  main.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Posts'), h('div', { class: 'bar-actions' }, h('button', { class: 'btn', type: 'button', id: 'check-now', onclick: (ev) => captureNow(ev.currentTarget, 'Check now', async () => { if (posts && !postsDirty()) await showPosts(); return 'The list is up to date.'; }) }, 'Check now'))),
    status,
    ...(live.length ? live.map(card) : [h('p', { class: 'meta empty' }, 'No stories right now.')]),
    ...(posted.length ? [h('details', { class: 'entry-detail skipped posted-list' }, h('summary', {}, `Posted (${posted.length})`), posted.map((c) => h('div', { class: 'entry' }, h('p', { class: 'entry-title' }, c.title), h('p', { class: 'meta' }, `Posted ${prettyDate(c.postedAt.slice(0, 10))}`), h('details', { class: 'entry-detail' }, h('summary', {}, 'The post'), h('p', { class: 'post-copy' }, c.draft.text)), h('div', { class: 'entry-actions' }, copyBtn('Copy post', () => c.draft.text, 'Post copied.'), h('button', { class: 'btn', type: 'button', onclick: () => run({ action: 'unpost', id: c.id }) }, 'Not posted after all')))))] : []),
    linkedinCard(),
    ...(skipped.length ? [ h('details', { class: 'entry-detail skipped' }, h('summary', {}, `Skipped (${skipped.length})`), skipped.map((c) => h('div', { class: 'entry' }, h('p', { class: 'entry-title' }, c.title), h('div', { class: 'entry-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => act(async () => { clearNotices(); const res = await request('/api/posts', { action: 'restore', sha: posts.sha, id: c.id }); posts.sha = res.sha; posts.candidates = res.candidates; drawPosts(); }) }, 'Bring back')))))] : []));
  queueFit();
}

/* ---------- sync now: start the workflows, show how they get on ---------- */
let syncBusy = false;
const runLink = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener' }, text);
// Watches one workflow run from the first run after `after`. Dismissing the notice stops the watching, not the run.
async function follow(kind, label, after, onSuccess) {
  const msg = h('span');
  const el = notice('warn keep', msg);
  const show = (cls, ...kids) => { if (!el.isConnected) return; el.className = `notice ${cls}`; msg.replaceChildren(...kids); };
  show('warn keep', `${label}: waiting for GitHub to start it…`);
  const deadline = Date.now() + 15 * 60 * 1000;
  while (el.isConnected && !ended) {
    let run;
    try { ({ run } = await request(`/api/sync?w=${kind}&after=${after}`)); } catch (e) { el.remove(); throw e; }
    if (run && (run.state === 'queued' || run.state === 'running')) show('warn keep', `${label}: ${run.state === 'queued' ? 'waiting for GitHub to start it' : 'running'}… `, runLink(run.url, 'View run'));
    else if (run && run.state === 'success') {
      let extra = '';
      try { extra = onSuccess ? await onSuccess() : ''; } catch { extra = 'The projects could not be reloaded; press Refresh.'; }
      show('ok', `${label} finished. ${extra} `, runLink(run.url, 'View run'));
      return run;
    } else if (run) { show('err', `${label} ${run.state === 'cancelled' ? 'was cancelled' : 'failed'}. `, runLink(run.url, 'See what went wrong')); return run; }
    if (Date.now() > deadline) { show('err', `${label} has not finished after 15 minutes. `, runLink(ACTIONS_URL, 'Check GitHub')); return null; }
    await sleep(POLL_MS);
  }
  return null;
}
async function syncNow() {
  if (syncBusy || ended) return;
  const known = new Set(pj.list.map((p) => p.slug));
  const showButton = () => { const b = $('#sync-now'); if (b) { b.disabled = syncBusy; b.textContent = syncBusy ? 'Syncing…' : 'Sync now'; } };
  syncBusy = true; showButton();
  try {
    let after;
    try { after = (await request('/api/sync', { action: 'sync' })).after; } catch (e) {
      if (e.code !== 'already_running') throw e;
      after = e.data.after; notice('warn', 'A sync was already running. Following that one.');
    }
    const run = await follow('sync', 'Sync', after, async () => {
      const d = await request('/api/projects');
      const added = d.projects.filter((p) => !known.has(p.slug));
      if (pj && !pjDirty()) { pj = { sha: d.sha, origin: d.origin, list: d.projects, orig: pjSnap(d.projects), open: new Set([...pj.open, ...added.map((p) => p.slug)]) }; drawProjects(); }
      const edits = pj && pjDirty() && added.length ? ' Your unsaved edits are still here; saving will ask you to load the new ones first.' : '';
      return (added.length ? `Added: ${added.map((p) => p.name).join(', ')}.` : 'Nothing new.') + edits;
    });
    if (run && run.state === 'success') await follow('readme', 'GitHub README', (await request('/api/sync', { action: 'readme' })).after);
  } catch (e) { fail(e); } finally { syncBusy = false; showButton(); }
}

/* ---------- is it really live? ---------- */
async function fetchText(url) {
  try { const r = await fetch(`${url}?_=${Date.now()}`, { cache: 'no-store' }); return { status: r.status, text: r.ok ? await r.text() : '' }; } catch { return { status: 0, text: '' }; }
}
async function isLive(j) {
  if (j.mode === 'home') { const page = await fetchText('/'); return page.status === 200 && page.text.includes(homeCopy(j.paragraphs)); }
  if (j.mode === 'projects') { // the saved list, rendered exactly as the build renders it
    const page = await fetchText('/projects.html');
    return page.status === 200 && (j.items.length ? page.text.includes(j.items.map((p) => projectItem(p, { page: p.page === 'published' })).join('\n')) : !page.text.includes('<li id='));
  }
  const space = j.space || 'notes'; // a project page is linked from the Projects page, a note from the Notes page
  const [page, list] = [await fetchText(`/${space}/${j.slug}.html`), await fetchText(space === 'projects' ? '/projects.html' : '/notes.html')];
  const linked = list.text.includes(`href="/${space}/${j.slug}.html"`);
  if (j.mode === 'gone') return page.status === 404 && list.status === 200 && !linked;
  // the page must hold THIS version: same rendering as the build, not just "the URL loads"
  return page.status === 200 && linked
    && page.text.includes(`<h1 class="note-title">${inline(j.title)}</h1>`)
    && page.text.includes(`datetime="${j.date}"`)
    && page.text.includes(renderBody(j.body));
}
function track(j) {
  const link = j.mode === 'projects' ? '/projects.html' : j.mode === 'home' ? '/' : `/${j.space || 'notes'}/${j.slug}.html`;
  const el = notice('info keep', `${j.verb}. Waiting for the site to rebuild…`);
  const set = (cls, ...kids) => { el.className = `notice ${cls} keep`; el.replaceChildren(...kids.flat(), h('button', { class: 'linklike x', type: 'button', onclick: () => el.remove() }, 'Dismiss')); };
  (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < VERIFY_MS) {
      if (await isLive(j)) {
        return set('ok', j.mode !== 'gone' ? [`${j.verb} and live: `, h('a', { href: link, target: '_blank', rel: 'noopener' }, link)] : [`${j.verb}. The page, list entry and sitemap entry are gone from the site.`]);
      }
      await sleep(POLL_MS);
    }
    set('err', `Not live after ${VERIFY_MS >= 60000 ? `${Math.round(VERIFY_MS / 60000)} minutes` : `${Math.round(VERIFY_MS / 1000)} seconds`}. The build may have failed or still be queued. `, h('a', { href: ACTIONS_URL, target: '_blank', rel: 'noopener' }, 'Check the Actions page'), '.');
  })();
}

/* ---------- sign out ---------- */
async function signOut() {
  if (isDirty() && !ended && !(await confirmBox('You have unsaved changes. Sign out and lose them?', 'Sign out'))) return;
  let revoked = false;
  try { revoked = (await request('/api/auth/logout', {})).revoked; } catch { /* cookie is cleared server side when reachable */ }
  closeEditor(); pj = null; home = null; log = null; posts = null; todayScreen.close(); ended = true; clearRescuePj(); clearRescueHome(); clearRescueLog(); clearRescueToday(); clearRescuePosts(); clearNotices();
  shell.who(''); shell.out();
  main.replaceChildren(h('h1', {}, 'Signed out'),
    h('p', { class: 'lead' }, revoked ? 'The GitHub token was revoked and this browser was signed out.' : 'This browser was signed out, but GitHub did not confirm the revoke. You can remove the app at github.com/settings/apps/authorizations.'),
    h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in'));
}

/* ---------- start ---------- */
// Where a link, a notification or the Share menu sends you: go is a screen ("posts", "new", "pipeline", "pipeline:hackathons") or "capture", Today with the cursor in the log box
async function launch(go, shared) {
  const [section, view] = String(go).split(':');
  if (section === 'capture') {
    if (current.name !== 'today' || ed) await goSection('today');
    if (current.name === 'today') todayScreen.focus(shared); // not when you chose to stay where you were
    return;
  }
  if (section !== 'menu') return goSection(section, view);
}
(async function boot() {
  try {
    const me = await request('/api/notes?op=me');
    shell.who(me.user.login);
  } catch { shell.out(); main.replaceChildren(h('h1', {}, 'Signed out'), h('p', { class: 'lead' }, 'Your session ended.'), h('a', { class: 'btn primary', href: '/api/auth/login' }, 'Sign in')); return; }
  let rescue = null;
  try { rescue = JSON.parse(localStorage.getItem(RESCUE) || 'null'); } catch { /* ignore */ }
  const restoring = !!(rescue && rescue.f) || [RESCUE_LOG, RESCUE_POSTS, RESCUE_HOME, RESCUE_PJ].some((k) => sessionStorage.getItem(k)); // text kept from before: its own screen opens, not Today
  if (rescue && rescue.f) {
    startEditor(rescue, true);
    notice('warn', 'Your unsaved text from before was restored. Save or publish it to keep it.');
  } else if (!restoring) await todayScreen.show(); // Today restores its own unsaved log text
  if (matchMedia('(min-width:900px)').matches) request('/api/posts').then((d) => postsCount(d.candidates)).catch(() => {}); // the sidebar's count; a phone reads it when Menu opens
  if (sessionStorage.getItem(RESCUE_LOG)) { await showLog(); return; } // restores the unsaved daily log
  if (sessionStorage.getItem(RESCUE_POSTS)) { await showPosts(); return; }
  try {
    const hr = JSON.parse(sessionStorage.getItem(RESCUE_HOME) || 'null');
    if (hr && hr.site && Array.isArray(hr.site.list)) {
      clearRescueHome(); await showHome();
      if (home) { home.site = hr.site; if (!home.readme.problem && hr.readme && !hr.readme.problem) home.readme = hr.readme; drawHome(); notice('warn', 'Your unsaved home page edits from before were restored. Save them to keep them.'); }
    }
  } catch { /* ignore */ }
  try {
    const pr = JSON.parse(sessionStorage.getItem(RESCUE_PJ) || 'null');
    if (pr && Array.isArray(pr.list)) {
      clearRescuePj(); await showProjects();
      if (pj) { pj.sha = pr.sha; pj.list = pr.list; pj.open = new Set(pr.list.filter((p) => p.new).map((p) => p.slug)); drawProjects(); notice('warn', 'Your unsaved project edits from before were restored. Save them to keep them.'); }
    }
  } catch { /* ignore */ }
  const q = new URLSearchParams(location.search), shared = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join('\n').slice(0, 2000);
  if (q.has('go') || q.has('capture') || shared) { history.replaceState(null, '', '/admin'); await launch(q.get('go') || 'capture', shared); }
  if ('serviceWorker' in navigator) { navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && typeof e.data.go === 'string') launch(e.data.go, ''); }); if (navigator.serviceWorker.startMessages) navigator.serviceWorker.startMessages(); } // a tap on a notification while Cortex is open
})();
