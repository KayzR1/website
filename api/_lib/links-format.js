'use strict';
// The connections between everything you have written down, worked out by plain rules (no AI, so the same memory always gives
// the same map and nothing is made up):
//   project   an entry about a repo is tied to that project
//   mention   a note, or an entry with no repo of its own, that names a project (or links to its repo) is tied to it
//   week      a weekly summary is tied to the entries of its week
//   similar   two pieces that talk about the same things in different projects (shared rare words, ranked by tf-idf)
const LIMITS = { entries: 120, label: 70, snippet: 220, similar: 2, minSimilarity: 0.16 };
const STOP = new Set(('the and for with that this from into over under about after before when then than them they their there here have has had was were are been being not but you your our its it\'s can could would should will just all any each more most some such only also very much many one two out off via per use used using add added adding make made making new now get got ' +
  'shipped fixed started released learned note daily week event win built build created create initial commit commits work worked working project projects page pages').split(' '));

const tokens = (t) => (t.toLowerCase().match(/[a-z][a-z0-9+#]{2,}/g) || []).filter((w) => !STOP.has(w));
const clip = (t, n) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function similarity(nodes) { // tf-idf cosine for every pair that shares a word; returns a Map of "i|j" -> score
  const docs = nodes.map((n) => { const m = new Map(); for (const w of tokens(n.title)) m.set(w, (m.get(w) || 0) + 3); for (const w of tokens(n.text)) m.set(w, (m.get(w) || 0) + 1); return m; });
  const df = new Map(); for (const d of docs) for (const w of d.keys()) df.set(w, (df.get(w) || 0) + 1);
  const N = docs.length, idf = (w) => Math.log(1 + N / df.get(w));
  const vec = docs.map((d) => { const v = new Map(); let norm = 0; for (const [w, c] of d) { if (df.get(w) < 2 || df.get(w) > N * 0.5) continue; const x = (1 + Math.log(c)) * idf(w); v.set(w, x); norm += x * x; } return { v, norm: Math.sqrt(norm) || 1 }; });
  const inv = new Map(); vec.forEach((d, i) => { for (const w of d.v.keys()) (inv.get(w) || inv.set(w, []).get(w)).push(i); });
  const dots = new Map();
  for (const [w, ids] of inv) for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) { const k = `${ids[a]}|${ids[b]}`; dots.set(k, (dots.get(k) || 0) + vec[ids[a]].v.get(w) * vec[ids[b]].v.get(w)); }
  const out = new Map(); for (const [k, d] of dots) { const [a, b] = k.split('|').map(Number); out.set(k, d / (vec[a].norm * vec[b].norm)); }
  return out;
}

// pieces: from memory-pieces (entries, notes, projects). -> { nodes, edges }
function build(pieces) {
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
  const sim = similarity(nodes); const best = nodes.map(() => []);
  for (const [k, s] of sim) {
    if (s < LIMITS.minSimilarity) continue; const [a, b] = k.split('|').map(Number), A = nodes[a], B = nodes[b];
    if (A.kind === 'project' || B.kind === 'project') continue;                          // projects are tied by the rules above
    if (A.type === 'week' || B.type === 'week') continue;                                // a summary repeats its entries
    if (A.kind === 'entry' && B.kind === 'entry' && A.repo && A.repo === B.repo) continue; // already one project
    best[a].push([s, b]); best[b].push([s, a]);
  }
  best.forEach((list, a) => list.sort((x, y) => y[0] - x[0]).slice(0, LIMITS.similar).forEach(([s, b]) => link(a, b, 'similar', Math.round(s * 100) / 100)));

  const degree = nodes.map(() => 0); for (const e of edges) { degree[e.a]++; degree[e.b]++; }
  return {
    nodes: nodes.map((n, i) => ({ i, kind: n.kind, id: n.id, label: clip(n.title, LIMITS.label), date: n.date, type: n.type, repo: n.repo, snippet: clip(n.text || '', LIMITS.snippet), degree: degree[i] })),
    edges,
  };
}

module.exports = { LIMITS, tokens, build };
