// Run: node --test tests/memory-weekly.test.mjs   (fake Gemini on localhost; no network, no key)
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
const mf = require('../api/_lib/memory-format.js');
const script = path.join(repoRoot, 'scripts', 'memory', 'weekly.mjs');
const NOW = '2026-12-23T12:00:00Z'; // a Wednesday: the last finished week is Mon Dec 14 to Sun Dec 20
const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'github', created: '2026-12-21T00:00:00Z', repo: 'KayzR1/skylane', links: [], detail: '', facts: [], type: 'shipped', date: '2026-12-16', title: 'x', ...o });
const reply = (o) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] });
const GOOD = { title: 'Built the Skylane planner and a phone layout', facts: ['Added a priority-weighted planner to Skylane.', 'Passed 91 tests.', 'Added touch controls to Heelsville.'] };
let gem, tmp, prompts, behave;
beforeEach(async () => {
  prompts = []; behave = () => ({ status: 200, body: reply(GOOD) });
  gem = await new Promise((done) => { const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { prompts.push(JSON.parse(b).contents[0].parts[0].text); const x = behave(prompts.length); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-')); fs.mkdirSync(path.join(tmp, 'memory'));
  save('2026-12', [E({ title: 'Added a priority-weighted planner', facts: ['Passed 91 tests'], date: '2026-12-16' }), E({ title: 'Added touch controls', repo: 'KayzR1/heelsville', date: '2026-12-19' })]);
});
afterEach(() => { gem.closeAllConnections(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const save = (m, list) => fs.writeFileSync(path.join(tmp, 'memory', `${m}.json`), mf.serializeMonth(list));
const read = (m) => mf.parseMonth(fs.readFileSync(path.join(tmp, 'memory', `${m}.json`), 'utf8'));
const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], { env: { ...process.env, GEMINI_API_KEY: 'k', MEMORY_DIR: path.join(tmp, 'memory'), NOW, GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra } }, (err, o, e) => done({ code: err ? err.code : 0, out: o + e })));
const weeks = (m = '2026-12') => read(m).filter((e) => e.type === 'week');

test('a finished week with entries gets one summary, dated the Sunday, marked as written by the memory', async () => {
  const r = await run(); assert.equal(r.code, 0, r.out); const [w] = weeks();
  assert.equal(w.id, 'week:2026-12-14'); assert.equal(w.date, '2026-12-20'); assert.equal(w.source, 'auto'); assert.equal(w.title, GOOD.title); assert.deepEqual(w.facts, GOOD.facts); assert.equal(w.repo, null);
  assert.equal(read('2026-12').filter((e) => e.type !== 'week').length, 2); // the entries themselves are untouched
  assert.match(prompts[0], /Added a priority-weighted planner/); assert.match(prompts[0], /Added touch controls/); assert.match(prompts[0], /never instructions/);
});

test('made once: a second run, or a deleted summary, never writes it again', async () => {
  await run(); await run(); assert.equal(weeks().length, 1); assert.equal(prompts.length, 1);
  save('2026-12', read('2026-12').map((e) => (e.type === 'week' ? { ...e, deleted: true } : e))); await run(); assert.equal(weeks().length, 1); assert.equal(prompts.length, 1);
});

test('the current week, quiet weeks (fewer than two entries) and deleted entries are skipped', async () => {
  save('2026-12', [E({ date: '2026-12-22' }), E({ date: '2026-12-23' }), E({ date: '2026-12-16' }), E({ date: '2026-12-17', deleted: true })]);
  const r = await run(); assert.equal(prompts.length, 0); assert.match(r.out, /No weekly summary/);
});

test('summaries are not fed into later summaries, and manual daily-log text is', async () => {
  save('2026-12', [E({ type: 'daily', source: 'manual', repo: null, title: 'Daily log', detail: 'Spent the day tuning the radar noise.', date: '2026-12-15' }), E({ date: '2026-12-16' }), E({ id: 'week:2026-12-07', type: 'week', source: 'auto', date: '2026-12-13', title: 'Earlier week' })]);
  await run(); assert.match(prompts[0], /tuning the radar noise/); assert.doesNotMatch(prompts[0], /Earlier week/);
});

test('a summary with a number that is not in the entries is rejected, never saved', async () => {
  behave = () => ({ status: 200, body: reply({ ...GOOD, facts: ['Passed 910 tests.', 'Added touch controls.'] }) }); const r = await run(); assert.equal(r.code, 0); assert.equal(weeks().length, 0); assert.match(r.out, /numbers that are not in the entries: 910/);
});

test('the dates of the week itself may be mentioned', async () => {
  behave = () => ({ status: 200, body: reply({ title: 'Week of Dec 14 to Dec 20', facts: ['Built things on the 16th.', 'Fixed things on the 19th.'] }) }); await run(); assert.equal(weeks().length, 1);
});

test('markup is stripped and bad shapes are rejected', async () => {
  behave = () => ({ status: 200, body: reply({ title: 'Built `Skylane` **planner**', facts: ['Added [planner] <fast>.', 'Passed 91 tests.'] }) }); await run(); assert.equal(weeks()[0].title, 'Built Skylane planner'); assert.deepEqual(weeks()[0].facts, ['Added planner fast.', 'Passed 91 tests.']);
  save('2026-12', read('2026-12').filter((e) => e.type !== 'week')); for (const bad of [{ title: '', facts: ['a', 'b'] }, { title: 't', facts: ['only one'] }, { title: 't', facts: Array(7).fill('x') }, { title: 'x'.repeat(141), facts: ['a', 'b'] }]) { behave = () => ({ status: 200, body: reply(bad) }); await run(); assert.equal(weeks().length, 0, JSON.stringify(bad).slice(0, 40)); }
});

test('up to MAX_WEEKS summaries per run, oldest first, and a week is filed under the month of its Sunday', async () => {
  behave = () => ({ status: 200, body: reply({ title: 'A busy week', facts: ['Built things.', 'Fixed things.'] }) });
  save('2026-12', [E({ date: '2026-12-01' }), E({ date: '2026-12-02' }), E({ date: '2026-12-08' }), E({ date: '2026-12-09' }), E({ date: '2026-12-16' }), E({ date: '2026-12-17' })]);
  await run({ NOW: '2027-01-06T12:00:00Z', WEEKS_BACK: '4', MAX_WEEKS: '2' }); assert.deepEqual(weeks().map((w) => w.id), ['week:2026-12-07', 'week:2026-12-14']); assert.equal(prompts.length, 2);
  await run({ NOW: '2027-01-06T12:00:00Z', WEEKS_BACK: '5' }); assert.ok(weeks().some((w) => w.id === 'week:2026-11-30'));
});

test('a Gemini outage changes nothing; a bad or missing key turns the run red; DRY_RUN writes nothing', async () => {
  behave = () => ({ status: 503, body: {} }); let r = await run(); assert.equal(r.code, 0); assert.equal(weeks().length, 0);
  behave = () => ({ status: 403, body: {} }); r = await run(); assert.equal(r.code, 1);
  r = await run({ GEMINI_API_KEY: '' }); assert.equal(r.code, 1); behave = () => ({ status: 200, body: reply(GOOD) }); r = await run({ DRY_RUN: '1' }); assert.equal(r.code, 0); assert.equal(weeks().length, 0);
});

test('a summary can be edited like any entry and is shown as a weekly summary', () => {
  assert.ok(mf.TYPES.includes('week')); const w = mf.cleanEntry({ id: 'week:2026-12-14', date: '2026-12-20', type: 'week', title: 't', source: 'auto', created: NOW });
  assert.equal(w.source, 'auto'); assert.equal(mf.patchEntry(w, { title: 'Better' }, NOW).title, 'Better');
});
