// The Today screen: the daily-log box, what is due soon, what the finder found that is new, what is still open, what blocked you and where you left off.
// Everything but the box comes from the start-of-day brief (/api/memory?brief=1); a section with nothing in it is not drawn.
import { subOf } from '/admin/new.mjs';
const DAY = 86400000;
const at = (s) => new Date(`${s}T12:00:00`);
const gap = (a, b) => Math.round((at(a) - at(b)) / DAY);
const DUE_ROWS = 5, VIEW = { jobs: 'jobs', funding: 'funding', hackathons: 'hackathons' };

// One Needs you row, from an item of the brief's `coming` list: its name, a line saying what it is, and when.
export function dueRow(e, now) {
  if (e.kind === 'talks') return { name: e.name, what: e.status, when: '', overdue: false, view: VIEW[e.group] || 'jobs', id: e.id, act: null, to: null, was: e.name, prev: null }; // a conversation going on: no date
  const n = gap(e.date, now), word = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? '1 day overdue' : n < 0 ? `${-n} days overdue` : at(e.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const what = e.kind === 'followup' ? `Follow up${e.contact ? ` with ${e.contact}` : ''}` : e.kind === 'deadline' ? 'Apply by' : 'Hackathon starts';
  return { name: e.name, what, when: word, overdue: n < 0, view: VIEW[e.group] || (e.kind === 'followup' ? 'jobs' : 'hackathons'), id: e.id, act: e.act || null, to: e.to || null, was: e.was || e.name, prev: e.prev || null };
}

export function createToday({ mountBrain = () => {}, related = null, openHit = () => {}, h, main, request, act, notice, clearNotices, today, prettyDate, toggleMic, speech, rescue, openPipeline, openMenu, openNew, openPosts = () => {}, openNotes = () => {}, openBrain = () => {}, queueFit, mark }) {
  let st = null; // the open screen: { draft: { text, date, restored }, box, sections, n: the newest load }
  const mac = /Mac/.test(navigator.platform);

  const dirty = () => !!st && st.draft.text.trim() !== '';
  async function load() {
    const mine = ++st.n; st.sections.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
    let b; try { b = await request(`/api/memory?brief=1&today=${today()}`); } catch (e) { if (st && mine === st.n) st.sections.replaceChildren(h('p', { class: 'meta' }, e.message), h('button', { class: 'btn', type: 'button', onclick: load }, 'Try again')); return; }
    if (!st || mine !== st.n) return;
    window.dispatchEvent(new CustomEvent('cortex:new-count', { detail: b.fresh ? b.fresh.count : 0 })); // the New tab's badge
    if (b.limits && b.limits.detail) st.box.maxLength = b.limits.detail;
    const parts = sections(b); st.root.classList.toggle('has-due', parts.some((p) => p.classList.contains('t-due')));
    st.sections.replaceChildren(...parts);
    queueFit();
  }
  // One Needs you row: opens the Pipeline, with one button to mark it done. Done turns the row into a line with Undo that puts back exactly what was there.
  const DONE = { applied: ['I applied', 'Marked as applied.'], followup: ['Followed up', 'Marked as followed up.'] };
  function dueItem(r) {
    const li = h('li', { class: 't-due-item' });
    const row = () => {
      const go = h('button', { type: 'button', class: 't-row t-go', onclick: () => openPipeline(r.view) }, h('span', { class: 't-main' }, h('span', { class: 't-name' }, r.name), h('span', { class: 't-sub' }, r.what)), h('span', { class: `t-when${r.overdue ? ' overdue' : ''}` }, r.when));
      li.replaceChildren(go, r.act ? h('button', { type: 'button', class: 'btn t-act', onclick: () => doIt() }, DONE[r.act][0]) : null);
    };
    const doIt = () => act(async () => {
      clearNotices(); let undo;
      if (r.act === 'applied') {
        await request('/api/projects', { action: 'pipeline', op: 'update', id: r.id, was: r.was, fields: { status: r.to, sent: today() } });
        undo = () => request('/api/projects', { action: 'pipeline', op: 'update', id: r.id, was: r.was, fields: { status: r.prev.status, sent: r.prev.sent } });
      } else {
        const d = await request('/api/projects', { action: 'followup', op: 'done', id: r.id, was: r.was });
        undo = () => request('/api/projects', { action: 'followup', op: 'undo', key: d.followup.key, prev: d.followup.prev });
      }
      const line = h('span', { class: 't-name t-plain' }, DONE[r.act][1]);
      li.replaceChildren(h('div', { class: 't-row t-done' }, line, h('button', { type: 'button', class: 'linklike t-undo', onclick: () => act(async () => { await undo(); row(); await load(); }) }, 'Undo')));
      queueFit();
    });
    row(); return li;
  }
  // Writing waiting for you: a post draft ready to look at, post stories waiting for your answer, and notes you have not published
  function writingSection(w) {
    if (!w) return null;
    const row = (name, sub, go, id) => h('li', {}, h('button', { type: 'button', class: 't-row t-go', id, onclick: go }, h('span', { class: 't-main' }, h('span', { class: 't-name' }, name), sub ? h('span', { class: 't-sub' }, sub) : null), h('span', { class: 't-chev', 'aria-hidden': 'true' })));
    const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    return h('section', { class: 't-sec t-writing' }, h('h2', {}, 'Writing'), h('ul', { class: 't-list' },
      w.ready ? row(s(w.ready, 'post draft', 'post drafts'), 'Ready to review', openPosts, 'w-ready') : null,
      w.waiting ? row(s(w.waiting, 'post story', 'post stories'), 'Waiting for your answer', openPosts, 'w-waiting') : null,
      ...(w.notes || []).map((n) => row(n, 'Unfinished note', openNotes, null))));
  }
  function sections(b) {
    const now = today(), all = [...(b.coming || []), ...(b.talking || [])].map((e) => dueRow(e, now)), due = all.slice(0, DUE_ROWS);
    const block = (key, title, list) => (list.length ? h('section', { class: `t-sec t-${key}` }, h('h2', {}, title), h('ul', { class: 't-list' }, list)) : null);
    const tick = (it) => h('li', {}, h('label', { class: 't-row t-todo' }, h('input', { type: 'checkbox', 'aria-label': `Finished: ${it.text}`, onchange: (ev) => act(async () => {
      try { await request('/api/memory', { action: 'mark', month: it.month, sha: it.sha, id: it.id, index: it.i, done: true }); } catch (e) { ev.target.checked = false; throw e; }
      await load();
    }) }), h('span', { class: 't-name' }, it.text)));
    return [
      block('due', 'Needs you', [...due.map(dueItem), all.length > due.length ? h('li', {}, h('button', { type: 'button', class: 't-row t-go', id: 'needs-all', onclick: () => openPipeline() }, h('span', { class: 't-name t-plain' }, `See all ${all.length}`), h('span', { class: 't-chev', 'aria-hidden': 'true' }))) : null].filter(Boolean)),
      b.fresh ? h('section', { class: 't-sec t-new' }, h('h2', {}, 'New'), h('ul', { class: 't-list' },
        h('li', {}, h('button', { type: 'button', class: 't-row t-go', id: 'new-first', onclick: openNew }, h('span', { class: 't-main' }, h('span', { class: 't-name' }, b.fresh.first.name), h('span', { class: 't-sub' }, subOf(b.fresh.first))), h('span', { class: 't-chev', 'aria-hidden': 'true' }))),
        b.fresh.count > 1 ? h('li', {}, h('button', { type: 'button', class: 't-row t-go', id: 'new-all', onclick: openNew }, h('span', { class: 't-name t-plain' }, `See all ${b.fresh.count}`), h('span', { class: 't-chev', 'aria-hidden': 'true' }))) : null)) : null,
      writingSection(b.writing),
      block('open', 'Still open', (b.open || []).map(tick)),
      block('left', 'Where you left off', (b.left || []).map((x) => h('li', {}, st && st.wide
        ? h('button', { type: 'button', class: 't-row t-text t-go t-proj', onclick: (ev) => { const was = ev.currentTarget.classList.contains('on'); for (const e of ev.currentTarget.closest('ul').querySelectorAll('.on')) e.classList.remove('on'); if (!was) ev.currentTarget.classList.add('on'); // the same project again switches it off
          window.dispatchEvent(new CustomEvent('cortex:light-project', { detail: { repo: x.repo } })); } }, h('span', { class: 't-main' }, h('strong', {}, x.repo), h('span', { class: 't-sub' }, x.title)))
        : h('p', { class: 't-row t-text' }, h('strong', {}, x.repo), ` ${x.title}`)))),
    ].filter(Boolean);
  }

  const save = () => act(async () => {
    clearNotices();
    const { text } = st.draft, date = st.draft.restored ? st.draft.date : today(); // a text brought back from before keeps its own day
    const added = await request('/api/memory', { action: 'add', entry: { type: 'daily', date, detail: text } });
    st.draft.text = ''; st.draft.restored = false; st.box.value = ''; rescue.clear(); notice('ok', `Saved to your log for ${prettyDate(date)}.`);
    window.dispatchEvent(new CustomEvent('cortex:saved', { detail: { id: added && added.entry ? added.entry.id : null, date } })); // the brain shows a pulse
    if (added && added.entry) showRelated(added.entry.id);
    refresh(); await load();
  });
  // What was just saved and something older, when they clearly belong together (api/_lib/related.js); otherwise, or if it cannot be read, nothing shows
  async function showRelated(id) {
    const s = st; if (!s || !related) return; const mine = s.savedId = id; s.related.replaceChildren();
    let list; try { list = (await related(id)).related || []; } catch { return; }
    if (st !== s || s.savedId !== mine || !list.length) return;
    s.related.replaceChildren(h('ul', { class: 'ask-sources' }, list.map((r) => h('li', {}, h('button', { class: 'ask-src', type: 'button', onclick: () => openHit(r) }, h('span', { class: 'sr-text' }, h('span', { class: 'ask-t' }, r.title), h('span', { class: 'sr-sub' }, [r.why, r.date && (r.date.length === 10 ? prettyDate(r.date) : r.date)].filter(Boolean).join(' · ')))))))); queueFit();
  }
  let refresh = () => {};

  // Ask: the question goes to Cortex's memory (the same /api/ask as the Ask screen) and the answer shows under the box with its numbered sources. The box is
  // emptied only when an answer came; if Gemini is busy the words stay where they are and a short line says so.
  const lightSources = (sources) => window.dispatchEvent(new CustomEvent('cortex:light-sources', { detail: { sources } })); // the brain lights these (none: switches them off)
  const KIND = { entry: 'Log', note: 'Note', project: 'Project', pipeline: 'Pipeline' };
  function paintAnswer(problem) {
    const s = st; if (!s) return;
    const parts = s.turns.slice(-1).flatMap((t) => [h('p', { class: 'meta ask-q' }, t.q), h('p', { class: 'ask-text' }, t.a),
      t.sources.length ? h('ul', { class: 'ask-sources' }, t.sources.map((x) => h('li', {}, h('button', { class: 'ask-src', type: 'button', onclick: () => lightSources([x]) }, h('span', { class: 'ask-n' }, x.n), h('span', { class: 'ask-t' }, x.title), h('span', { class: 'sr-sub' }, `${KIND[x.kind] || x.kind}${x.date ? ` · ${x.date.length === 10 ? prettyDate(x.date) : x.date}` : ''}`))))) : null]);
    if (problem) parts.push(h('p', { class: 'meta' }, problem));
    if (s.turns.length) parts.push(h('button', { class: 'linklike', type: 'button', id: 'today-answer-clear', onclick: () => { s.turns.length = 0; paintAnswer(); lightSources([]); } }, 'Clear'));
    s.answer.replaceChildren(...parts.filter(Boolean));
  }
  const ask = () => {
    const s = st, q = s.draft.text.trim(); if (!q) return;
    return act(async () => {
      clearNotices(); s.askBtn.disabled = true; s.answer.setAttribute('aria-busy', 'true');
      try {
        const d = await request('/api/ask', { question: q, history: s.turns.slice(-3).map((t) => ({ q: t.q, a: t.a })) });
        s.turns.push({ q, a: d.answer, sources: d.sources || [] }); lightSources(d.sources || []);
        if (st === s && s.draft.text.trim() === q) { s.draft.text = ''; s.draft.restored = false; s.box.value = ''; rescue.clear(); }
        paintAnswer();
      } catch (e) { paintAnswer(e && e.message ? e.message : 'Could not answer right now.'); }
      finally { s.answer.removeAttribute('aria-busy'); refresh(); }
    });
  };

  async function show() {
    mark('today');
    let draft = st ? st.draft : null;
    if (!draft) { // fresh visit: pick up text that was kept when the app was closed or hidden
      draft = { text: '', date: today(), restored: false };
      const r = rescue.read(); if (r) { draft = { text: r.text, date: r.date, restored: true }; rescue.clear(); notice('warn', 'Your unsaved daily log from before was restored. Save it to keep it.'); }
    }
    const box = h('textarea', { id: 'log-text', rows: 1, maxlength: 4000, spellcheck: 'true', oninput: () => { draft.text = box.value; refresh(); } });
    box.value = draft.text;
    const saveBtn = h('button', { class: 'btn primary', type: 'button', id: 'log-save', onclick: save }, 'Save to log');
    const askBtn = h('button', { class: 'btn', type: 'button', id: 'log-ask', onclick: () => ask() }, 'Ask');
    const answer = h('div', { class: 'today-answer', id: 'today-answer', 'aria-live': 'polite' });
    const rel = h('div', { class: 'today-related', id: 'today-related', 'aria-live': 'polite' });
    const mic = speech ? h('button', { class: 'btn', type: 'button', id: 'log-mic', 'aria-pressed': 'false', onclick: () => toggleMic(mic, box, draft, refresh, speech) }, 'Speak') : null;
    const wrap = h('section', { class: 'today-log' }, h('label', { for: 'log-text', class: 'log-label' }, 'Today’s log'), box,
      h('div', { class: 'log-tools' }, mic, askBtn, saveBtn), answer, rel);
    refresh = () => { saveBtn.disabled = askBtn.disabled = !draft.text.trim(); wrap.classList.toggle('has-text', !!draft.text.trim()); };
    box.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!saveBtn.disabled) save(); } });
    // on a phone the box starts as one line and opens up (with its buttons) when tapped
    box.addEventListener('focus', () => wrap.classList.add('open'));
    box.addEventListener('blur', () => setTimeout(() => { if (!draft.text.trim() && !wrap.contains(document.activeElement)) wrap.classList.remove('open'); }, 300));
    const sections = h('div', { class: 't-sections' });
    const long = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), short = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    main.replaceChildren(h('div', { class: 'today' },
      h('div', { class: 'screen-head' }, h('div', {}, h('h1', {}, 'Today'), h('p', { class: 'meta screen-date' }, h('span', { class: 'd-short' }, short), h('span', { class: 'd-long' }, long))),
        h('div', { class: 'screen-tools' }, h('button', { type: 'button', class: 'linklike refresh-small', onclick: () => { clearNotices(); load(); } }, 'Refresh'), h('button', { type: 'button', class: 'menu-btn', id: 'menu-open', 'aria-label': 'Menu', onclick: openMenu }, h('span', { 'aria-hidden': 'true' }, '•••')))),
      wrap, sections, h('div', { class: 't-brain' }),
      // on a phone (the live brain has no room on Today): a picture of it that opens the real one under Ask
      h('button', { type: 'button', class: 't-still', id: 'brain-still', 'aria-label': 'Open the brain', onclick: openBrain }, h('img', { src: '/admin/brain-still.jpg', alt: '', width: 600, height: 460, loading: 'lazy', decoding: 'async' }))));
    mountBrain(main.querySelector('.t-brain')); // the brain beside the lists on a Mac (admin/today-brain.mjs)
    st = { draft, box, sections, answer, related: rel, askBtn, turns: [], wide: matchMedia('(min-width: 1200px)').matches, root: main.firstChild, n: st ? st.n : 0 };
    refresh(); queueFit();
    load(); // the sections fill in when the brief arrives; the box is usable at once
  }
  return {
    show, dirty, load: () => (st ? load() : show()),
    isOpen: () => !!st,
    draft: () => (st ? { text: st.draft.text, date: st.draft.restored ? st.draft.date : today() } : null),
    close() { st = null; }, // leaving the screen (the unsaved text, if any, was kept or thrown away by the caller)
    // the capture link: the cursor in the box, with shared text added after what is there
    focus(shared) {
      if (!st) return;
      if (shared) { st.draft.text = st.draft.text ? `${st.draft.text}\n\n${shared}` : shared; st.box.value = st.draft.text; st.box.dispatchEvent(new Event('input')); }
      st.box.focus(); st.box.setSelectionRange(st.box.value.length, st.box.value.length);
    },
  };
}
