'use strict';
// Search that finds what you meant: MiniSearch for the words (it forgives typos and half-typed words, and weighs a title above the text),
// and the meaning-vectors for what the words miss ("drone crashes" finds "grid collision check"). The two lists are merged by rank, so a piece
// that both agree on comes first. The meaning part is optional: with no key, no vectors or a failing model, the words alone still work.
const MiniSearch = require('minisearch');
const vf = require('./vectors-format');
const sf = require('./search-format');

const SEMANTIC = { top: 12, minSimilarity: 0.1, within: 0.6 }; // a meaning-match must be this similar, and within 60% of the best one
const K = 60; // rank fusion: how much a lower rank still counts
const keyOf = (p) => `${p.kind === 'pipeline' ? 'x' : p.kind[0]}:${p.id}`;

// the pieces whose words match, best first. Every word first; if nothing has them all, pieces with some of them.
function byWords(pieces, ws) {
  const index = new MiniSearch({ idField: 'k', fields: ['title', 'text'], searchOptions: { boost: { title: 3 }, prefix: true, fuzzy: (t) => (t.length > 4 ? 0.2 : false) } });
  const rows = pieces.map((p, i) => ({ k: i, title: p.title, text: p.text || '' })); index.addAll(rows);
  const q = ws.join(' '); let hits = index.search(q, { combineWith: 'AND' });
  if (!hits.length && ws.length > 1) hits = index.search(q, { combineWith: 'OR' });
  return hits.map((h) => h.id);
}

// the pieces closest in meaning to the question's vector, best first. Everything one person writes leans the same way, so the average is taken out first.
function byMeaning(pieces, vectors, qv) {
  if (!vectors || !qv) return [];
  const have = pieces.map((p) => vectors.items.get(keyOf(p))), used = have.filter(Boolean); if (!used.length) return [];
  const mean = new Float64Array(vectors.dims); for (const v of used) for (let i = 0; i < mean.length; i++) mean[i] += v.u[i] / used.length;
  const q = Float64Array.from(vf.unpack(vf.pack(qv)), (x, i) => x - mean[i]);
  const scored = have.map((v, i) => (v ? { i, s: vf.cosine(Float64Array.from(v.u, (x, k) => x - mean[k]), q) } : null)).filter(Boolean).sort((a, b) => b.s - a.s);
  if (!scored.length || scored[0].s < SEMANTIC.minSimilarity) return [];
  return scored.filter((x) => x.s >= SEMANTIC.minSimilarity && x.s >= scored[0].s * SEMANTIC.within).slice(0, SEMANTIC.top).map((x) => x.i);
}

// pieces: memory-pieces; q: the question; vectors/qv: from live-vectors and the embedding of q, or null. -> results like search-format.find
function find(pieces, q, { vectors = null, qv = null } = {}) {
  const ws = sf.words(q), W = byWords(pieces, ws), M = byMeaning(pieces, vectors, qv), score = new Map();
  const add = (list) => list.forEach((i, r) => score.set(i, (score.get(i) || 0) + 1 / (K + r)));
  add(W); add(M);
  const inW = new Set(W), inM = new Set(M);
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, sf.LIMITS.results).map(([i]) => {
    const p = pieces[i];
    return { kind: p.kind, id: p.id, title: p.title, date: p.date || null, type: p.type || null, repo: p.repo || null, snippet: sf.snippetFor(p.text || p.title, ws), match: inW.has(i) && inM.has(i) ? 'both' : inW.has(i) ? 'words' : 'meaning' };
  });
}

module.exports = { SEMANTIC, find, byWords, byMeaning };
