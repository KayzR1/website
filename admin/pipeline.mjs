// The Pipeline tab: applications, funding and hackathons, read live from your Google Sheet and edited straight in it, plus a calendar.
const DAY = 86400000;
const GROUP_LABEL = { jobs: 'Jobs', funding: 'Funding', hackathons: 'Hackathons' };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const at = (s) => new Date(`${s}T12:00:00`);
const shift = (s, n) => iso(new Date(at(s).getTime() + n * DAY));
const gap = (a, b) => Math.round((at(a) - at(b)) / DAY);
const short = (s) => at(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const full = (s) => at(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const APPLYING = ['Not started', 'Not confirmed']; // a hackathon's apply-by date is only a deadline until you have applied (same rule as api/_lib/pipeline-format.js)
const KIND = { followup: 'Follow up', deadline: 'Deadline', hackathon: 'Hackathon' };

export function createPipeline({ h, main, request, act, notice, clearNotices, confirmBox, sectionTabs, today, queueFit }) {
  let pl = null, forms = 0; // forms numbers the forms, so each one has its own element ids; pl: { d: the pipeline from the server, view: jobs|funding|hackathons|calendar, month: YYYY-MM, day: picked date }
  const when = (s) => { const n = gap(s, today()); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`; };

  // One line for the start-of-day brief.
  const comingLine = (e) => h('li', {}, h('strong', {}, KIND[e.kind]), ` ${e.name}${e.contact ? ` (${e.contact})` : ''}`, h('span', { class: `meta${e.overdue ? ' overdue' : ''}` }, ` · ${short(e.date)}${e.overdue ? ' · overdue' : ''}`));

  async function show(view) {
    pl = null; main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'meta' }, 'Loading…'));
    let r; try { r = await request('/api/projects?pipeline=1'); } catch (e) { return main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: show }, 'Try again')); }
    if (r.pipeline.setup) return main.replaceChildren(sectionTabs('pipeline'), h('p', { class: 'lead' }, `Not connected. Missing in Vercel: ${r.pipeline.setup.join(', ')}.`));
    pl = { d: r.pipeline, view: GROUP_LABEL[view] ? view : 'jobs', month: today().slice(0, 7), day: null }; draw();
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

  // ---- a card
  const line = (cls, ...kids) => h('p', { class: `meta pipe-line ${cls || ''}` }, ...kids);
  function card(it) {
    const d = pl.d, hack = it.group === 'hackathons', closed = d.closed.includes(it.status);
    const box = h('article', { class: `entry pipe${closed ? ' closed' : ''}`, 'data-id': it.id });
    const sel = h('select', { 'aria-label': `Status of ${it.name}`, onchange: () => send({ op: 'update', id: it.id, was: it.name, fields: { status: sel.value } }) }, d.lists.status.map((s) => h('option', { value: s }, s)));
    sel.value = it.status;
    const sentWord = hack ? 'Applied' : 'Sent', canMark = !closed && !it.sent && it.status !== sentWord && d.lists.status.includes(sentWord); // one tap: status and today's date
    const edit = () => box.replaceChildren(form(it.group, it, (fields) => send({ op: 'update', id: it.id, was: it.name, fields }, 'Saved to the sheet.'),
      h('button', { class: 'btn', type: 'button', onclick: draw }, 'Cancel'),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await confirmBox(`Clear "${it.name}" from the sheet?`, 'Clear row')) send({ op: 'delete', id: it.id, was: it.name }, 'Cleared.'); } }, 'Clear row')));
    const lines = hack ? [
      it.role ? line('', it.role) : null,
      line('', `${short(it.starts)}${it.ends !== it.starts ? `–${short(it.ends)}` : ''}, ${at(it.starts).getFullYear()}`, ` · ${when(it.starts)}`),
      it.sent || it.due ? line(it.due && gap(it.due, today()) < 0 && APPLYING.includes(it.status) ? 'overdue' : '', [it.sent && `Applied ${short(it.sent)}`, it.due && `Apply by ${short(it.due)}`].filter(Boolean).join(' · ')) : null,
    ] : [
      it.role ? line('', it.role) : null,
      line('', [it.type, it.via].filter(Boolean).join(' · ')),
      it.sent || it.due ? line(it.due && gap(it.due, today()) < 0 && !closed ? 'overdue' : '', [it.sent && `Sent ${short(it.sent)} (${when(it.sent)})`, it.due && `Follow up ${short(it.due)} (${when(it.due)})`].filter(Boolean).join(' · ')) : null,
    ];
    box.append(...[h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, it.status), it.contact ? h('span', { class: 'meta' }, it.contact) : null),
      h('p', { class: 'entry-title' }, it.name), ...lines,
      it.next ? line('', `Next: ${it.next}`) : null, it.notes ? h('p', { class: 'pipe-notes' }, it.notes) : null,
      hack && it.travel ? line('', `Travel: ${it.travel}`) : null, hack && it.team ? line('', `Team: ${it.team}`) : null,
      it.check ? line('pipe-check', `Check: ${it.check}`) : null,
      h('div', { class: 'actions' }, sel, canMark ? h('button', { class: 'btn', type: 'button', onclick: () => send({ op: 'update', id: it.id, was: it.name, fields: { status: sentWord, sent: today() } }, `${sentWord} today.`) }, `${sentWord} today`) : null, h('button', { class: 'btn', type: 'button', onclick: edit }, 'Edit'), it.link ? h('a', { class: 'btn', href: it.link, target: '_blank', rel: 'noopener' }, 'Open') : null)].filter(Boolean)); // append would print a bare null
    return box;
  }

  // ---- a list tab
  function list(group) {
    const d = pl.d, items = d.items.filter((i) => i.group === group);
    const open = items.filter((i) => !d.closed.includes(i.status)), shut = items.filter((i) => d.closed.includes(i.status));
    const key = group === 'hackathons' ? (i) => i.starts : (i) => i.due || '9999';
    open.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.name < b.name ? -1 : 1));
    const counts = {}; for (const i of items) counts[i.status] = (counts[i.status] || 0) + 1;
    const adding = h('details', { class: 'pipe-add', id: 'pipe-add' }, h('summary', {}, 'Add'));
    adding.append(form(group, { status: d.lists.status.includes('Not started') ? 'Not started' : d.lists.status[0] }, (fields) => send({ op: 'add', group, fields }, 'Added to the sheet.')));
    return [h('p', { class: 'meta pipe-counts' }, d.lists.status.filter((s) => counts[s]).map((s) => `${s} ${counts[s]}`).join(' · ') || 'Nothing here yet.'), adding,
      ...open.map(card), shut.length ? h('details', { class: 'pipe-closed' }, h('summary', {}, `Closed (${shut.length})`), ...shut.map(card)) : null];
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
        e.kind === 'hackathon' && names(e).length ? h('span', { class: 'meta clash-note' }, ` · same time as ${names(e).join(', ')}`) : null))) : h('p', { class: 'meta' }, 'Nothing in the next 30 days.'))];
  }

  function draw() {
    const open = main.querySelector('#pipe-add')?.open;
    main.replaceChildren(sectionTabs('pipeline'),
      h('div', { class: 'bar' }, h('h1', {}, 'Pipeline'), h('div', { class: 'row' }, pl.d.calendar ? h('button', { class: 'btn', type: 'button', onclick: () => act(async () => { clearNotices(); try { const r = await request('/api/projects', { action: 'calendar' }); notice('ok', `Calendar: ${r.calendar.created} added, ${r.calendar.updated} changed, ${r.calendar.removed} removed.`); } catch (e) { notice('warn', e.message); } }) }, 'Sync calendar') : null, h('button', { class: 'btn', type: 'button', onclick: () => show(pl.view) }, 'Refresh'))),
      h('nav', { class: 'subtabs', 'aria-label': 'Pipeline' }, [...Object.keys(GROUP_LABEL), 'calendar'].map((v) => h('button', { type: 'button', 'aria-current': pl.view === v ? 'page' : null, onclick: () => { pl.view = v; draw(); } }, v === 'calendar' ? 'Calendar' : GROUP_LABEL[v]))),
      ...(pl.view === 'calendar' ? calendar() : list(pl.view)).filter(Boolean)); // replaceChildren would print a bare null
    const add = main.querySelector('#pipe-add'); if (open && add) add.open = true;
    queueFit();
  }
  return { show, comingLine };
}
