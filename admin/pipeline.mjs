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

  // ---- the form, for adding and editing. Shown first: the type (when adding), the name with Look up, and what the sheet needs;
  // everything else sits under "More details". opts: { adding, filled: the fields Look up filled, which the summary lists }
  function form(group, it, onSave, opts, ...extra) {
    const d = pl.d, hack = group === 'hackathons', f = {}, uid = ++forms, id = (k) => `pf${uid}-${k}`, filled = new Set(opts.filled || []);
    const text = (key, label, o = {}) => { f[key] = h('input', { type: 'text', id: id(key), maxlength: d.limits[key] || 100, autocomplete: 'off', ...(o.required ? { required: '' } : {}), ...(o.list ? { list: id(`list-${o.list}`) } : {}) }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const area = (key, label) => { f[key] = h('textarea', { id: id(key), rows: 3, maxlength: d.limits[key] }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const date = (key, label, o = {}) => { f[key] = h('input', { type: 'date', id: id(key), ...(o.required ? { required: '' } : {}) }); f[key].value = it[key] || ''; return [h('label', { for: id(key) }, label), f[key]]; };
    const pick = (key, label, options) => { f[key] = h('select', { id: id(key) }, options.map((o) => h('option', { value: o }, o))); f[key].value = it[key] && options.includes(it[key]) ? it[key] : options[0]; return [h('label', { for: id(key) }, label), f[key]]; };
    const name = text('name', hack ? 'Hackathon' : group === 'funding' ? 'Organization' : 'Company or school', { required: true });
    const must = hack ? [h('div', { class: 'two' }, h('div', {}, date('starts', 'Starts', { required: true })), h('div', {}, date('ends', 'Ends', { required: true })))] : [pick('type', 'Kind', d.lists.type)];
    const more = hack
      ? [text('role', 'Host and location'), pick('status', 'Status', d.lists.status), h('div', { class: 'two' }, h('div', {}, date('sent', 'Date applied')), h('div', {}, date('due', 'Apply by'))), text('contact', 'Contact'), text('next', 'Next step', { list: 'next' }), area('notes', 'Notes'), area('travel', 'Travel money'), area('team', 'Team'), text('check', 'Check this'), text('link', 'Link')]
      : [text('role', 'Role / program'), text('via', 'Applied via', { list: 'via' }), pick('status', 'Status', d.lists.status), date('sent', 'Date sent'), text('contact', 'Contact'), text('next', 'Next step', { list: 'next' }), area('notes', 'Notes'), text('check', 'Check this')];
    const lists = ['via', 'next'].map((k) => h('datalist', { id: id(`list-${k}`) }, d.lists[k].map((o) => h('option', { value: o }))));
    const get = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    const SHOWN = new Set(['name', hack ? 'starts' : 'type', hack ? 'ends' : null]), hiddenKeys = Object.keys(f).filter((k) => !SHOWN.has(k));
    const dflt = d.lists.status.includes('Not started') ? 'Not started' : d.lists.status[0];
    // a hidden field counts as filled if it has text or a date; the status menu only if it is not the starting one
    const hasHidden = () => hiddenKeys.filter((k) => !filled.has(k)).some((k) => (f[k].tagName === 'SELECT' ? f[k].value !== dflt : f[k].value.trim() !== ''));

    // Save waits for what check() in api/_lib/pipeline-format.js requires: a name, and for a hackathon start and end dates in order
    const save = h('button', { class: 'btn primary', type: 'button', onclick: () => onSave(get(), group) }, opts.adding ? 'Save to Pipeline' : 'Save');
    const valid = () => !!f.name.value.trim() && (!hack || (!!f.starts.value && !!f.ends.value && f.ends.value >= f.starts.value));
    const sync = () => { save.disabled = !valid(); drawSummary(); };

    // The summary lists what Look up filled in under More details; it follows what you type there, and hides while the real inputs are open.
    const SUMMARY = { role: hack ? 'Host' : 'Role', sent: hack ? 'Applied' : 'Sent', due: 'Apply by', link: 'Link', notes: 'Notes', via: 'Via', contact: 'Contact', next: 'Next step', travel: 'Travel', team: 'Team', check: 'Check' };
    const summary = h('dl', { class: 'pipe-summary', 'aria-label': 'Filled in by Look up' });
    const drawSummary = () => {
      const rows = hiddenKeys.filter((k) => filled.has(k) && SUMMARY[k] && f[k].value.trim());
      summary.hidden = !rows.length || more_on;
      summary.replaceChildren(...rows.flatMap((k) => { const v = f[k].value.trim(); return [h('dt', {}, SUMMARY[k]), h('dd', { class: k === 'notes' ? 'clamp' : '' }, f[k].type === 'date' ? full(v) : k === 'link' && /^https:\/\/\S+$/.test(v) ? h('a', { href: v, target: '_blank', rel: 'noopener noreferrer' }, v.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '')) : v)]; }));
    };

    const moreId = id('more'); let more_on = false;
    const panel = h('div', { class: 'pipe-more-body', id: moreId, hidden: true }, ...more.flat(2));
    const toggle = h('button', { class: 'pipe-more', type: 'button', 'aria-expanded': 'false', 'aria-controls': moreId, onclick: () => setMore(!more_on) }, h('span', {}, 'More details'), h('span', { class: 'chev', 'aria-hidden': 'true' }));
    const setMore = (on) => { more_on = on; toggle.setAttribute('aria-expanded', String(on)); panel.hidden = !on; drawSummary(); };

    // Look up: finds facts on the web and fills in only what is still blank, for you to read and then Save. Nothing is saved by it.
    const found = h('div', { class: 'pipe-found', 'aria-live': 'polite' });
    const lookUp = h('button', { class: 'btn', type: 'button', onclick: () => act(async () => {
      clearNotices(); found.replaceChildren(h('p', { class: 'meta' }, 'Looking it up…'));
      let r; try { r = await request('/api/projects', { action: 'lookup', group, name: f.name.value, role: f.role ? f.role.value : '' }); } catch (e) { found.replaceChildren(h('p', { class: 'meta' }, e.message)); return; }
      const did = Object.entries(r.fields).filter(([k, v]) => f[k] && !f[k].value && f[k].tagName !== 'SELECT' && (f[k].value = v) !== undefined).map(([k]) => k);
      did.forEach((k) => filled.add(k)); root.dispatchEvent(new Event('input')); // so Save and the summary catch up, and an edit counts as typed
      found.replaceChildren(h('p', { class: 'meta' }, did.length ? 'Filled in what was blank.' : 'Nothing new to fill in.'),
        r.pages.length ? h('p', { class: 'meta' }, 'From ', ...r.pages.flatMap((p, i) => [i ? ' · ' : '', h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.title)])) : null);
    }) }, 'Look up');

    // Adding: Job, Funding or Hackathon. Switching rebuilds the form and carries over what is typed.
    const kinds = [['jobs', 'Job'], ['funding', 'Funding'], ['hackathons', 'Hackathon']];
    const typeSwitch = opts.adding ? h('div', { class: 'pipe-type', role: 'group', 'aria-label': 'Type' }, kinds.map(([g, label]) => h('button', { type: 'button', 'data-group': g, 'aria-pressed': String(g === group), onclick: () => {
      if (g === group) return; const next = form(g, { ...it, ...get() }, onSave, { ...opts, filled: [...filled] }, ...extra); root.replaceWith(next); next.querySelector(`.pipe-type [data-group="${g}"]`).focus();
    } }, label))) : null;

    const root = h('div', { class: 'pipe-form' }, typeSwitch, h('div', { class: 'pipe-namerow' }, h('div', {}, name), lookUp), ...must.flat(2), summary, toggle, panel, ...lists, found, h('div', { class: 'actions' }, save, extra));
    root.addEventListener('input', sync); root.addEventListener('change', sync);
    if (opts.adding) root.addEventListener('input', () => { pl.addDirty = true; });
    if (hasHidden()) setMore(true); // Edit, or a switch that carried typed text, opens it when a hidden field has a value
    sync();
    return root;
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
      const edit = () => { pl.dirty = false; const into = wide ? pl.side : panel; if (wide) into.replaceChildren(h('h2', { class: 'pipe-side-name' }, it.name)); else into.replaceChildren(); into.append(form(it.group, it, (fields) => send({ op: 'update', id: it.id, was: it.name, fields }, 'Saved to the sheet.'), {},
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
    // the next step, on the row itself: not sent yet, or a follow-up due within a week (what Today calls due soon; one already followed up waits until it is due again). One tap, and one tap back
    const sentAs = [sentWord, 'Sent'].find((x) => d.lists.status.includes(x)); // a sheet with no "Applied" uses "Sent" for hackathons too
    const next = closed ? null : !it.sent && /^not /i.test(it.status) && sentAs ? ['I applied', () => applied(it, sentAs)] : !hack && it.due && gap(it.due, today()) <= (it.followedUp ? 0 : 7) ? ['Followed up', () => followedUp(it)] : null;
    const step = next ? h('button', { class: 'btn pipe-step', type: 'button', 'aria-label': `${next[0]}: ${it.name}`, onclick: next[1] }, next[0]) : null;
    box.append(head); if (step) { box.classList.add('has-step'); box.append(step); } if (!wide) box.append(panel);
    pl.cards.set(it.id, (on) => {
      if (wide) { head.setAttribute('aria-current', String(on)); head.tabIndex = on ? 0 : -1; box.classList.toggle('open', on); if (on) pl.side.replaceChildren(...body()); return; }
      head.setAttribute('aria-expanded', String(on)); box.classList.toggle('open', on); panel.hidden = !on; panel.replaceChildren(...(on ? body() : [])); });
    return box;
  }
  const mayLeave = async () => !pl.dirty || confirmBox('Discard what you typed in this row?', 'Discard');
  const undoable = (text, undo) => { const el = notice('ok', `${text} `, h('button', { class: 'linklike', type: 'button', onclick: () => { el.remove(); undo(); } }, 'Undo')); };
  async function applied(it, status) {
    if (!(await mayLeave())) return;
    const set = (fields) => send({ op: 'update', id: it.id, was: it.name, fields });
    await set({ status, sent: today() });
    const now = pl && pl.d.items.find((i) => i.id === it.id && i.name === it.name); // a save that failed has said so and changed nothing
    if (now && now.status === status) undoable(`${it.name}: applied.`, () => set({ status: it.status, sent: '' }));
  }
  // kept in the drafts repo, not the sheet (api/_lib/followups.js); the rows are read again after it for their new dates
  async function followedUp(it) {
    if (!(await mayLeave())) return;
    const change = (body) => act(async () => { clearNotices(); const { followup } = await request('/api/projects', { action: 'followup', ...body }); const r = await request('/api/projects?pipeline=1'); if (pl) { pl.d = r.pipeline; draw(); } if (body.op === 'done') undoable(`${it.name}: followed up.`, () => change({ op: 'undo', key: followup.key, prev: followup.prev })); });
    await change({ op: 'done', id: it.id, was: it.name });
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
    adding.append(form(group, { status: d.lists.status.includes('Not started') ? 'Not started' : d.lists.status[0] }, (fields, g) => { pl.view = g; send({ op: 'add', group: g, fields }, 'Added to the sheet.'); }, { adding: true }));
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

  // Reloads the sheet. The open row stays open; typed text (an edit or the Add form) is asked about first.
  async function refresh() {
    if ((pl.dirty || pl.addDirty) && !(await confirmBox('Discard what you typed?', 'Discard'))) return;
    clearNotices(); show({ view: pl.view, open: pl.open });
  }

  function draw() {
    pl.dirty = false; pl.addDirty = false; pl.wide = WIDE.matches && pl.view !== 'calendar';
    const open = main.querySelector('#pipe-add')?.open, ae = document.activeElement, inSide = !!ae?.closest?.('.pipe-side'), inRow = ae?.closest?.('.pipe')?.dataset.id; // where the cursor was, so a redraw does not drop it
    const head = [h('div', { class: 'bar pipe-bar' }, h('h1', {}, 'Pipeline'), h('button', { class: 'linklike pipe-refresh', type: 'button', onclick: refresh }, 'Refresh')),
      h('nav', { class: 'subtabs', 'aria-label': 'Pipeline' }, [...Object.keys(GROUP_LABEL), 'calendar'].map((v) => h('button', { type: 'button', 'aria-current': pl.view === v ? 'page' : null, onclick: () => { pl.view = v; pl.open = null; draw(); } }, v === 'calendar' ? 'Calendar' : GROUP_LABEL[v])))];
    if (pl.view === 'calendar') main.replaceChildren(sectionTabs('pipeline'), ...head, ...calendar().filter(Boolean)); // replaceChildren would print a bare null
    else {
      pl.side = pl.wide ? h('div', { class: 'pipe-side-body' }, ) : null;
      const rows = list(pl.view).filter(Boolean);
      main.replaceChildren(sectionTabs('pipeline'), ...(pl.wide ? [h('div', { class: 'pipe-split' }, h('div', { class: 'pipe-main' }, ...head, ...rows),
        h('aside', { class: 'pipe-side', id: 'pipe-side', 'aria-label': 'Details' }, pl.side))] : [...head, ...rows]));
    }
    const add = main.querySelector('#pipe-add'); if (open && add) add.open = true;
    if (pl.wide && !pl.open) pl.open = main.querySelector('.pipe-main .pipe-group .pipe')?.dataset.id || null; // the panel starts on the first row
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
