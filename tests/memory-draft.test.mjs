// Run: node --test tests/memory-draft.test.mjs   (fake Gemini on localhost; no network, no key)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './support.mjs';
import { FORMATS, HOOKS, BANNED, formatFor } from '../scripts/memory/voice.mjs';

const require = createRequire(import.meta.url);
const cf = require('../api/_lib/candidates-format.js');
const script = path.join(repoRoot, 'scripts', 'memory', 'draft.mjs');
const NOW = '2026-12-20T12:00:00Z';
const entry = { id: 'pr:KayzR1/skylane#2', date: '2026-12-16', type: 'shipped', repo: 'KayzR1/skylane', title: 'Added a priority-weighted ORCA planner', facts: ['Passed 91 tests, including a 20-aircraft circle swap with zero loss of separation'], links: ['https://github.com/KayzR1/skylane/pull/2'] };
const C = (o = {}) => cf.cleanCandidate({ id: 'cand-2026-12-10-ab12', status: 'answered', created: '2026-12-10T12:00:00Z', updated: '2026-12-10T12:00:00Z', title: 'A planner for decentralized drones', why: ['A number'], question: 'What was the trickiest edge case?', answer: 'Telling a sensing miss from a planning failure. Half my bugs were the sim lying to me.', score: 8, entries: [entry], ...o });
const BODY = 'Twenty aircraft swapping places on a circle, and zero loss of separation across 91 tests.\n\nThat was the goal for the Skylane planner, and it took longer than I planned. Every aircraft decides for itself, with no controller telling it what to do. I added priority rules so medical and inspection drones get the right of way.\n\nThe hard part was not the planner. It was telling a sensing miss from a planning failure. Half my bugs were the sim lying to me, not the planner being wrong.\n\nSo I added failure attribution: every loss of separation is labeled as a sensing miss, a belief error or a planning failure. Now when a test fails I know where to look.\n\nNext I want to see how it holds up when the radar gets much noisier.';
const reply = (o) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] });
const GOOD = (text = BODY, hook = 'number') => reply({ text, hook });

let gem, tmp, prompts, behave;
const listen = (fn) => new Promise((done) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => done(s)); });
beforeEach(async () => {
  prompts = []; behave = () => ({ status: 200, body: GOOD() });
  gem = await listen((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { prompts.push(JSON.parse(b).contents[0].parts[0].text); const x = behave(prompts.length); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-')); fs.mkdirSync(path.join(tmp, 'memory')); fs.mkdirSync(path.join(tmp, 'code', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'code', 'home.json'), JSON.stringify({ paragraphs: ['I build agents, drones and software that works on its own.'] }));
  fs.writeFileSync(path.join(tmp, 'code', 'projects.json'), JSON.stringify({ known: [], projects: [{ slug: 'skylane', repo: 'KayzR1/skylane', website: 'Drone traffic with no air traffic controller.', live: 'https://kayzr1.github.io/skylane/' }, { slug: 'secret', repo: 'KayzR1/secret', hidden: true, website: 'Hidden project blurb.', live: 'https://secret.example/' }] }));
  fs.writeFileSync(path.join(tmp, 'code', 'notes', '2026-11-01-a.md'), '---\ntitle: A note\n---\n\nI like small, plain sentences about hard problems.\n');
  save([C()]);
});
afterEach(() => { gem.closeAllConnections(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const save = (list) => fs.writeFileSync(path.join(tmp, 'memory', 'candidates.json'), cf.serializeCandidates(list));
const cands = () => cf.parseCandidates(fs.readFileSync(path.join(tmp, 'memory', 'candidates.json'), 'utf8'));
const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], { env: { ...process.env, GEMINI_API_KEY: 'k', MEMORY_DIR: path.join(tmp, 'memory'), CODE: path.join(tmp, 'code'), NOW, GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra } }, (err, o, e) => done({ code: err ? err.code : 0, out: o + e })));

test('an answered story gets a draft: saved, marked drafted, with the first comment built from your links', async () => {
  const r = await run(); assert.equal(r.code, 0, r.out); const [c] = cands();
  assert.equal(c.status, 'drafted'); assert.equal(c.draft.text, BODY); assert.equal(c.draft.format, 'project'); assert.equal(c.draft.created, '2026-12-20T12:00:00.000Z'); assert.ok(!c.draft.edited);
  assert.equal(c.draft.comment, 'Try it live: https://kayzr1.github.io/skylane/\nCode: https://github.com/KayzR1/skylane'); assert.equal(c.answer, 'Telling a sensing miss from a planning failure. Half my bugs were the sim lying to me.');
});

test('the prompt carries the story, your answer, your site voice and the shape, and offers only true hooks', async () => {
  await run(); const p = prompts[0];
  assert.match(p, /Added a priority-weighted ORCA planner/); assert.match(p, /Half my bugs were the sim lying to me/); assert.match(p, /I build agents, drones and software that works on its own\./); assert.match(p, /Drone traffic with no air traffic controller/); assert.match(p, /small, plain sentences/);
  assert.doesNotMatch(p, /Hidden project blurb/); assert.match(p, /Project demo/); assert.match(p, /Use ONLY the material and the answer/); assert.match(p, /Never open with a claim you then take back|Never open with a claim/);
  for (const k of Object.keys(HOOKS)) assert.match(p, new RegExp(`- ${k}:`)); assert.ok(!Object.keys(HOOKS).includes('fakeout'));
});

test('only answered stories without a draft are drafted, at most MAX_DRAFTS per run', async () => {
  save([C(), C({ id: 'cand-2026-12-11-b2', status: 'new', answer: '' }), C({ id: 'cand-2026-12-12-c3', status: 'skipped' }), C({ id: 'cand-2026-12-13-d4', status: 'drafted', draft: { text: 'Already written.', comment: '', format: 'project', created: NOW } }), C({ id: 'cand-2026-12-14-e5' }), C({ id: 'cand-2026-12-15-f6' })]);
  await run({ MAX_DRAFTS: '2' }); const by = Object.fromEntries(cands().map((c) => [c.id, c])); assert.equal(prompts.length, 2);
  assert.equal(by['cand-2026-12-10-ab12'].status, 'drafted'); assert.equal(by['cand-2026-12-14-e5'].status, 'drafted'); assert.equal(by['cand-2026-12-15-f6'].status, 'answered');
  assert.equal(by['cand-2026-12-11-b2'].status, 'new'); assert.equal(by['cand-2026-12-12-c3'].status, 'skipped'); assert.equal(by['cand-2026-12-13-d4'].draft.text, 'Already written.');
});

test('a draft with a number that is not in the material is rejected, never saved', async () => {
  behave = () => ({ status: 200, body: GOOD(BODY.replace('91 tests', '910 tests')) }); const r = await run(); assert.equal(r.code, 0); assert.equal(cands()[0].status, 'answered'); assert.match(r.out, /numbers that are not in the material: 910/);
  behave = () => ({ status: 200, body: GOOD(BODY.replace('Twenty aircraft', '37 aircraft')) }); await run(); assert.equal(cands()[0].status, 'answered');
});

test('numbers from your answer count as material, and written-out numbers are fine', async () => {
  save([C({ answer: 'It took me 3 weekends and about 12 coffees.' })]); behave = () => ({ status: 200, body: GOOD(BODY.replace('took longer than I planned', 'took 3 weekends and about 12 coffees')) }); await run(); assert.equal(cands()[0].status, 'drafted');
});

test('links, hashtags, hype words, a closing question, markup and odd lengths are rejected', async () => {
  const bads = [BODY + ' See https://example.com', BODY + ' github.com/KayzR1/skylane', BODY + '\n\n#drones', BODY.replace('Next I want', 'I am thrilled. Next I want'), BODY.replace('Next I want to see how it holds up when the radar gets much noisier.', 'What would you do?'), 'Too short.', BODY + ' '.repeat(5) + 'x'.repeat(1900)];
  for (const b of bads) { behave = () => ({ status: 200, body: GOOD(b) }); await run(); assert.equal(cands()[0].status, 'answered', b.slice(-40)); }
  behave = () => ({ status: 200, body: GOOD(BODY.replace('Skylane planner', '`Skylane` **planner**')) }); await run(); assert.ok(!/[`*]/.test(cands()[0].draft.text)); // markup is stripped, the words stay
});

test('a draft over 1300 characters or with a pile of numbers is rejected; the prompt asks for a short one that leads with the surprise', async () => {
  await run(); assert.match(prompts[0], /700 to 1000 characters/); assert.match(prompts[0], /most surprising/); assert.match(prompts[0], /at most five numbers/);
  save([C({ answer: 'It took 1 2 3 4 5 6 7 8 9 tries and 10 weekends.' })]);
  behave = () => ({ status: 200, body: GOOD(`${BODY}\n\n${'It went like this: '}${'1 2 3 4 5 6 7 8 9'}.`) }); await run(); assert.equal(cands()[0].status, 'answered');
  save([C()]); behave = () => ({ status: 200, body: GOOD(`${BODY}\n\n${'Filler sentence for length. '.repeat(30)}`) }); await run(); assert.equal(cands()[0].status, 'answered');
});

test('a hook that is not on the list is rejected', async () => {
  behave = () => ({ status: 200, body: GOOD(BODY, 'fakeout') }); await run(); assert.equal(cands()[0].status, 'answered');
});

test('a Gemini outage changes nothing; a bad or missing key turns the run red', async () => {
  behave = () => ({ status: 503, body: {} }); let r = await run(); assert.equal(r.code, 0); assert.equal(cands()[0].status, 'answered');
  behave = () => ({ status: 403, body: {} }); r = await run(); assert.equal(r.code, 1);
  r = await run({ GEMINI_API_KEY: '' }); assert.equal(r.code, 1); assert.match(r.out, /GEMINI_API_KEY is not set/);
});

test('nothing to do, no site text, and DRY_RUN', async () => {
  save([C({ status: 'new', answer: '' })]); let r = await run(); assert.match(r.out, /Nothing to do/); assert.equal(prompts.length, 0);
  save([C()]); r = await run({ DRY_RUN: '1' }); assert.equal(r.code, 0); assert.match(r.out, /Twenty aircraft swapping places/); assert.equal(cands()[0].status, 'answered');
  fs.rmSync(path.join(tmp, 'code', 'home.json')); fs.rmSync(path.join(tmp, 'code', 'projects.json')); fs.rmSync(path.join(tmp, 'code', 'notes'), { recursive: true }); r = await run(); assert.equal(r.code, 1); assert.match(r.out, /no site text/);
});

test('the shape follows the kind of work, and the voice rules ban the usual LinkedIn filler', () => {
  const e = (type) => ({ type });
  assert.equal(formatFor([e('shipped'), e('learned')]), 'project'); assert.equal(formatFor([e('hackathon'), e('shipped')]), 'hackathon'); assert.equal(formatFor([e('win')]), 'result'); assert.equal(formatFor([e('competition'), e('shipped')]), 'result'); assert.equal(formatFor([e('fixed')]), 'lesson'); assert.equal(formatFor([e('daily')]), 'project');
  assert.deepEqual(Object.keys(FORMATS), cf.FORMATS);
  for (const w of ["I'm thrilled", 'a game-changer', 'excited to announce', 'my journey', 'leveraging', 'Thoughts?']) assert.match(w, BANNED, w);
  assert.doesNotMatch('The planner handles 20 aircraft.', BANNED);
});

test('your profile and earlier LinkedIn posts reach the draft prompt as context, and nothing is added when there are none', async () => {
  const li = require('../api/_lib/linkedin-format.js');
  await run(); assert.doesNotMatch(prompts[0], /EARLIER LINKEDIN POSTS/); assert.doesNotMatch(prompts[0], /LINKEDIN PROFILE/);
  save([C()]); prompts.length = 0; fs.writeFileSync(path.join(tmp, 'memory', 'linkedin.json'), li.serialize({ profile: 'Student building drone software.', posts: [{ date: '2026-11-02', text: 'My first post about the grid.', note: '' }] }));
  await run(); assert.match(prompts[0], /EARLIER LINKEDIN POSTS/); assert.match(prompts[0], /2026-11-02: My first post about the grid\./); assert.match(prompts[0], /LINKEDIN PROFILE[^\n]*\n"""\nStudent building drone software\./);
});
