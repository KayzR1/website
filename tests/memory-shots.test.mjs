// Run: node --test tests/memory-shots.test.mjs   (a local page and a fake Chrome; no network)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './support.mjs';
import { chunk } from './pictures.mjs';

const require = createRequire(import.meta.url);
const cf = require('../api/_lib/candidates-format.js');
const imgfmt = require('../api/_lib/image-format.js');
const script = path.join(repoRoot, 'scripts', 'memory', 'shots.mjs');
const entry = (repo) => ({ id: 'pr:x#1', date: '2026-12-16', type: 'shipped', repo, title: 'Did a thing', facts: [], links: [] });
const C = (o = {}) => cf.cleanCandidate({ id: 'cand-2026-12-10-ab12', status: 'drafted', created: '2026-12-10T12:00:00Z', updated: '2026-12-10T12:00:00Z', title: 'A story title', why: [], question: 'q?', answer: 'a', score: 8, entries: [entry('KayzR1/skylane')], draft: { text: 'Text.', comment: '', format: 'project', created: '2026-12-11T12:00:00Z' }, ...o });

let demo, tmp, status, calls;
beforeEach(async () => {
  status = 200; calls = [];
  demo = await new Promise((done) => { const s = http.createServer((q, r) => { calls.push(q.url); r.statusCode = status; r.end('<h1>demo</h1>'); }); s.listen(0, '127.0.0.1', () => done(s)); });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')); fs.mkdirSync(path.join(tmp, 'memory')); fs.mkdirSync(path.join(tmp, 'code'));
  // a fake Chrome: answers the debugging pipe like the real one (fd 3 in, fd 4 out, messages end with a NUL), records its arguments and
  // when the picture was asked for, and hands back a noisy PNG (or a tiny blank one)
  const noisy = Buffer.alloc(200 * (1 + 200 * 3)); for (let y = 0; y < 200; y++) { noisy[y * 601] = 0; for (let i = 1; i < 601; i++) noisy[y * 601 + i] = (y * 31 + i * 17 + ((i * y) % 7)) & 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(200, 0); ihdr.writeUInt32BE(200, 4); ihdr[8] = 8; ihdr[9] = 2;
  const good = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(noisy, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(path.join(tmp, 'good.png'), good);
  fs.writeFileSync(path.join(tmp, 'chrome.mjs'), `import fs from 'node:fs'; const a = process.argv.slice(2); const log = (o) => fs.appendFileSync(${JSON.stringify(path.join(tmp, 'args.log'))}, JSON.stringify(o) + '\\n'); log(a);
const rd = fs.createReadStream(null, { fd: 3 }), out = fs.createWriteStream(null, { fd: 4 }); let buf = '', navigated = 0;
const reply = (m, result) => out.write(JSON.stringify({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result }) + '\\0');
rd.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\0')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  if (m.method === 'Target.createTarget') reply(m, { targetId: 't1' });
  else if (m.method === 'Target.attachToTarget') reply(m, { sessionId: 's1' });
  else if (m.method === 'Page.navigate') { navigated = Date.now(); log({ navigate: m.params.url }); reply(m, {}); out.write(JSON.stringify({ method: 'Page.loadEventFired', sessionId: 's1', params: {} }) + '\\0'); }
  else if (m.method === 'Page.captureScreenshot') { log({ shotAfterMs: Date.now() - navigated }); reply(m, { data: (process.env.BLANK ? Buffer.alloc(100) : fs.readFileSync(${JSON.stringify(path.join(tmp, 'good.png'))})).toString('base64') }); }
  else reply(m, {}); } });
rd.on('end', () => process.exit(0));`);
  fs.writeFileSync(path.join(tmp, 'chrome'), `#!/bin/sh\nexec ${process.execPath} ${path.join(tmp, 'chrome.mjs')} "$@"\n`, { mode: 0o755 });
  setup();
});
afterEach(() => { demo.closeAllConnections(); demo.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const url = () => `http://127.0.0.1:${demo.address().port}/`;
const setup = (projects) => { fs.writeFileSync(path.join(tmp, 'code', 'projects.json'), JSON.stringify({ known: [], projects: projects || [{ slug: 'skylane', repo: 'KayzR1/skylane', live: url() }, { slug: 'secret', repo: 'KayzR1/secret', hidden: true, live: url() + 'secret' }, { slug: 'nolive', repo: 'KayzR1/nolive', live: null }] })); };
const save = (list) => fs.writeFileSync(path.join(tmp, 'memory', 'candidates.json'), cf.serializeCandidates(list));
const pics = () => (fs.existsSync(path.join(tmp, 'memory', 'images')) ? fs.readdirSync(path.join(tmp, 'memory', 'images')) : []);
const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], { env: { ...process.env, MEMORY_DIR: path.join(tmp, 'memory'), CODE: path.join(tmp, 'code'), CHROME: path.join(tmp, 'chrome'), ALLOW_HTTP: '1', SHOT_WAIT: '500', ...extra } }, (err, o, e) => done({ code: err ? err.code : 0, out: o + e })));

test('a drafted story gets a picture of its live demo, saved as a plain checked image', async () => {
  save([C()]); const r = await run(); assert.equal(r.code, 0, r.out); const [name] = pics(); assert.match(name, /^cand-2026-12-10-ab12\.(jpg|png)$/);
  const info = imgfmt.inspect(fs.readFileSync(path.join(tmp, 'memory', 'images', name))); assert.ok(info.width > 0);
  const log = fs.readFileSync(path.join(tmp, 'args.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), args = log[0]; assert.ok(args.includes('--incognito')); assert.ok(args.includes('--remote-debugging-pipe'));
  assert.equal(log.find((l) => l.navigate).navigate, url()); assert.ok(log.find((l) => l.shotAfterMs !== undefined).shotAfterMs >= 450, 'the picture is taken only after the page has really run for SHOT_WAIT');
});

test('only drafted stories without a picture, only their own project demo, never a hidden or missing one', async () => {
  save([C({ id: 'cand-2026-12-11-b2', status: 'answered', draft: undefined }), C({ id: 'cand-2026-12-12-c3', entries: [entry('KayzR1/secret')] }), C({ id: 'cand-2026-12-13-d4', entries: [entry('KayzR1/nolive')] }), C({ id: 'cand-2026-12-14-e5', entries: [entry('KayzR1/unknown')] })]);
  const r = await run(); assert.equal(r.code, 0); assert.deepEqual(pics(), []); assert.equal(calls.length, 0); assert.match(r.out, /no live demo/);
});

test('a story that already has a picture is left alone; MAX_SHOTS limits a run', async () => {
  save([C(), C({ id: 'cand-2026-12-11-b2' }), C({ id: 'cand-2026-12-12-c3' })]); fs.mkdirSync(path.join(tmp, 'memory', 'images')); fs.writeFileSync(path.join(tmp, 'memory', 'images', 'cand-2026-12-10-ab12.png'), 'old');
  await run({ MAX_SHOTS: '1' }); assert.equal(pics().length, 2); assert.equal(fs.readFileSync(path.join(tmp, 'memory', 'images', 'cand-2026-12-10-ab12.png'), 'utf8'), 'old');
});

test('a page that fails or comes out blank saves nothing and never fails the run', async () => {
  save([C()]); status = 500; let r = await run(); assert.equal(r.code, 0); assert.deepEqual(pics(), []); assert.match(r.out, /answered 500/);
  status = 200; r = await run({ BLANK: '1' }); assert.equal(r.code, 0); assert.deepEqual(pics(), []); assert.match(r.out, /blank/);
  r = await run({ CHROME: '/nonexistent/chrome' }); assert.equal(r.code, 0); assert.deepEqual(pics(), []); assert.match(r.out, /no picture/);
});

test('only https demo links are opened unless a test allows http', async () => {
  save([C()]); await run({ ALLOW_HTTP: '' }); assert.deepEqual(pics(), []); assert.equal(calls.length, 0);
});

test('nothing to do, and DRY_RUN writes nothing', async () => {
  save([C({ status: 'answered', draft: undefined })]); assert.match((await run()).out, /No drafted story needs a picture/);
  save([C()]); const r = await run({ DRY_RUN: '1' }); assert.match(r.out, /\+ cand-2026-12-10-ab12/); assert.deepEqual(pics(), []);
});
