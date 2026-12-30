// Search: one box. Results appear while typing (words and meaning, via /api/search), grouped Pipeline / Log / Notes / Projects; the "Ask Cortex" row
// under it sends the text to /api/ask only when it is chosen. The same box is the Search screen and, with Cmd/Ctrl+K, an overlay over any screen.
const KIND = { entry: 'Log', note: 'Note', project: 'Project', pipeline: 'Pipeline' };
const GROUPS = [['pipeline', 'Pipeline'], ['entry', 'Log'], ['note', 'Notes'], ['project', 'Projects']];
const PIPE_TYPE = { jobs: 'Job', funding: 'Funding', hackathons: 'Hackathon' };
const WAIT = 250, TTL = 30000; // typing pause before a search; how long an answer is reused (the server remembers Pipeline rows for as long)

export function createSearch({ h, main, request, typeLabel, prettyDate, showOnMap, openHit, openLog, goSearch, mapSection }) {
  const cache = new Map(); // "kind|days|text" -> { at, results }: searching again for the same thing costs nothing
  const find = async (q, kind, days) => {
    const key = `${kind}|${days}|${q.toLowerCase()}`, hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.results;
    const d = await request(`/api/search?q=${encodeURIComponent(q)}${kind ? `&kind=${kind}` : ''}${days ? `&days=${days}` : ''}`);
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), results: d.results }); return d.results;
  };
  const short = (s) => (s && s.length === 10 ? new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : s || '');
  const sub = (r) => (r.kind === 'entry' ? typeLabel[r.type] : r.kind === 'pipeline' ? PIPE_TYPE[r.type] || 'Pipeline' : r.kind === 'project' ? (r.repo ? r.repo.split('/')[1] : 'Project') : 'Note') + (r.match === 'meaning' ? ' · related' : '');

  // The box. overlay: Ask sits at the bottom and Pipeline results offer Edit and Change status. onAsk(text): called when the Ask row is chosen.
  function box({ id, overlay, onOpen, onAsk }) {
    const input = h('input', { type: 'search', id, maxlength: 80, autocomplete: 'off', 'aria-label': 'Search your memory, notes and projects, or ask a question', placeholder: overlay ? 'Search or ask' : 'Search' });
    const opt = (idn, label, options) => h('select', { id: idn, 'aria-label': label, onchange: () => { clearTimeout(timer); run(); } }, options.map(([v, t]) => h('option', { value: v }, t)));
    const kindSel = opt(`${id}-kind`, 'What to search', [['', 'Everything'], ['pipeline', 'Pipeline'], ['entry', 'Log'], ['note', 'Notes'], ['project', 'Projects']]);
    const daysSel = opt(`${id}-days`, 'How far back', [['', 'Any time'], ['30', 'Past month'], ['90', 'Past 3 months'], ['365', 'Past year']]);
    const filter = h('details', { class: 'sr-filter' }, h('summary', {}, 'Filter'), h('div', { class: 'search-filters' }, kindSel, daysSel));
    const out = h('div', { class: 'sr-results', 'aria-live': 'polite' });
    const askRow = h('button', { class: 'sr-ask', type: 'button', hidden: true, 'data-nav': '', onclick: () => { const t = input.value.trim(); if (t.length >= 3 && !askRow.disabled) onAsk(t); } });
    let n = 0, timer = null, shown = [];
    const setAsk = () => { const t = input.value.trim(); askRow.hidden = t.length < 3; askRow.replaceChildren(h('span', {}, `Ask Cortex: “${t}”`), h('span', { class: 'sr-key', 'aria-hidden': 'true' }, overlay ? '⌘↵' : '›')); };
    const row = (r) => {
      const main = h('button', { class: 'sr-main', type: 'button', 'data-nav': '', onclick: () => onOpen(r) },
        h('span', { class: 'sr-text' }, h('span', { class: 'sr-name' }, r.title), h('span', { class: 'sr-sub' }, sub(r))), r.date ? h('span', { class: 'sr-date' }, short(r.date)) : null);
      const acts = overlay && r.kind === 'pipeline' ? h('div', { class: 'sr-acts' },
        h('button', { class: 'sr-act', type: 'button', 'data-nav': '', 'data-key': 's', onclick: () => onOpen(r, { status: true }) }, h('span', {}, `Change status of ${r.title}`), h('span', { class: 'sr-key', 'aria-hidden': 'true' }, 'S')),
        h('button', { class: 'sr-act', type: 'button', 'data-nav': '', 'data-key': 'e', onclick: () => onOpen(r, { edit: true }) }, h('span', {}, `Edit ${r.title}`), h('span', { class: 'sr-key', 'aria-hidden': 'true' }, 'E'))) : null;
      return h('li', { class: 'sr-item', 'data-kind': r.kind }, main, acts);
    };
    const draw = (results) => {
      shown = results;
      if (!results.length) { out.replaceChildren(h('p', { class: 'meta sr-none' }, 'Nothing found.')); return; }
      out.replaceChildren(...GROUPS.map(([k, title]) => [title, results.filter((r) => r.kind === k)]).filter(([, l]) => l.length).map(([title, l]) => h('section', { class: 'sr-group' }, h('h2', {}, title), h('ul', {}, l.map(row)))));
    };
    async function run() {
      const q = input.value.trim(); setAsk();
      if (!q) { n++; shown = []; out.replaceChildren(); return; }
      const mine = ++n;
      let results; try { results = await find(q, kindSel.value, daysSel.value); } catch (e) { if (mine === n) out.replaceChildren(h('p', { class: 'meta' }, e.message)); return; }
      if (mine === n) draw(results);
    }
    input.addEventListener('input', () => { setAsk(); clearTimeout(timer); timer = setTimeout(run, WAIT); });
    const navs = () => [...el.querySelectorAll('[data-nav]')].filter((x) => !x.hidden && x.offsetParent !== null); // only what is showing (a row's actions show while it is the one in use)
    // arrows move between the box, the Ask row, the results and the actions; Return on a row opens it (it is a button)
    const onKey = (e) => {
        if (e.isComposing) return;
        const list = [input, ...navs()], i = list.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const next = list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; next.focus(); if (next !== input) next.scrollIntoView({ block: 'nearest' }); return; }
        if (overlay && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); askRow.click(); return; }
        if (document.activeElement === input && e.key === 'Enter') {
          e.preventDefault(); clearTimeout(timer);
          const first = out.querySelector('.sr-main'); if (first && shown.length) first.click(); else run(); return;
        }
        if (overlay && document.activeElement !== input && !e.metaKey && !e.ctrlKey && !e.altKey && !document.activeElement.closest('details')) {
          const item = document.activeElement.closest('.sr-item'), act = item && item.querySelector(`[data-key="${e.key.toLowerCase()}"]`);
          if (act) { e.preventDefault(); act.click(); }
        }
    };
    const el = h('div', { class: `srch${overlay ? ' srch-overlay' : ''}`, onkeydown: onKey },
      h('div', { class: 'sr-bar' }, input, overlay ? h('span', { class: 'sr-esc', 'aria-hidden': 'true' }, 'esc') : null), overlay ? null : askRow, filter, out, overlay ? askRow : null);
    return { el, input, run, busy(on) { askRow.disabled = on; }, clear() { input.value = ''; run(); } };
  }

  // ---- the Search screen
  let pendingAsk = null; // text handed over from the overlay's Ask row
  function show() {
    const turns = []; // this conversation: what was asked and answered, newest last; the last three go along with each question
    const aout = h('div', { class: 'ask-answer', id: 'ask-answer', 'aria-live': 'polite' });
    let b;
    const draw = (problem) => {
      const parts = turns.flatMap((t) => [
        h('p', { class: 'meta ask-q' }, t.q), h('p', { class: 'ask-text' }, t.a),
        t.sources.length ? h('ul', { class: 'ask-sources' }, t.sources.map((x) => h('li', { class: 'meta' }, `[${x.n}] ${KIND[x.kind]}${x.date ? ` · ${x.date.length === 10 ? prettyDate(x.date) : x.date}` : ''} · ${x.title} `, h('button', { class: 'linklike', type: 'button', onclick: () => showOnMap(x.kind, x.id) }, 'On the map')))) : null]);
      if (problem) parts.push(h('p', { class: 'meta' }, problem));
      if (turns.length) parts.push(h('button', { class: 'linklike', type: 'button', id: 'ask-new', onclick: () => { turns.length = 0; draw(); b.input.focus(); } }, 'New conversation'));
      aout.replaceChildren(...parts.filter(Boolean));
    };
    const ask = async (question) => {
      b.busy(true); aout.setAttribute('aria-busy', 'true'); aout.append(h('p', { class: 'meta' }, 'Thinking…'));
      try {
        const d = await request('/api/ask', { question, history: turns.slice(-3).map((t) => ({ q: t.q, a: t.a })) });
        turns.push({ q: question, a: d.answer, sources: d.sources }); b.clear(); draw();
      } catch (e) { draw(e.message); } finally { aout.removeAttribute('aria-busy'); if (b.input.isConnected) { b.busy(false); b.input.focus({ preventScroll: true }); } }
    };
    b = box({ id: 'search-q', onOpen: (r, how) => openHit(r, how), onAsk: ask });
    const map = mapSection();
    main.replaceChildren(h('div', { class: 'screen-head' }, h('h1', {}, 'Search')), h('section', { class: 'search' }, b.el, aout),
      h('div', { class: 'row search-links' }, h('button', { class: 'btn', type: 'button', id: 'all-log', onclick: () => openLog() }, 'All log entries'), h('button', { class: 'btn', type: 'button', id: 'map-open', 'aria-expanded': String(map.open), onclick: (ev) => { map.open = !map.open; ev.currentTarget.setAttribute('aria-expanded', String(map.open)); if (map.open) map.scrollIntoView({ block: 'nearest' }); } }, 'Map')),
      map);
    map.addEventListener('toggle', () => document.getElementById('map-open')?.setAttribute('aria-expanded', String(map.open)));
    if (pendingAsk) { const t = pendingAsk; pendingAsk = null; b.input.value = t; ask(t); } else if (!matchMedia('(pointer: coarse)').matches) b.input.focus({ preventScroll: true });
  }

  // ---- Cmd/Ctrl+K: the same box over whatever screen is showing
  let dlg = null, opener = null;
  function overlay() {
    if (dlg) return close();
    if (document.querySelector('dialog[open]')) return; // a question (discard, delete…) is waiting for its answer
    opener = document.activeElement;
    const b = box({ id: 'palette-q', overlay: true, onOpen: (r, how) => { close(); openHit(r, how); }, onAsk: (t) => { close(); pendingAsk = t; goSearch(); } });
    dlg = h('dialog', { class: 'palette', 'aria-label': 'Search' }, b.el);
    dlg.addEventListener('close', () => { const d = dlg, back = opener; dlg = null; opener = null; d.remove(); if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); });
    dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); }); // the backdrop
    document.body.append(dlg); dlg.showModal(); b.input.focus();
  }
  const close = () => { if (dlg) dlg.close(); };
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !document.body.classList.contains('out')) { e.preventDefault(); overlay(); }
  });
  return { show, overlay };
}
