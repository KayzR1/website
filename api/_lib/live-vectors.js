'use strict';
// Meaning-vectors for pieces of memory the daily run has not embedded yet (a new entry, note or project, or one that changed), made
// when someone asks, kept in memory for that answer only: the daily run (scripts/memory/embed.mjs) is what saves vectors.
// Used by the map (api/links.js) and by Ask (api/ask.js).
const vf = require('./vectors-format');
const gem = require('./gemini');
const { embeddingModel, embeddingDims } = require('../../scripts/config.json');

const MAX_LIVE = 25; // new or changed pieces one request will send to the model; the daily run catches up with the rest

// the saved file -> parsed vectors, or null when it is missing or damaged (the page still works from the facts)
function parseSaved(raw) {
  if (!raw) return null;
  try { return vf.parse(raw.text); } catch (e) { if (!(e instanceof vf.VectorError)) throw e; return null; }
}

async function withNew(pieces, vectors) {
  if (!process.env.GEMINI_API_KEY) return vectors;
  const have = vectors && vectors.model === embeddingModel && vectors.dims === embeddingDims ? vectors.items : new Map();
  const todo = pieces.filter((p) => p.kind !== 'pipeline' && (p.kind === 'project' || p.type !== 'week')).map(vf.describe).filter((d) => !(have.get(d.key) && have.get(d.key).h === d.h));
  if (!todo.length || todo.length > MAX_LIVE) return vectors;
  try {
    const vecs = await gem.embed({ model: embeddingModel, texts: todo.map((d) => d.text), dims: embeddingDims });
    const items = new Map(have); todo.forEach((d, i) => items.set(d.key, { h: d.h, u: vf.unpack(vf.pack(vecs[i])) }));
    return { model: embeddingModel, dims: embeddingDims, items };
  } catch (e) { if (!(e instanceof gem.GeminiFail)) throw e; return vectors; } // the model is unavailable: carry on with what there is
}

module.exports = { MAX_LIVE, parseSaved, withNew };
