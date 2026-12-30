'use strict';
// Which pieces of memory Ask reads. A small memory is read whole. A big one is narrowed to what is closest in meaning to the question
// (using the same embedding vectors as the map), plus the newest entries and anything too new to have a vector yet.
const vf = require('./vectors-format');

const LIMITS = { all: 60, top: 30, recent: 6, unknown: 8 }; // all: up to this many pieces, nothing is left out
const keyOf = (p) => `${p.kind === 'pipeline' ? 'x' : p.kind[0]}:${p.id}`;

// pieces: memory-pieces; vectors: { dims, items } or null; question: the question's vector or null. -> the pieces to read
function pick(pieces, vectors, question) {
  if (pieces.length <= LIMITS.all || !vectors || !question) return pieces;
  const have = pieces.map((p) => vectors.items.get(keyOf(p))), used = have.filter(Boolean);
  if (!used.length) return pieces;
  // everything one person writes leans the same way, so the average is taken out first (see links-format)
  const mean = new Float64Array(vectors.dims); for (const v of used) for (let i = 0; i < mean.length; i++) mean[i] += v.u[i] / used.length;
  const qi = vf.unpack(vf.pack(question)), q = Float64Array.from(qi, (x, i) => x - mean[i]); // the question in the same form as the stored vectors
  const scored = pieces.map((p, i) => ({ p, s: have[i] ? vf.cosine(Float64Array.from(have[i].u, (x, k) => x - mean[k]), q) : null }));
  const chosen = new Set(scored.filter((x) => x.s !== null).sort((a, b) => b.s - a.s).slice(0, LIMITS.top).map((x) => x.p));
  const newest = (a, b) => ((b.date || '') < (a.date || '') ? -1 : (b.date || '') > (a.date || '') ? 1 : 0);
  for (const p of pieces.filter((x) => x.kind === 'entry').sort(newest).slice(0, LIMITS.recent)) chosen.add(p);
  for (const p of scored.filter((x) => x.s === null && x.p.type !== 'week').map((x) => x.p).sort(newest).slice(0, LIMITS.unknown)) chosen.add(p);
  return pieces.filter((p) => chosen.has(p));
}

module.exports = { LIMITS, pick };
