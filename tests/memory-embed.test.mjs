// Run: node --test tests/memory-embed.test.mjs   (fake Gemini on localhost; no network, no key)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './support.mjs';

const require = createRequire(import.meta.url);
const mf = require('../api/_lib/memory-format.js');
const vf = require('../api/_lib/vectors-format.js');
const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts/config.json'), 'utf8'));
const script = path.join(repoRoot, 'scripts', 'memory', 'embed.mjs');
const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'manual', created: '2026-12-01T00:00:00Z', repo: null, links: [], detail: '', facts: [], type: 'shipped', date: '2026-12-08', title: 'x', ...o });
const fake = (text) => Array.from({ length: cfg.embeddingDims }, (_, i) => crypto.createHash('sha1').update(`${text}${i}`).digest()[0] - 127.5); // stable numbers per text

let gem, tmp, calls, behave;
beforeEach(async () => {
  calls = []; behave = (reqs) => ({ status: 200, body: { embeddings: reqs.map((r) => ({ values: fake(r.content.parts[0].text) })) } });
  gem = await new Promise((done) => { const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const body = JSON.parse(b); calls.push({ url: q.url, key: q.headers['x-goog-api-key'], reqs: body.requests }); const x = behave(body.requests); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-')); fs.mkdirSync(path.join(tmp, 'memory')); fs.mkdirSync(path.join(tmp, 'code', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'code', 'notes', 'a-note.md'), '---\ntitle: A note\ndate: 2026-12\n---\n\nDrones sense each other.\n');
  fs.writeFileSync(path.join(tmp, 'code', 'projects.json'), JSON.stringify({ known: [], projects: [{ slug: 'skylane', name: 'Skylane', repo: 'KayzR1/skylane', website: 'Drone traffic.', readme: '' }, { slug: 'secret', name: 'Secret', repo: 'KayzR1/secret', hidden: true, website: 'hidden', readme: '' }] }));
  save([E({ id: 'aa1', title: 'Radar noise' }), E({ id: 'aa2', title: 'Gone', deleted: true }), E({ id: 'week:2026-12-01', type: 'week', source: 'auto', title: 'A week' })]);
});
afterEach(() => { gem.closeAllConnections(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const save = (list) => fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth(list));
const vectors = () => vf.parse(fs.readFileSync(path.join(tmp, 'memory', 'vectors.json'), 'utf8'));
const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], { env: { ...process.env, GEMINI_API_KEY: 'k', MEMORY_DIR: path.join(tmp, 'memory'), CODE: path.join(tmp, 'code'), GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra } }, (err, o, e) => done({ code: err ? err.code : 0, out: o + e })));

test('embeds entries, notes and public projects with the configured model, and skips summaries, deleted entries and hidden projects', async () => {
  const r = await run(); assert.equal(r.code, 0, r.out); const v = vectors();
  assert.deepEqual([...v.items.keys()].sort(), ['e:aa1', 'n:a-note', 'p:skylane']); assert.equal(v.model, cfg.embeddingModel); assert.equal(v.dims, cfg.embeddingDims);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, `/v1beta/models/${cfg.embeddingModel}:batchEmbedContents`); assert.equal(calls[0].key, 'k');
  assert.deepEqual([...new Set(calls[0].reqs.map((q) => q.outputDimensionality))], [cfg.embeddingDims]); assert.ok(calls[0].reqs.every((q) => q.model === `models/${cfg.embeddingModel}` && q.taskType === 'SEMANTIC_SIMILARITY'));
  const sent = calls[0].reqs.map((q) => q.content.parts[0].text).join('\n'); assert.match(sent, /Radar noise/); assert.match(sent, /Drones sense each other/); assert.doesNotMatch(sent, /A week|Gone|hidden/);
  for (const { u } of v.items.values()) assert.ok(Math.abs(Math.sqrt(u.reduce((n, x) => n + (x / 127) ** 2, 0)) - 1) < 0.05); // unit length
});

test('only new or changed pieces are sent on the next run; removed pieces are dropped', async () => {
  await run(); calls.length = 0; await run(); assert.equal(calls.length, 0);
  save([E({ id: 'aa1', title: 'Radar noise, changed' })]); fs.rmSync(path.join(tmp, 'code', 'notes', 'a-note.md')); await run();
  assert.equal(calls.length, 1); assert.equal(calls[0].reqs.length, 1); assert.match(calls[0].reqs[0].content.parts[0].text, /changed/); assert.deepEqual([...vectors().items.keys()].sort(), ['e:aa1', 'p:skylane']);
});

test('a different model or size starts over; MAX_NEW limits a run and the rest waits', async () => {
  await run(); calls.length = 0; const f = path.join(tmp, 'memory', 'vectors.json'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(`"model":"${cfg.embeddingModel}"`, '"model":"old-model"')); await run(); assert.equal(calls[0].reqs.length, 3);
  fs.rmSync(f); calls.length = 0; const r = await run({ MAX_NEW: '2' }); assert.equal(calls[0].reqs.length, 2); assert.equal(vectors().items.size, 2); assert.match(r.out, /1 waiting/);
  calls.length = 0; await run({ MAX_NEW: '2' }); assert.equal(vectors().items.size, 3);
});

test('an outage keeps what exists and never fails the run; a bad key does; a wrong-shaped reply is refused', async () => {
  await run(); const before = fs.readFileSync(path.join(tmp, 'memory', 'vectors.json'), 'utf8'); save([E({ id: 'aa1', title: 'New title' })]);
  behave = () => ({ status: 503, body: {} }); let r = await run(); assert.equal(r.code, 0); assert.equal(fs.readFileSync(path.join(tmp, 'memory', 'vectors.json'), 'utf8'), before); assert.match(r.out, /warning/);
  behave = () => ({ status: 403, body: {} }); r = await run(); assert.equal(r.code, 1);
  behave = (reqs) => ({ status: 200, body: { embeddings: reqs.map(() => ({ values: [1, 2, 3] })) } }); r = await run(); assert.equal(r.code, 0); assert.equal(fs.readFileSync(path.join(tmp, 'memory', 'vectors.json'), 'utf8'), before);
  r = await run({ GEMINI_API_KEY: '' }); assert.equal(r.code, 1);
});

test('DRY_RUN writes nothing, and the vectors file is readable by the server code', async () => {
  await run({ DRY_RUN: '1' }); assert.ok(!fs.existsSync(path.join(tmp, 'memory', 'vectors.json')));
  await run(); const v = vf.parse(fs.readFileSync(path.join(tmp, 'memory', 'vectors.json'), 'utf8')); assert.ok(vf.cosine(v.items.get('e:aa1').u, v.items.get('e:aa1').u) > 0.99);
});
