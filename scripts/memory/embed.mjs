// Gives every piece of your memory (log entries, notes, public project descriptions) a meaning-vector from a trained embedding
// model, so the map of connections can link things that mean the same without sharing words. Only new or changed pieces are
// sent; the rest are kept. The result is memory/vectors.json in the private repo. A summary entry is skipped (it only repeats
// the entries of its week). Nothing here changes an entry.
//
// Env: GEMINI_API_KEY (required), MEMORY_DIR=memory, CODE=. (website checkout: notes/ and projects.json), DRY_RUN=1,
//      MAX_NEW=200 pieces per run (the rest wait for the next run)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GeminiError, embedBatch } from '../gemini.mjs';

const require = createRequire(import.meta.url);
const mf = require('../../api/_lib/memory-format.js');
const sf = require('../../api/_lib/search-format.js');
const vf = require('../../api/_lib/vectors-format.js');
const mk = require('../../api/_lib/marks-format.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const dir = process.env.MEMORY_DIR || 'memory';
const code = process.env.CODE || root;
const DRY = !!process.env.DRY_RUN;
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };

function pieces() {
  const out = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}\.json$/.test(x)) : []) {
    const mfile = path.join(dir, 'marks', f); let items = null; try { if (fs.existsSync(mfile)) items = mk.parseFile(fs.readFileSync(mfile, 'utf8')); } catch (e) { if (!(e instanceof mk.MarksError)) throw e; }
    out.push(...mk.attach(mf.visible(mf.parseMonth(fs.readFileSync(path.join(dir, f), 'utf8'))), items).filter((e) => e.type !== 'week').map(sf.fromEntry));
  }
  const notes = path.join(code, 'notes');
  if (fs.existsSync(notes)) for (const f of fs.readdirSync(notes).filter((x) => x.endsWith('.md'))) out.push(sf.fromNote(f.replace(/\.md$/, ''), fs.readFileSync(path.join(notes, f), 'utf8')));
  out.push(...(readJson(path.join(code, 'projects.json'), { projects: [] }).projects || []).filter((p) => !p.hidden).map(sf.fromProject));
  return out.map(vf.describe);
}

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set.');
  const model = cfg.embeddingModel, dims = cfg.embeddingDims;
  const file = path.join(dir, 'vectors.json');
  let old = new Map();
  if (fs.existsSync(file)) { try { const p = vf.parse(fs.readFileSync(file, 'utf8')); if (p.model === model && p.dims === dims) old = new Map([...p.items].map(([k, v]) => [k, { h: v.h, b64: Buffer.from(v.u).toString('base64') }])); } catch (e) { if (!(e instanceof vf.VectorError)) throw e; } }
  const all = pieces(); const items = new Map();
  const todo = [];
  for (const p of all) { const o = old.get(p.key); if (o && o.h === p.h) items.set(p.key, o); else todo.push(p); }
  const batch = todo.slice(0, Number(process.env.MAX_NEW || 200));
  let made = 0;
  try {
    for (let i = 0; i < batch.length; i += 50) {
      const part = batch.slice(i, i + 50), vecs = await embedBatch({ model, texts: part.map((p) => p.text), dims });
      part.forEach((p, k) => items.set(p.key, { h: p.h, b64: vf.pack(vecs[k]) })); made += part.length;
    }
  } catch (e) {
    if (!(e instanceof GeminiError || e instanceof vf.VectorError)) throw e;
    if (e.auth) throw new Error(`Gemini refused the key (${e.message}).`);
    console.log(`::warning::Embeddings failed (${e.message}). The pieces made so far are kept; the rest are tried again on the next run.`);
  }
  // keep what was made, and old vectors of pieces that changed until their new ones exist
  for (const p of todo) if (!items.has(p.key) && old.has(p.key)) items.set(p.key, old.get(p.key));
  if (!DRY && (made || items.size !== old.size || [...items].some(([k, v]) => old.get(k)?.h !== v.h))) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, vf.serialize({ model, dims, items })); }
  console.log(`${all.length} pieces, ${made} embedded now, ${todo.length - made} waiting.`);
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
