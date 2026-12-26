'use strict';
const lf = require('./_lib/links-format');
const vf = require('./_lib/vectors-format');
const gem = require('./_lib/gemini');
const { embeddingModel, embeddingDims } = require('../scripts/config.json');
const gh = require('./_lib/github');
const { allPieces } = require('./_lib/memory-pieces');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead } = require('./_lib/http');
const { requireSession } = require('./_lib/session');

const MAX_LIVE = 25; // how many new or changed pieces one map request will send to the model; the daily run catches up with the rest

// Pieces added or edited since the daily run have no vector yet. Give them one now (kept in memory for this answer only: the
// daily run is what saves vectors), so a new log entry, note or project is linked by meaning as soon as the map is opened.
async function withNew(pieces, vectors) {
  if (!process.env.GEMINI_API_KEY) return vectors;
  const have = vectors && vectors.model === embeddingModel && vectors.dims === embeddingDims ? vectors.items : new Map();
  const todo = pieces.filter((p) => p.kind === 'project' || p.type !== 'week').map(vf.describe).filter((d) => !(have.get(d.key) && have.get(d.key).h === d.h));
  if (!todo.length || todo.length > MAX_LIVE) return vectors;
  try {
    const vecs = await gem.embed({ model: embeddingModel, texts: todo.map((d) => d.text), dims: embeddingDims });
    const items = new Map(have); todo.forEach((d, i) => items.set(d.key, { h: d.h, u: vf.unpack(vf.pack(vecs[i])) }));
    return { model: embeddingModel, dims: embeddingDims, items };
  } catch (e) { if (!(e instanceof gem.GeminiFail)) throw e; return vectors; } // the model is unavailable: the map still shows what it had
}

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method !== 'GET') throw new ApiError(405, 'method', 'Method not allowed.');
    checkRead(req);
    const s = await requireSession(req, res, c);
    const [pieces, raw] = await Promise.all([allPieces(c, s.at), gh.getFile(c, s.at, c.drafts, 'memory/vectors.json')]);
    let vectors = null; if (raw) { try { vectors = vf.parse(raw.text); } catch (e) { if (!(e instanceof vf.VectorError)) throw e; /* a damaged file: the map still shows the facts */ } }
    vectors = await withNew(pieces, vectors);
    return json(res, 200, lf.build(pieces, vectors));
  } catch (e) { fail(res, e); }
};
