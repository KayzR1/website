'use strict';
// Meaning-vectors for pieces of memory the daily run has not embedded yet (a new entry, note or project, or one that changed), made
// when someone asks, kept in memory for that answer only: the daily run (scripts/memory/embed.mjs) is what saves vectors.
// Used by the map (api/links.js) and by Ask (api/ask.js).
const vf = require('./vectors-format');
const gem = require('./gemini');
const { embeddingModel, embeddingDims } = require('../../scripts/config.json');

const MAX_LIVE = 80; // new or changed pieces one request will send to the model; the daily run catches up with the rest
const memo = new Map(); // text hash -> packed vector, kept while this server instance is warm, so the same piece (a Pipeline row, say) is embedded once

// the saved file -> parsed vectors, or null when it is missing or damaged (the page still works from the facts)
function parseSaved(raw) {
  if (!raw) return null;
  try { return vf.parse(raw.text); } catch (e) { if (!(e instanceof vf.VectorError)) throw e; return null; }
}

async function withNew(pieces, vectors) {
  if (!process.env.GEMINI_API_KEY) return vectors;
  const have = vectors && vectors.model === embeddingModel && vectors.dims === embeddingDims ? vectors.items : new Map();
  const todo = pieces.filter((p) => p.kind === 'project' || p.type !== 'week').map(vf.describe).filter((d) => !(have.get(d.key) && have.get(d.key).h === d.h));
  if (!todo.length || todo.length > MAX_LIVE) return vectors;
  try {
    const fresh = todo.filter((d) => !memo.has(d.h));
    if (fresh.length) { const vecs = await gem.embed({ model: embeddingModel, texts: fresh.map((d) => d.text), dims: embeddingDims }); fresh.forEach((d, i) => memo.set(d.h, vf.pack(vecs[i]))); }
    const items = new Map(have); for (const d of todo) items.set(d.key, { h: d.h, u: vf.unpack(memo.get(d.h)) });
    return { model: embeddingModel, dims: embeddingDims, items };
  } catch (e) { if (!(e instanceof gem.GeminiFail)) throw e; return vectors; } // the model is unavailable: carry on with what there is
}

// the question as a vector, or null when there is no key or the model does not answer in time (the words alone then do the search)
const asked = new Map();
async function embedQuestion(q) {
  if (!process.env.GEMINI_API_KEY) return null;
  if (asked.has(q)) return asked.get(q);
  try {
    const [v] = await gem.embed({ model: embeddingModel, texts: [q], dims: embeddingDims });
    if (asked.size > 200) asked.clear(); asked.set(q, v); return v;
  } catch (e) { if (!(e instanceof gem.GeminiFail)) throw e; return null; }
}

const forget = () => { memo.clear(); asked.clear(); }; // for the tests: what a warm server remembers

module.exports = { MAX_LIVE, parseSaved, withNew, embedQuestion, forget };
