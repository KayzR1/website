// The Pipeline tab: applications, funding and hackathons, read live from your Google Sheet and edited straight in it, plus a calendar.
import { groupItems, isOverdue, nextDateOf } from '/admin/pipeline-groups.mjs';
const DAY = 86400000;
const GROUP_LABEL = { jobs: 'Jobs', funding: 'Funding', hackathons: 'Hackathons' };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const at = (s) => new Date(`${s}T12:00:00`);
const shift = (s, n) => iso(new Date(at(s).getTime() + n * DAY));
const gap = (a, b) => Math.round((at(a) - at(b)) / DAY);
const short = (s) => at(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const full = (s) => at(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const WIDE = window.matchMedia('(min-width:1200px)'); // from here a row opens in the panel on the right instead of in the list
const KIND = { followup: 'Follow up', deadline: 'Deadline', hackathon: 'Hackathon' };

export function createPipeline({ h, main, request, act, notice, clearNotices, confirmBox, sectionTabs, today, queueFit }) {
  let pl = null, forms = 0; // forms numbers the forms, so each one has its own element ids; pl: { d: the pipeline from the server, view: jobs|funding|hackathons|calendar, month: YYYY-MM, day: picked date }
  const when = (s) => { const n = gap(s, today()); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`; };

  // view: a tab name, or { view, open: a row's id, edit, status } to land on a row (from Search): the row opens, and Edit or the status menu is ready
  async function show(arg) {
    const { view, open, edit, status } = arg && typeof arg === 'object' ? arg : { view: arg };
    pl = null; main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'meta' }, 'Loading…'));
    let r; try { r = await request('/api/projects?pipeline=1'); } catch (e) { return main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: () => show(view) }, 'Try again')); }
    if (r.pipeline.setup) return main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'lead' }, `Not connected. Missing in Vercel: ${r.pipeline.setup.join(', ')}.`));
    pl = { d: r.pipeline, view: GROUP_LABEL[view] || view === 'calendar' ? view : 'jobs', month: today().slice(0, 7), day: null, open: open || null, dirty: false, cards: new Map(), editors: new Map() }; draw();
    if (open && pl.cards.has(open)) {
      main.querySelector(`.pipe[data-id="${CSS.escape(open)}"]`)?.scrollIntoView({ block: 'center' });
      if (edit) pl.editors.get(open)?.(); else if (status) main.querySelector(pl.wide ? '.pipe-side select' : `.pipe[data-id="${CSS.escape(open)}"] .pipe-body select`)?.focus();
    }
  }
  const send = (body, ok) => act(async () => { clearNotices(); const r = await request('/api/projects', { action: 'pipeline', ...body }); pl.d = r.pipeline; draw(); if (r.pipeline.calendarFailed) notice('warn', 'Saved to the sheet, but the calendar could not be updated. Try Sync calendar.'); else if (ok) notice('ok', ok); });

  // ---- the form, for adding and editing
  function form(group, it, onSave, ...extra) {
    const d = pl.d, hack = group === 'hackathons', f = {}, uid = ++forms, id = (k) => `pf${uid}-${k}`;
    const text = (key, label, opts = {}) => { f[key] = h('input', { type: 'text', id: id(key), maxlength: d.limits[key] || 100, autocomplete: 'off', ...(opts.list ? { list: id(`list-${opts.list}`) } : {}) }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const area = (key, label) => { f[key] = h('textarea', { id: id(key), rows: 3, maxlength: d.limits[key] }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const date = (key, label) => { f[key] = h('input', { type: 'date', id: id(key) }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const pick = (key, label, options) => { f[key] = h('select', { id: id(key) }, options.map((o) => h('option', { value: o }, o))); f[key].value = it[key] && options.includes(it[key]) ? it[key] : options[0]; return [h('label', { for: id(key) }, label), f[key]]; };
    const body = hack
      ? [text('name', 'Hackathon'), text('role', 'Host and location'), h('div', { class: 'two' }, h('div', {}, date('starts', 'Starts')), h('div', {}, date('ends', 'Ends'))), pick('status', 'Status', d.lists.status), h('div', { class: 'two' }, h('div', {}, date('sent', 'Date applied')), h('div', {}, date('due', 'Apply by'))), text('contact', 'Contact'), text('next', 'Next step', { list: 'next' }), area('notes', 'Notes'), area('travel', 'Travel money'), area('team', 'Team'), text('check', 'Check this'), text('link', 'Link')]
      : [text('name', group === 'funding' ? 'Organization' : 'Company or school'), text('role', 'Role / program'), pick('type', 'Type', d.lists.type), text('via', 'Applied via', { list: 'via' }), pick('status', 'Status', d.lists.status), date('sent', 'Date sent'), text('contact', 'Contact'), text('next', 'Next step', { list: 'next' }), area('notes', 'Notes'), text('check', 'Check this')];
    const lists = ['via', 'next'].map((k) => h('datalist', { id: id(`list-${k}`) }, d.lists[k].map((o) => h('option', { value: o }))));
    const get = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    // Look up: finds facts on the web and fills in only what is still blank, for you to read and then Save. Nothing is saved by it.
    const found = h('div', { class: 'pipe-found', 'aria-live': 'polite' });
    const lookUp = h('button', { class: 'btn', type: 'button', onclick: () => act(async () => {
      clearNotices(); found.replaceChildren(h('p', { class: 'meta' }, 'Looking it up…'));
      let r; try { r = await request('/api/projects', { action: 'lookup', group, name: f.name.value, role: f.role ? f.role.value : '' }); } catch (e) { found.replaceChildren(h('p', { class: 'meta' }, e.message)); return; }
      const filled = Object.entries(r.fields).filter(([k, v]) => f[k] && !f[k].value && f[k].tagName !== 'SELECT' && (f[k].value = v) !== undefined).map(([k]) => k);
      found.replaceChildren(h('p', { class: 'meta' }, filled.length ? 'Filled in what was blank. Check it, then Save.' : 'Everything it found is already filled in.'), r.about ? h('p', { class: 'pipe-notes' }, r.about) : null,
        r.pages.length ? h('p', { class: 'meta' }, 'From ', ...r.pages.flatMap((p, i) => [i ? ' · ' : '', h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.title)])) : null);
    }) }, 'Look up');
    return h('div', { class: 'pipe-form' }, ...body.flat(2), ...lists, h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => onSave(get()) }, 'Save'), lookUp, extra), found);
  }

  // ---- a row: closed it is name, one short line and the next date; tap it and it opens (one at a time) into the full card
  const line = (cls, ...kids) => h('p', { class: `meta pipe-line ${cls || ''}` }, ...kids);
  const QUIET = ['No reply yet', 'Any reply?']; // said by the sheet on almost every sent row, so never worth a line
  const shortLine = (it, sentWord) => { const nx = QUIET.includes(it.next) ? '' : it.next; return nx || (it.sent ? `${sentWord} ${short(it.sent)}` : '') || it.role || ''; };
  function card(it) {
    const d = pl.d, hack = it.group === 'hackathons', closed = d.closed.includes(it.status);
    const sentWord = hack ? 'Applied' : 'Sent', nd = nextDateOf(it);
    const box = h('article', { class: `pipe${closed ? ' closed' : ''}`, 'data-id': it.id });
    const wide = pl.wide, status = it.status !== 'Sent' && it.status !== sentWord ? h('span', { class: 'pipe-st' }, it.status) : null;
    const dateCell = nd ? h('span', { class: `pipe-when${isOverdue(it, today(), d.closed) ? ' overdue' : ''}` }, short(nd)) : null;
    const head = wide // wide: name, role, status, date, and one row is the tab stop (arrows move it); narrower: tap to open in place
      ? h('button', { class: 'pipe-head', type: 'button', tabindex: '-1', 'aria-controls': 'pipe-side', onclick: () => toggle(it.id) }, h('span', { class: 'pipe-name' }, it.name), h('span', { class: 'pipe-sub' }, it.role || ''), h('span', { class: 'pipe-st' }, it.status), dateCell)
      : h('button', { class: 'pipe-head', type: 'button', 'aria-expanded': 'false', onclick: () => toggle(it.id) }, h('span', { class: 'pipe-name' }, it.name), h('span', { class: 'pipe-line2' }, status, h('span', { class: 'pipe-sub' }, shortLine(it, sentWord))), dateCell);
    const body = () => {
      const sel = h('select', { 'aria-label': `Status of ${it.name}`, onchange: () => send({ op: 'update', id: it.id, was: it.name, fields: { status: sel.value } }) }, d.lists.status.map((s) => h('option', { value: s }, s)));
      sel.value = it.status;
      const canMark = !closed && !it.sent && it.status !== sentWord && d.lists.status.includes(sentWord); // one tap: status and today's date
      const edit = () => { pl.dirty = false; const into = wide ? pl.side : panel; into.replaceChildren(wide ? h('h2', { class: 'pipe-side-name' }, it.name) : null, form(it.group, it, (fields) => send({ op: 'update', id: it.id, was: it.name, fields }, 'Saved to the sheet.'),
        h('button', { class: 'btn', type: 'button', onclick: draw }, 'Cancel'),
        h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await confirmBox(`Clear "${it.name}" from the sheet?`, 'Clear row')) send({ op: 'delete', id: it.id, was: it.name }, 'Cleared.'); } }, 'Clear row'))); into.querySelector('.pipe-form').addEventListener('input', () => { pl.dirty = true; }); if (wide) into.querySelector('input')?.focus(); };
      pl.editors.set(it.id, edit);
      const actions = h('div', { class: 'actions' }, sel, canMark ? h('button', { class: 'btn', type: 'button', onclick: () => send({ op: 'update', id: it.id, was: it.name, fields: { status: sentWord, sent: today() } }, `${sentWord} today.`) }, `${sentWord} today`) : null, h('button', { class: 'btn', type: 'button', onclick: edit }, 'Edit'), it.link ? h('a', { class: 'btn', href: it.link, target: '_blank', rel: 'noopener' }, 'Open') : null);
      if (wide) {
        const row = (k, v) => [h('dt', {}, k), h('dd', {}, v || '–')];
        return [h('h2', { class: 'pipe-side-name' }, it.name), it.role ? h('p', { class: 'meta pipe-side-role' }, it.role) : null, actions,
          h('dl', { class: 'pipe-fields' }, row('Next', it.next), row('Due', it.due && short(it.due)), row('Contact', it.contact), row(hack ? 'Applied' : 'Sent', it.sent && full(it.sent)), row(hack ? 'Dates' : 'Via', hack ? `${short(it.starts)}${it.ends !== it.starts ? `–${short(it.ends)}` : ''}, ${at(it.starts).getFullYear()}` : it.via),
            ...(hack && it.travel ? row('Travel', it.travel) : []), ...(hack && it.team ? row('Team', it.team) : []), ...(it.check ? row('Check', it.check) : [])),
          h('h3', {}, 'Notes'), h('p', { class: 'pipe-notes pipe-notes-box' }, it.notes || '–')];
      }
      const lines = hack ? [
        it.role ? line('', it.role) : null,
        line('', `${short(it.starts)}${it.ends !== it.starts ? `–${short(it.ends)}` : ''}, ${at(it.starts).getFullYear()}`, ` · ${when(it.starts)}`),
        it.sent || it.due ? line(isOverdue(it, today(), d.closed) ? 'overdue' : '', [it.sent && `Applied ${short(it.sent)}`, it.due && `Apply by ${short(it.due)}`].filter(Boolean).join(' · ')) : null,
      ] : [
        it.role ? line('', it.role) : null,
        line('', [it.type, it.via].filter(Boolean).join(' · ')),
        it.sent || it.due ? line(isOverdue(it, today(), d.closed) ? 'overdue' : '', [it.sent && `Sent ${short(it.sent)} (${when(it.sent)})`, it.due && `Follow up ${short(it.due)} (${when(it.due)})`].filter(Boolean).join(' · ')) : null,
      ];
      return [h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, it.status), it.contact ? h('span', { class: 'meta' }, it.contact) : null), ...lines,
        it.next ? line('', `Next: ${it.next}`) : null, it.notes ? h('p', { class: 'pipe-notes' }, it.notes) : null,
        hack && it.travel ? line('', `Travel: ${it.travel}`) : null, hack && it.team ? line('', `Team: ${it.team}`) : null,
        it.check ? line('pipe-check', `Check: ${it.check}`) : null,
        actions].filter(Boolean); // append would print a bare null
    };
    const panel = h('div', { class: 'pipe-body', hidden: true });
    box.append(head); if (!wide) box.append(panel);
    pl.cards.set(it.id, (on) => {
      if (wide) { head.setAttribute('aria-current', String(on)); head.tabIndex = on ? 0 : -1; box.classList.toggle('open', on); if (on) pl.side.replaceChildren(...body()); return; }
      head.setAttribute('aria-expanded', String(on)); box.classList.toggle('open', on); panel.hidden = !on; panel.replaceChildren(...(on ? body() : [])); });
    return box;
  }
  // Open this row and close the one that was open; asks first if the open row has an edit you have typed in.
  async function toggle(id) {
    if (pl.dirty && !(await confirmBox('Discard what you typed in this row?', 'Discard'))) return;
    if (pl.wide && pl.open === id) return; // in the panel a row stays selected
    pl.dirty = false; const was = pl.open; pl.open = was === id ? null : id;
    if (was) pl.cards.get(was)?.(false);
    if (pl.open) pl.cards.get(id)(true);
  }

  // ---- a list tab
  function list(group) {
    const d = pl.d, items = d.items.filter((i) => i.group === group), g = groupItems(items, today(), d.closed);
    pl.cards = new Map();
    const adding = h('details', { class: 'pipe-add', id: 'pipe-add' }, h('summary', {}, 'Add'));
    adding.append(form(group, { status: d.lists.status.includes('Not started') ? 'Not started' : d.lists.status[0] }, (fields) => send({ op: 'add', group, fields }, 'Added to the sheet.')));
    const section = (title, rows) => rows.length ? h('section', { class: 'pipe-group' }, h('h2', {}, title), ...rows.map(card)) : null;
    const out = [adding, section('Needs you', g.needs), section(`Waiting on them (${g.waiting.length})`, g.waiting),
      g.closed.length ? h('details', { class: 'pipe-closed' }, h('summary', {}, `Closed (${g.closed.length})`), ...g.closed.map(card)) : null];
    if (!items.length) out.push(h('p', { class: 'meta' }, 'Nothing here yet.'));
    if (pl.open && !pl.cards.has(pl.open)) pl.open = null;
    return out;
  }

  // ---- the calendar
  function calendar() {
    const d = pl.d, ev = d.events, [y, m] = pl.month.split('-').map(Number), first = `${pl.month}-01`;
    const by = new Map(); for (const e of ev) { if (!by.has(e.date)) by.set(e.date, []); by.get(e.date).push(e); }
    const clash = (date) => new Set((by.get(date) || []).filter((e) => e.kind === 'hackathon').map((e) => e.id)).size > 1;
    const lead = (at(first).getDay() + 6) % 7, n = new Date(y, m, 0).getDate(), cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('span', { class: 'cal-pad' }));
    for (let k = 1; k <= n; k++) {
      const date = `${pl.month}-${String(k).padStart(2, '0')}`, es = by.get(date) || [];
      cells.push(h('button', { type: 'button', class: `cal-day${es.length ? ' has' : ''}${clash(date) ? ' clash' : ''}${date === today() ? ' today' : ''}${pl.day === date ? ' on' : ''}`, 'aria-label': `${full(date)}${es.length ? `, ${es.length} things` : ''}${clash(date) ? ', more than one hackathon' : ''}`, onclick: () => { pl.day = pl.day === date ? null : date; draw(); } },
        h('span', { class: 'cal-n' }, k), h('span', { class: 'cal-dots' }, es.slice(0, 4).map((e) => h('i', { class: `dot ${e.kind}` })))));
    }
    const go = (delta) => { const t = new Date(y, m - 1 + delta, 1); pl.month = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`; pl.day = null; draw(); };
    const label = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const evLine = (e) => h('li', {}, h('strong', {}, KIND[e.kind]), ` ${e.name}${e.contact ? ` (${e.contact})` : ''}`, e.kind === 'hackathon' ? h('span', { class: 'meta' }, ` · day ${e.day} of ${e.of}`) : null);
    const upFrom = shift(today(), -14), upTo = shift(today(), 30);
    const up = ev.filter((e) => e.date >= upFrom && e.date <= upTo && (e.kind !== 'hackathon' || e.day === 1 || e.date === upFrom));
    const names = (e) => { const days = Array.from({ length: e.of }, (_, k) => shift(e.date, k)); return [...new Set(days.flatMap((x) => (by.get(x) || []).filter((o) => o.kind === 'hackathon' && o.id !== e.id).map((o) => o.name)))]; };
    return [h('div', { class: 'cal-bar' }, h('button', { class: 'btn', type: 'button', 'aria-label': 'Previous month', onclick: () => go(-1) }, '‹'), h('h2', { class: 'cal-title' }, label), h('button', { class: 'btn', type: 'button', 'aria-label': 'Next month', onclick: () => go(1) }, '›')),
      h('div', { class: 'cal-grid' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => h('span', { class: 'cal-head' }, w)), cells),
      pl.day ? h('div', { class: 'cal-pick' }, h('h3', {}, full(pl.day)), (by.get(pl.day) || []).length ? h('ul', {}, by.get(pl.day).map(evLine)) : h('p', { class: 'meta' }, 'Nothing.')) : null,
      h('div', { class: 'cal-up' }, h('h3', {}, 'Coming up'), up.length ? h('ul', {}, up.map((e) => h('li', {}, h('strong', {}, KIND[e.kind]), ` ${e.name}${e.contact ? ` (${e.contact})` : ''}`,
        h('span', { class: `meta${e.date < today() ? ' overdue' : ''}` }, ` · ${short(e.date)}${e.kind === 'hackathon' ? `–${short(shift(e.date, e.of - 1))}` : ''}${e.date < today() ? ' · overdue' : ''}`),
        e.kind === 'hackathon' && names(e).length ? h('span', { class: 'meta clash-note' }, ` · same time as ${names(e).join(', ')}`) : null))) : h('p', { class: 'meta' }, 'Nothing in the next 30 days.')),
      pl.d.calendar ? h('div', { class: 'cal-sync' }, h('button', { class: 'btn', type: 'button', onclick: () => act(async () => { clearNotices(); try { const r = await request('/api/projects', { action: 'calendar' }); notice('ok', `Calendar: ${r.calendar.created} added, ${r.calendar.updated} changed, ${r.calendar.removed} removed.`); } catch (e) { notice('warn', e.message); } }) }, 'Sync calendar')) : null];
  }

  function draw() {
    pl.dirty = false; pl.wide = WIDE.matches && pl.view !== 'calendar';
    const open = main.querySelector('#pipe-add')?.open, ae = document.activeElement, inSide = !!ae?.closest?.('.pipe-side'), inRow = ae?.closest?.('.pipe')?.dataset.id; // where the cursor was, so a redraw does not drop it
    const head = [h('div', { class: 'bar pipe-bar' }, h('h1', {}, 'Pipeline'), h('button', { class: 'linklike refresh-small', type: 'button', onclick: () => show(pl.view) }, 'Refresh')), // a phone app has no reload; on a Mac the screen reloads itself
      h('nav', { class: 'subtabs', 'aria-label': 'Pipeline' }, [...Object.keys(GROUP_LABEL), 'calendar'].map((v) => h('button', { type: 'button', 'aria-current': pl.view === v ? 'page' : null, onclick: () => { pl.view = v; pl.open = null; draw(); } }, v === 'calendar' ? 'Calendar' : GROUP_LABEL[v])))];
    if (pl.view === 'calendar') main.replaceChildren(sectionTabs('pipeline'), ...head, ...calendar().filter(Boolean)); // replaceChildren would print a bare null
    else {
      pl.side = pl.wide ? h('div', { class: 'pipe-side-body' }, h('p', { class: 'meta' }, 'Pick a row to see it here.')) : null;
      const rows = list(pl.view).filter(Boolean);
      main.replaceChildren(sectionTabs('pipeline'), ...(pl.wide ? [h('div', { class: 'pipe-split' }, h('div', { class: 'pipe-main' }, ...head, ...rows),
        h('aside', { class: 'pipe-side', id: 'pipe-side', 'aria-label': 'Details' }, pl.side, h('p', { class: 'pipe-keys' }, h('span', {}, '↑ ↓ move'), h('span', {}, 'E edit'), h('span', {}, 'O open'), h('span', {}, 'N add'))))] : [...head, ...rows]));
    }
    const add = main.querySelector('#pipe-add'); if (open && add) add.open = true;
    if (pl.open) pl.cards.get(pl.open)?.(true);
    if (pl.wide) { // one row is the tab stop: the open one, else the first
      const heads = [...main.querySelectorAll('.pipe-head')]; if (!pl.open && heads[0]) heads[0].tabIndex = 0;
      const focusRow = (id) => main.querySelector(`.pipe[data-id="${CSS.escape(id)}"] .pipe-head`)?.focus();
      if (inSide) { if (ae.matches('select')) main.querySelector('.pipe-side select')?.focus(); else if (pl.open) focusRow(pl.open); } else if (inRow) focusRow(pl.open || inRow);
    }
    queueFit();
  }

  // ---- keys, while a row has focus (1200px and wider only): up and down move, E edits, O opens the link, N adds
  async function onKey(e) {
    const head = e.target.closest?.('.pipe-split .pipe-head');
    if (!pl?.wide || !head || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
    const id = head.closest('.pipe').dataset.id, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      e.preventDefault(); const rows = [...main.querySelectorAll('.pipe-split .pipe-head')].filter((x) => !x.closest('details:not([open])')), to = rows[rows.indexOf(head) + (key === 'ArrowDown' ? 1 : -1)];
      if (!to) return; const toId = to.closest('.pipe').dataset.id; await toggle(toId); if (pl.open === toId) to.focus();
    } else if (key === 'e' || key === 'o') {
      e.preventDefault(); await toggle(id); if (pl.open !== id) return;
      if (key === 'e') pl.editors.get(id)?.(); else { const link = pl.d.items.find((i) => i.id === id)?.link; if (link) window.open(link, '_blank', 'noopener,noreferrer'); }
    } else if (key === 'n') {
      e.preventDefault(); const add = main.querySelector('#pipe-add'); if (!add) return; add.open = true; add.scrollIntoView({ block: 'nearest' }); add.querySelector('input')?.focus();
    }
  }
  main.addEventListener('keydown', onKey);
  WIDE.addEventListener('change', () => { if (pl && !pl.dirty && main.querySelector('.pipe-bar')) draw(); }); // crossing 1200px keeps the open row open in the other layout (unless you have typed an edit: that stays until the next redraw)
  return { show };
}
