// The Search screen: the search box and the ask box (the single box is a later step), with "All log entries" and "Map" below.
const KIND = { entry: 'Log', note: 'Note', project: 'Project', pipeline: 'Pipeline' };

export function createSearch({ h, main, request, typeLabel, prettyDate, showOnMap, openLog, mapSection }) {
  function boxes(first) {
    const out = h('div', { class: 'search-results', id: 'search-results', 'aria-live': 'polite' });
    const input = h('input', { type: 'search', id: 'search-q', maxlength: 80, 'aria-label': 'Search your memory, notes and projects', placeholder: 'Search' });
    const sel = (id, label, options) => h('select', { id, 'aria-label': label, onchange: () => { clearTimeout(input._t); go(); } }, options.map(([v, t]) => h('option', { value: v }, t)));
    const kindSel = sel('search-kind', 'What to search', [['', 'Everything'], ['entry', 'Log'], ['note', 'Notes'], ['project', 'Projects'], ['pipeline', 'Pipeline']]);
    const daysSel = sel('search-days', 'How far back', [['', 'Any time'], ['30', 'Past month'], ['90', 'Past 3 months'], ['365', 'Past year']]);
    let n = 0;
    const go = async () => {
      const q = input.value.trim(); if (!q) { out.replaceChildren(); return; }
      const mine = ++n; out.replaceChildren(h('p', { class: 'meta' }, 'Searching…'));
      let d; try { d = await request(`/api/search?q=${encodeURIComponent(q)}${kindSel.value ? `&kind=${kindSel.value}` : ''}${daysSel.value ? `&days=${daysSel.value}` : ''}`); } catch (e) { if (mine === n) out.replaceChildren(h('p', { class: 'meta' }, e.message)); return; }
      if (mine !== n) return;
      out.replaceChildren(d.results.length ? h('ul', { class: 'hits' }, d.results.map((r) => h('li', { class: 'hit' },
        h('div', { class: 'entry-top' }, h('span', { class: 'badge' }, r.kind === 'entry' ? typeLabel[r.type] : KIND[r.kind]), r.match === 'meaning' ? h('span', { class: 'meta' }, 'related') : null, r.date ? h('span', { class: 'meta' }, r.date.length === 10 ? prettyDate(r.date) : r.date) : null, r.repo ? h('span', { class: 'meta' }, r.repo.split('/')[1]) : null),
        r.kind === 'entry' ? h('button', { class: 'linklike', type: 'button', onclick: () => openLog(r.date.slice(0, 7)) }, r.title) : h('p', { class: 'entry-title' }, r.title),
        h('p', { class: 'meta hit-snippet' }, r.snippet), h('button', { class: 'linklike', type: 'button', onclick: () => showOnMap(r.kind, r.id) }, 'On the map')))) : h('p', { class: 'meta' }, 'Nothing found.'));
    };
    input.addEventListener('input', () => { clearTimeout(input._t); input._t = setTimeout(go, 300); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(input._t); go(); } });
    if (first) { input.value = first; go(); }
    const aq = h('input', { type: 'text', id: 'ask-q', maxlength: 300, 'aria-label': 'Ask your memory a question', placeholder: 'Ask a question' });
    const aout = h('div', { class: 'ask-answer', id: 'ask-answer', 'aria-live': 'polite' });
    let turns = []; // this conversation: what was asked and answered, newest last; the last three go along with each question
    const drawAsk = (problem) => {
      const parts = turns.flatMap((t) => [
        h('p', { class: 'meta ask-q' }, t.q), h('p', { class: 'ask-text' }, t.a),
        t.sources.length ? h('ul', { class: 'ask-sources' }, t.sources.map((x) => h('li', { class: 'meta' }, `[${x.n}] ${KIND[x.kind]}${x.date ? ` · ${x.date.length === 10 ? prettyDate(x.date) : x.date}` : ''} · ${x.title} `, h('button', { class: 'linklike', type: 'button', onclick: () => showOnMap(x.kind, x.id) }, 'On the map')))) : null]);
      if (problem) parts.push(h('p', { class: 'meta' }, problem));
      if (turns.length) parts.push(h('button', { class: 'linklike', type: 'button', id: 'ask-new', onclick: () => { turns = []; drawAsk(); aq.focus(); } }, 'New conversation'));
      aout.replaceChildren(...parts.filter(Boolean));
    };
    const askBtn = h('button', { class: 'btn', type: 'button', id: 'ask-go', onclick: async () => {
      const question = aq.value.trim(); if (question.length < 3 || askBtn.disabled) return;
      askBtn.disabled = true; askBtn.textContent = 'Thinking…';
      try {
        const d = await request('/api/ask', { question, history: turns.slice(-3).map((t) => ({ q: t.q, a: t.a })) });
        turns.push({ q: question, a: d.answer, sources: d.sources }); aq.value = ''; drawAsk();
      } catch (e) { drawAsk(e.message); } finally { if (askBtn.isConnected) { askBtn.disabled = false; askBtn.textContent = 'Ask'; } }
    } }, 'Ask');
    aq.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); askBtn.click(); } });
    return { el: h('section', { class: 'search' }, input, h('div', { class: 'search-filters' }, kindSel, daysSel), out, h('div', { class: 'row ask-row' }, aq, askBtn), aout), input };
  }

  // q: text to search for at once (from the sidebar box)
  function show(q) {
    const b = boxes(q), map = mapSection();
    main.replaceChildren(h('div', { class: 'screen-head' }, h('h1', {}, 'Search')), b.el,
      h('div', { class: 'row search-links' }, h('button', { class: 'btn', type: 'button', id: 'all-log', onclick: () => openLog() }, 'All log entries'), h('button', { class: 'btn', type: 'button', id: 'map-open', 'aria-expanded': String(map.open), onclick: (ev) => { map.open = !map.open; ev.currentTarget.setAttribute('aria-expanded', String(map.open)); if (map.open) map.scrollIntoView({ block: 'nearest' }); } }, 'Map')),
      map);
    map.addEventListener('toggle', () => document.getElementById('map-open')?.setAttribute('aria-expanded', String(map.open)));
    if (!q && !matchMedia('(pointer: coarse)').matches) b.input.focus({ preventScroll: true });
  }
  return { show };
}
