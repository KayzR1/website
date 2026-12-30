'use strict';
// memory/vectors.json: what a trained embedding model (Gemini) made of each piece of your memory. Every text becomes a list of
// numbers; texts that mean similar things get similar numbers, whatever words they use. Stored as unit-length vectors squeezed
// to one byte per number (base64), keyed by what the piece is, with a hash of its text so it is only re-made when it changes.
const crypto = require('node:crypto');

class VectorError extends Error {}
const bad = (m) => { throw new VectorError(m); };
const hash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

function pack(values) { // numbers -> unit length -> int8 -> base64
  const norm = Math.sqrt(values.reduce((n, x) => n + x * x, 0)); if (!norm) bad('An embedding was all zeros.');
  return Buffer.from(Int8Array.from(values, (x) => Math.round((x / norm) * 127))).toString('base64');
}
const unpack = (b64) => new Int8Array(Buffer.from(b64, 'base64'));
function cosine(a, b) {
  let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

function parse(raw) {
  let d; try { d = JSON.parse(raw); } catch { bad('The vectors file is not valid JSON.'); }
  if (!d || typeof d.model !== 'string' || !Number.isInteger(d.dims) || d.dims < 8 || d.dims > 1024 || !d.items || typeof d.items !== 'object' || Array.isArray(d.items)) bad('The vectors file has the wrong shape.');
  const items = new Map();
  for (const [k, v] of Object.entries(d.items)) {
    if (!/^[enp]:[A-Za-z0-9:#._/-]{1,200}$/.test(k)) bad('A vector has a bad key.');
    if (!v || typeof v.h !== 'string' || typeof v.v !== 'string') bad('A vector is damaged.');
    const u = unpack(v.v); if (u.length !== d.dims) bad('A vector has the wrong size.');
    items.set(k, { h: v.h, u });
  }
  return { model: d.model, dims: d.dims, items };
}
function serialize({ model, dims, items }) { // items: Map key -> { h, b64 }
  const sorted = Object.fromEntries([...items].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, { h: v.h, v: v.b64 }]));
  return `${JSON.stringify({ model, dims, items: sorted })}\n`;
}

// a piece of memory (see search-format) -> the key it is stored under, the text the model reads, and that text's hash.
// The daily script (scripts/memory/embed.mjs) and the live map (api/links.js) both use this, so they always agree.
function describe(p) {
  const text = `${p.title}\n${p.text}`.replace(/\s+/g, ' ').trim().slice(0, 2000);
  return { key: `${p.kind === 'pipeline' ? 'x' : p.kind[0]}:${p.id}`, text, h: hash(text) }; // x: a Pipeline row, which is only ever embedded live, never saved
}
module.exports = { VectorError, hash, pack, unpack, cosine, parse, serialize, describe };
