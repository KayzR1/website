'use strict';
// What an entry you just saved has to do with something older. Said only when it is sure: the meaning is close (cosine of 0.6 or more once what
// all pieces share is taken away, as in links-format.js) AND both name the same project or Pipeline row. That name is the reason shown.
// At most two, and nothing at all otherwise. Projects themselves and weekly summaries are never offered.
const vf = require('./vectors-format');
const LIMITS = { min: 0.6, results: 2, pieces: 8, label: 90 };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clip = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const compared = (p) => p.kind === 'note' || (p.kind === 'entry' && p.type !== 'week');

// the projects and Pipeline rows a piece is about -> their names. A short name ("Ember", "Frank") is also a word, so it must be written with its capital.
function namesIn(p, pieces) {
  const said = `${p.title}\n${p.text}`, repo = (p.repo || '').toLowerCase(), out = [];
  for (const x of pieces) {
    if (x.kind !== 'project' && x.kind !== 'pipeline') continue;
    const name = x.title.replace(/\s*\([^)]*\)/g, '').trim(); if (!name || (x.kind === 'pipeline' && name.length < 6)) continue;
    if ((x.kind === 'project' && x.repo && x.repo.toLowerCase() === repo) || new RegExp(`(?<![\\w-])${esc(name)}(?![\\w-])`, x.kind === 'project' && name.length >= 6 ? 'i' : '').test(said)) out.push(name);
  }
  return [...new Set(out)];
}

// -> [{ kind, id, title, date, why }]
function related(id, pieces, vectors) {
  const me = pieces.find((p) => p.kind === 'entry' && p.id === id); if (!me || !vectors) return [];
  const names = namesIn(me, pieces); if (!names.length) return [];
  const all = pieces.filter(compared).map((p) => ({ p, v: vectors.items.get(vf.describe(p).key) })).filter((x) => x.v), mine = all.find((x) => x.p === me);
  if (!mine || all.length < LIMITS.pieces) return []; // too little to say what all pieces share
  const mean = new Float64Array(vectors.dims); for (const x of all) for (let i = 0; i < mean.length; i++) mean[i] += x.v.u[i] / all.length;
  const c = (x) => Float64Array.from(x.v.u, (n, i) => n - mean[i]), a = c(mine);
  return all.filter((x) => x !== mine).map((x) => ({ p: x.p, s: vf.cosine(a, c(x)) })).filter((x) => x.s >= LIMITS.min).sort((x, y) => y.s - x.s)
    .map(({ p }) => { const theirs = namesIn(p, pieces), why = names.find((n) => theirs.includes(n)); return why && { kind: p.kind, id: p.id, title: clip(p.type === 'daily' ? p.text : p.title, LIMITS.label), date: p.date || null, why }; })
    .filter(Boolean).slice(0, LIMITS.results);
}
module.exports = { LIMITS, compared, namesIn, related };
