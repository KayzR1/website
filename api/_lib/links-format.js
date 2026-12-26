'use strict';
const vf = require('./vectors-format');
// The connections between everything you have written down. Two kinds:
//   facts (plain rules, never wrong):
//     project   an entry about a repo is tied to that project
//     mention   a note, or an entry with no repo of its own, that names a project (or links to its repo) is tied to it
//     week      a weekly summary is tied to the entries of its week
//   meaning (a trained embedding model, see scripts/memory/embed.mjs):
//     similar   two pieces whose meaning is close, whatever words they use, each piece keeping its best matches
const LIMITS = { entries: 120, label: 70, snippet: 220, similar: 2, minSimilarity: 0.7 };
const clip = (t, n) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// pieces: from memory-pieces (entries, notes, projects); vectors: parsed memory/vectors.json or null. -> { nodes, edges, meaning }
function build(pieces, vectors) {
  const projects = pieces.filter((p) => p.kind === 'project'), notes = pieces.filter((p) => p.kind === 'note');
  const entries = pieces.filter((p) => p.kind === 'entry').sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, LIMITS.entries);
  const nodes = [...projects, ...notes, ...entries].map((p) => ({ key: `${p.kind[0]}:${p.id}`, kind: p.kind, id: p.id, title: p.title, text: p.text, date: p.date || null, type: p.type || null, repo: p.repo || null }));
  const at = new Map(nodes.map((n, i) => [n.key, i])); const seen = new Set(); const edges = [];
  const link = (a, b, kind, w) => { if (a === b || a === undefined || b === undefined) return; const k = a < b ? `${a}|${b}` : `${b}|${a}`; if (seen.has(k)) return; seen.add(k); edges.push({ a, b, kind, w }); };

  const byRepo = new Map(projects.filter((p) => p.repo).map((p) => [p.repo.toLowerCase(), `p:${p.id}`]));
  for (const n of nodes) if (n.kind === 'entry' && n.repo && byRepo.has(n.repo.toLowerCase())) link(at.get(n.key), at.get(byRepo.get(n.repo.toLowerCase())), 'project', 1);

  for (const note of nodes.filter((n) => n.kind === 'note' || (n.kind === 'entry' && !byRepo.has((n.repo || '').toLowerCase())))) for (const p of projects) {
    const name = new RegExp(`\\b${esc(p.title)}\\b`, 'i'), repo = p.repo ? new RegExp(esc(p.repo), 'i') : null;
    if (name.test(note.text) || name.test(note.title) || (repo && repo.test(note.text))) link(at.get(note.key), at.get(`p:${p.id}`), 'mention', 1);
  }
  for (const wk of nodes.filter((n) => n.kind === 'entry' && n.type === 'week')) {
    const m = /^week:(\d{4}-\d{2}-\d{2})$/.exec(wk.id); if (!m) continue;
    for (const e of nodes) if (e.kind === 'entry' && e.type !== 'week' && e.date >= m[1] && e.date <= wk.date) link(at.get(wk.key), at.get(e.key), 'week', 1);
  }
  if (vectors) {
    const best = nodes.map(() => []);
    for (let a = 0; a < nodes.length; a++) for (let b = a + 1; b < nodes.length; b++) {
      const A = nodes[a], B = nodes[b], va = vectors.items.get(A.key), vb = vectors.items.get(B.key);
      if (!va || !vb || A.kind === 'project' || B.kind === 'project') continue;           // projects are tied by the rules above
      if (A.type === 'week' || B.type === 'week') continue;                                // a summary repeats its entries
      if (A.kind === 'entry' && B.kind === 'entry' && A.repo && A.repo === B.repo) continue; // already one project
      const sc = vf.cosine(va.u, vb.u); if (sc < LIMITS.minSimilarity) continue;
      best[a].push([sc, b]); best[b].push([sc, a]);
    }
    best.forEach((list, a) => list.sort((x, y) => y[0] - x[0]).slice(0, LIMITS.similar).forEach(([sc, b]) => link(a, b, 'similar', Math.round(sc * 100) / 100)));
  }

  const degree = nodes.map(() => 0); for (const e of edges) { degree[e.a]++; degree[e.b]++; }
  return {
    nodes: nodes.map((n, i) => ({ i, kind: n.kind, id: n.id, label: clip(n.title, LIMITS.label), date: n.date, type: n.type, repo: n.repo, snippet: clip(n.text || '', LIMITS.snippet), degree: degree[i] })),
    edges,
    meaning: !!vectors,
  };
}

module.exports = { LIMITS, build };
