// The brain on Today: beside the lists from 1200px wide (a Mac), under them on a phone. It loads after everything else on the screen and never holds up a save. What lights it:
//   cortex:saved          { id }          the entry just saved: the graph is read again and its dot pulses for a few seconds
//   cortex:light-project  { repo }        that project's memories; the same project again turns them off
//   cortex:light-sources  { sources }     what an answer came from, [{ kind, id }]; [] turns them off
// A dot shows its title under the brain, which opens it.
export const WIDE = '(min-width:1200px)';
const PULSE = 8000, REST = 60000;

const tail = (repo) => String(repo || '').toLowerCase().split('/').pop();
// The dots a request is about, as positions in the graph's list
export function dotsFor(nodes, want) {
  if (!want) return [];
  const on = want.kind === 'project' ? (n) => !!n.repo && tail(n.repo) === tail(want.repo)
    : want.kind === 'saved' ? (n) => n.kind === 'entry' && n.id === want.id
    : (n) => (want.sources || []).some((s) => s.kind === n.kind && s.id === n.id);
  return nodes.flatMap((n, i) => (on(n) ? [i] : []));
}

// graph(fresh) -> { nodes, edges }; regions(g) -> the lobe of each node; flat(g, onNode, onClear) -> { el, clear, node, light }: the drawing used without WebGL; open(node)
export function createTodayBrain({ h, graph, regions, flat, open, prettyDate }) {
  let cur = null; // what is on the screen: { el, stage, info, g, view, want, timer }
  const wide = { matches: true, addEventListener() {} }; // every width: the brain is drawn after the lists, and never holds up a save

  function light(s) { if (s.view) { s.info.replaceChildren(); s.view.clear(); s.view.light(dotsFor(s.g.nodes, s.want)); } }
  function want(w) {
    const s = cur; if (!s || !s.el.isConnected) return;
    clearTimeout(s.timer); s.want = w; light(s);
    if (w && w.kind === 'saved') s.timer = setTimeout(() => { if (cur === s && s.want === w) { s.want = null; light(s); } }, PULSE);
  }
  async function draw(s, g) {
    const pick = (i) => {
      const n = g.nodes[i], near = g.edges.filter((e) => e.a === i || e.b === i).map((e) => g.nodes[e.a === i ? e.b : e.a]).length;
      s.view.node(i, new Set([i, ...g.edges.filter((e) => e.a === i || e.b === i).map((e) => (e.a === i ? e.b : e.a))]));
      s.info.replaceChildren(h('button', { type: 'button', class: 'tb-open', onclick: () => open(n) }, h('span', { class: 't-name' }, n.label), h('span', { class: 't-sub' }, [n.date && (n.date.length === 10 ? prettyDate(n.date) : n.date), near && `${near} connected`].filter(Boolean).join(' · '))));
    };
    const clear = () => { if (s.view) light(s); };
    const reg = regions(g); let view = null;
    try {
      const { createBrain } = await import('/admin/brain3d.mjs');
      const canvas = h('canvas', { class: 'brain3d', role: 'img', 'aria-label': 'Your memories' });
      const hold = h('div', { class: 'tb-hold' }, canvas); s.stage.append(hold);
      const api = await createBrain(canvas, { nodes: g.nodes.map((n, i) => ({ region: reg[i], kind: n.kind, degree: n.degree, week: n.type === 'week' })), edges: g.edges, onNode: pick, onRegion: clear, onClear: clear, zoom: false, rest: REST, far: 2.55 });
      if (!api) { hold.remove(); throw new Error('no webgl'); }
      view = { el: hold, clear: () => api.clear(), node: (i) => api.select(i), light: (ids) => api.light(ids), destroy: () => api.destroy() };
    } catch { if (!s.el.isConnected) return; view = flat(g, pick, clear); view.destroy = () => {}; s.stage.append(view.el); }
    if (cur !== s) { view.destroy(); return; }
    if (s.view) { s.view.destroy(); s.view.el.remove(); }
    s.g = g; s.view = view; light(s);
  }
  async function load(s, fresh) {
    const mine = ++s.n;
    let g; try { g = await graph(fresh); } catch { return; } // no brain this time; nothing else on Today needs it
    if (cur !== s || mine !== s.n || !s.el.isConnected || !g.nodes.length) return;
    await draw(s, g);
  }
  window.addEventListener('cortex:light-project', (e) => { const same = cur && cur.want && cur.want.kind === 'project' && tail(cur.want.repo) === tail(e.detail.repo); want(same ? null : { kind: 'project', repo: e.detail.repo }); });
  window.addEventListener('cortex:light-sources', (e) => { const sources = e.detail.sources || []; want(sources.length ? { kind: 'sources', sources } : null); });
  window.addEventListener('cortex:saved', async (e) => { const s = cur; if (!s || !s.el.isConnected || !wide.matches) return; await load(s, true); if (cur === s) want({ kind: 'saved', id: e.detail.id }); });
  wide.addEventListener('change', () => { if (wide.matches && cur && cur.el.isConnected && !cur.view) load(cur); });

  return {
    // once per opening of Today, with the empty column to fill
    mount(el) {
      if (cur && cur.view) cur.view.destroy();
      const stage = h('div', { class: 'tb-stage' }), info = h('div', { class: 'tb-info', 'aria-live': 'polite' });
      el.replaceChildren(stage, info); cur = { el, stage, info, g: null, view: null, want: null, timer: null, n: 0 };
      if (wide.matches) load(cur);
    },
  };
}
