// Run: node --test tests/memory-review.test.mjs   (fake Gemini on localhost; no network, no key)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './support.mjs';

const require = createRequire(import.meta.url);
const mf = require('../api/_lib/memory-format.js'), cf = require('../api/_lib/candidates-format.js');
const script = path.join(repoRoot, 'scripts', 'memory', 'review.mjs');
const NOW = '2026-12-10T12:00:00Z';
const reply = (o) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] });
const YES = (o = {}) => reply({ post: true, reason: 'A clear before and after with a number.', entry_ids: ['pr:KayzR1/skylane#7'], title: 'Making Skylane handle 300 drones', why: ['The sim went from 40 to 300 drones'], question: 'What surprised you when the grid worked?', concrete: 5, score: 9, ...o });
const NO = reply({ post: false, reason: 'Only small fixes this week.', entry_ids: [], title: '', why: [], question: '', concrete: 1, score: 1 });
const E = (o) => mf.cleanEntry({ id: 'x', date: '2026-12-08', type: 'shipped', title: 'A thing', created: '2026-12-09T00:00:00Z', source: 'github', ...o });
const ENTRIES = [
  E({ id: 'pr:KayzR1/skylane#7', title: 'Replaced the collision check with a grid', facts: ['The sim went from 40 to 300 drones'], repo: 'KayzR1/skylane', links: ['https://github.com/KayzR1/skylane/pull/7'], detail: 'Grid collision check' }),
  E({ id: 'commits:KayzR1/frank:2026-12-08', type: 'fixed', title: 'Fixed the reminder text sending twice', repo: 'KayzR1/frank' }),
];

let gem, tmp, prompts, behave;
const listen = (fn) => new Promise((done) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => done(s)); });
beforeEach(async () => {
  prompts = []; behave = () => ({ status: 200, body: YES() });
  gem = await listen((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { prompts.push(JSON.parse(b).contents[0].parts[0].text); const x = behave(prompts.length); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-')); fs.mkdirSync(path.join(tmp, 'memory'));
  fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth(ENTRIES));
});
afterEach(() => { gem.closeAllConnections(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], { env: { ...process.env, GEMINI_API_KEY: 'k', MEMORY_DIR: path.join(tmp, 'memory'), NOW, GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra } }, (err, o, e) => done({ code: err ? err.code : 0, out: o + e })));
const cands = () => { const f = path.join(tmp, 'memory', 'candidates.json'); return fs.existsSync(f) ? cf.parseCandidates(fs.readFileSync(f, 'utf8')) : []; };
const review = () => cf.parseReview(fs.readFileSync(path.join(tmp, 'memory', 'review.json'), 'utf8'));

test('a story that passes becomes one candidate, with the facts copied from your entries and one question', async () => {
  const r = await run(); assert.equal(r.code, 0, r.out); const [c] = cands();
  assert.equal(c.status, 'new'); assert.equal(c.title, 'Making Skylane handle 300 drones'); assert.equal(c.question, 'What surprised you when the grid worked?'); assert.equal(c.score, 9); assert.equal(c.answer, '');
  assert.deepEqual(c.entries.map((e) => e.id), ['pr:KayzR1/skylane#7']); assert.deepEqual(c.entries[0].facts, ['The sim went from 40 to 300 drones']); assert.deepEqual(c.entries[0].links, ['https://github.com/KayzR1/skylane/pull/7']);
  assert.equal(review().result.kind, 'candidate'); assert.equal(review().lastReviewed, '2026-12-10T12:00:00.000Z'); assert.match(c.id, /^cand-2026-12-10-/);
});

test('the prompt is strict, lists the entries, and tells the model never to invent', async () => {
  await run(); assert.match(prompts[0], /most weeks the right answer is "no post"/); assert.match(prompts[0], /Never invent anything/); assert.match(prompts[0], /id: pr:KayzR1\/skylane#7/); assert.match(prompts[0], /Fixed the reminder text sending twice/);
});

test('"no post" is a normal result: nothing is created and the reason is kept', async () => {
  behave = () => ({ status: 200, body: NO }); const r = await run(); assert.equal(r.code, 0); assert.deepEqual(cands(), []); assert.deepEqual([review().result.kind, review().result.reason], ['none', 'Only small fixes this week.']);
});

test('the bar is enforced in code: a low score or low concreteness is recorded as below the bar, not offered', async () => {
  for (const o of [{ score: 6 }, { concrete: 2 }]) { fs.rmSync(path.join(tmp, 'memory', 'review.json'), { force: true }); behave = () => ({ status: 200, body: YES(o) }); await run(); assert.deepEqual(cands(), []); assert.equal(review().result.kind, 'below-bar'); assert.match(review().result.reason, /under the bar/); }
  fs.rmSync(path.join(tmp, 'memory', 'review.json')); await run({ MIN_SCORE: '5' }); assert.equal(cands().length, 0); // concrete 2 is still below the bar of 3
});

test('only one candidate per week, however good the next story is', async () => {
  await run(); assert.equal(cands().length, 1); const n = prompts.length;
  fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth([...ENTRIES, E({ id: 'manual-n1', type: 'win', title: 'Won a hackathon', created: '2026-12-10T13:00:00Z', source: 'manual' })]));
  const r = await run({ NOW: '2026-12-14T12:00:00Z' }); assert.match(r.out, /at most one every 7 days/); assert.equal(prompts.length, n); assert.equal(cands().length, 1);
  behave = () => ({ status: 200, body: YES({ entry_ids: ['manual-n1'], title: 'Winning a hackathon' }) }); await run({ NOW: '2026-12-18T12:00:00Z' }); assert.equal(cands().length, 2); // a week later it may
});

test('nothing new since the last check: Gemini is not asked again', async () => {
  behave = () => ({ status: 200, body: NO }); await run(); const n = prompts.length; const r = await run({ NOW: '2026-12-11T12:00:00Z' }); assert.match(r.out, /Nothing new since the last check/); assert.equal(prompts.length, n);
  fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth([...ENTRIES, E({ id: 'manual-n1', type: 'win', title: 'Won a hackathon', created: '2026-12-11T20:00:00Z', source: 'manual' })]));
  await run({ NOW: '2026-12-12T12:00:00Z' }); assert.equal(prompts.length, n + 1);
});

test('entries already used in a candidate, deleted entries and entries older than the window are never offered', async () => {
  await run(); fs.rmSync(path.join(tmp, 'memory', 'review.json'));
  fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth([...ENTRIES, E({ id: 'manual-del', title: 'Deleted one', deleted: true, source: 'manual' }), E({ id: 'manual-old', date: '2026-11-01', title: 'Very old one', source: 'manual' })]));
  await run({ NOW: '2026-12-20T12:00:00Z' }); const last = prompts.at(-1); assert.doesNotMatch(last, /id: pr:KayzR1\/skylane#7/); assert.doesNotMatch(last, /Deleted one|Very old one/); assert.match(last, /Fixed the reminder/);
  assert.match(last, /Making Skylane handle 300 drones/); // listed as a recent post, so it is not repeated
});

test('a verdict naming entries that do not exist, or with markup, is rejected and nothing is stored', async () => {
  for (const o of [{ entry_ids: ['made-up-id'] }, { entry_ids: [] }, { question: '' }, { score: 11 }, { why: [] }, { concrete: 'high' }]) {
    behave = () => ({ status: 200, body: YES(o) }); const r = await run(); assert.equal(r.code, 0); assert.deepEqual(cands(), []); assert.ok(!fs.existsSync(path.join(tmp, 'memory', 'review.json')), JSON.stringify(o));
  }
});

test('quoted code names keep their words but lose the markup', async () => {
  behave = () => ({ status: 200, body: YES({ title: 'Making `Skylane` handle **300** drones', question: 'What surprised you about `grid[i]`?', why: ['Went from `40` to 300'] }) }); await run();
  const [c] = cands(); assert.equal(c.title, 'Making Skylane handle 300 drones'); assert.equal(c.question, 'What surprised you about gridi?'); assert.deepEqual(c.why, ['Went from 40 to 300']);
});

test('a Gemini outage changes nothing and tries again next run; a bad key or no key turns the run red', async () => {
  behave = () => ({ status: 503, body: {} }); let r = await run(); assert.equal(r.code, 0); assert.match(r.out, /warning/); assert.ok(!fs.existsSync(path.join(tmp, 'memory', 'review.json')));
  behave = () => ({ status: 403, body: {} }); r = await run(); assert.equal(r.code, 1);
  r = await run({ GEMINI_API_KEY: '' }); assert.equal(r.code, 1); assert.match(r.out, /GEMINI_API_KEY is not set/);
});

test('DRY_RUN writes nothing', async () => {
  const r = await run({ DRY_RUN: '1' }); assert.equal(r.code, 0); assert.deepEqual(cands(), []); assert.ok(!fs.existsSync(path.join(tmp, 'memory', 'review.json')));
});

test('formats: candidates and review files round-trip, and bad ones are refused', () => {
  const c = { id: 'cand-2026-12-10-ab12', status: 'new', created: NOW, updated: NOW, title: 'T title', why: ['w'], question: 'Q?', answer: '', score: 8, entries: [{ ...ENTRIES[0] }] };
  assert.deepEqual(cf.parseCandidates(cf.serializeCandidates([cf.cleanCandidate(c)])), [cf.cleanCandidate(c)]);
  for (const bad of [{ ...c, id: 'nope' }, { ...c, status: 'posted' }, { ...c, score: 0 }, { ...c, entries: [] }, { ...c, why: ['a', 'b', 'c', 'd'] }, { ...c, title: '<b>x</b>' }]) assert.throws(() => cf.cleanCandidate(bad), cf.CandidateError);
  assert.throws(() => cf.cleanAnswer('x'.repeat(801)), cf.CandidateError); assert.throws(() => cf.cleanAnswer('a <script>'), cf.CandidateError); assert.equal(cf.cleanAnswer('  a\r\n\r\n\r\n\r\nb  '), 'a\n\nb');
  assert.deepEqual(cf.parseReview(cf.serializeReview(cf.EMPTY_REVIEW)), cf.EMPTY_REVIEW); assert.throws(() => cf.parseReview('{"lastReviewed":"x"}'), cf.CandidateError);
});

test('your LinkedIn profile and past posts go into the prompt, so it does not suggest what you already posted; a damaged file is ignored with a warning', async () => {
  const li = require('../api/_lib/linkedin-format.js');
  fs.writeFileSync(path.join(tmp, 'memory', 'linkedin.json'), li.serialize({ profile: 'Student building drone software.', posts: [{ date: '2026-11-02', text: 'I rebuilt my collision check as a grid and it went from 40 to 300 drones.', note: 'Skylane, the weekend before the demo' }] }));
  const r = await run(); assert.equal(r.code, 0, r.out); assert.match(prompts[0], /Student building drone software\./); assert.match(prompts[0], /2026-11-02: I rebuilt my collision check as a grid/); assert.match(prompts[0], /story: Skylane, the weekend before the demo/); assert.match(prompts[0], /never suggest the same story/);
  fs.rmSync(path.join(tmp, 'memory', 'candidates.json'), { force: true }); fs.rmSync(path.join(tmp, 'memory', 'review.json'), { force: true }); prompts.length = 0; fs.writeFileSync(path.join(tmp, 'memory', 'linkedin.json'), '{broken');
  const r2 = await run(); assert.equal(r2.code, 0, r2.out); assert.match(r2.out, /::warning::linkedin\.json was not used/); assert.doesNotMatch(prompts[0], /ALREADY MADE ON LINKEDIN/);
});
