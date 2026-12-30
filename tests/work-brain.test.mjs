// Run: node --test tests/work-brain.test.mjs   (mock GitHub and a fake Gemini; no network, no secrets)
// The work brain: decisions, blockers, lessons and to-dos pulled out of daily recaps and kept in their own file (your entries and
// your raw recap are never changed by it); the start-of-day brief; Ask reading only what is closest in meaning once the memory is big.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, repoRoot } from './support.mjs';

const require = createRequire(import.meta.url);
const mf = require('../api/_lib/memory-format.js');
const mk = require('../api/_lib/marks-format.js');
const bf = require('../api/_lib/brief-format.js');
const rc = require('../api/_lib/recall-format.js');
const sf = require('../api/_lib/search-format.js');
const vf = require('../api/_lib/vectors-format.js');
const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts/config.json'), 'utf8'));
const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'manual', created: '2026-12-01T00:00:00Z', repo: null, links: [], detail: '', facts: [], type: 'shipped', date: '2026-12-01', title: 'x', ...o });
const reply = (o) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] });
const RECAP = 'Switched Skylane to a grid because the pairwise check was too slow at 300 drones. The CI kept timing out, which blocked the merge. Learned that sorting first makes everything simpler. Still need to write the readme.';
const MARKS = { decisions: ['Switched Skylane to a grid because the pairwise check was too slow at 300 drones.'], blockers: ['CI kept timing out, which blocked the merge.'], lessons: ['Sorting first makes everything simpler.'], todos: ['Write the readme.'] };

describe('marks-format', () => {
  it('keeps the shape and limits, and refuses damaged marks', () => {
    const m = mk.clean({ decisions: ['a b'], todos: [{ text: 'x', done: false }] }); assert.deepEqual(m, { decisions: ['a b'], blockers: [], lessons: [], todos: [{ text: 'x', done: false }] });
    assert.throws(() => mk.clean({ lessons: Array(6).fill('x') }), mk.MarksError); assert.throws(() => mk.clean({ blockers: ['x'.repeat(201)] }), mk.MarksError);
    assert.throws(() => mk.clean({ todos: ['not an object'] }), mk.MarksError); assert.throws(() => mk.clean([]), mk.MarksError);
  });
  it('takes only what the recap supports: items with an invented number are dropped, markup is stripped, lists are capped', () => {
    const m = mk.fromModel({ decisions: ['Chose the grid.', 'Chose 500 drones <b>x</b>'], blockers: [], lessons: ['A'.repeat(300)], todos: ['Write the readme', 'to'] }, 'Chose the grid. 300 drones.');
    assert.deepEqual(m.decisions, ['Chose the grid.']); assert.equal(m.lessons[0].length, 200); assert.deepEqual(m.todos, [{ text: 'Write the readme', done: false }]);
    assert.equal(mk.fromModel({ decisions: Array(9).fill('Chose something plain.') }, 'x').decisions.length, 5); assert.deepEqual(mk.fromModel({}, 'x'), { decisions: [], blockers: [], lessons: [], todos: [] });
  });
  it('shows up in search text so Ask, search and the map can find it', () => {
    const p = sf.fromEntry({ ...E({ type: 'daily', title: 'Daily log', detail: 'Long day.' }), marks: mk.clean({ lessons: ['Always sort first'] }) }); assert.match(p.text, /Lessons: Always sort first\./);
  });
  it('lives in its own file keyed by entry, goes stale when the recap changes, and a damaged file is refused', () => {
    const e = E({ id: 'dd1', type: 'daily', title: 'Daily log', detail: RECAP }), items = new Map([['dd1', { h: mk.hashOf(RECAP), marks: mk.fromModel(MARKS, RECAP) }]]);
    const back = mk.parseFile(mk.serializeFile(items)); assert.deepEqual(back.get('dd1'), items.get('dd1'));
    assert.deepEqual(mk.attach([e], back)[0].marks.lessons, MARKS.lessons); assert.equal(mk.attach([{ ...e, detail: `${RECAP} Changed.` }], back)[0].marks, undefined);
    assert.deepEqual(mk.missing([e, { ...e, id: 'dd2' }, { ...e, id: 'dd3', source: 'github' }, { ...e, id: 'dd4', detail: 'Short.' }], back).map((x) => x.id), ['dd2']);
    assert.throws(() => mk.parseFile('{broken'), mk.MarksError); assert.throws(() => mk.parseFile('{"items":{"dd1":{"h":5}}}'), mk.MarksError); assert.ok(!('marks' in mf.cleanEntry({ ...e, marks: MARKS })), 'entries never carry marks');
  });
});

describe('brief-format', () => {
  const day = (date, { marks, ...o }) => ({ ...E({ date, ...o }), ...(marks ? { marks } : {}), month: date.slice(0, 7), sha: 'a'.repeat(40) }); // marks come from their own file, so they are attached here
  it('gives the last day logged, open to-dos, blockers and where you left off per project', () => {
    const b = bf.build([
      day('2026-12-10', { type: 'daily', title: 'Daily log', marks: mk.clean({ todos: [{ text: 'Old one', done: false }, { text: 'Done one', done: true }], blockers: ['Waiting on review'] }) }),
      day('2026-12-14', { title: 'Shipped the grid', repo: 'KayzR1/skylane' }), day('2026-12-14', { title: 'Fixed text', type: 'fixed', repo: 'KayzR1/frank' }), day('2026-12-13', { title: 'Older skylane', repo: 'KayzR1/skylane' }),
      day('2026-12-15', { title: 'Today thing' }), day('2026-11-01', { title: 'Too old', repo: 'KayzR1/ancient' }), { ...day('2026-12-14', { title: 'Hidden' }), deleted: true }, day('2026-12-14', { type: 'week', title: 'A week', source: 'auto' }),
    ], '2026-12-15');
    assert.equal(b.day, '2026-12-14'); assert.deepEqual(b.yesterday.map((x) => x.title).sort(), ['Fixed text', 'Shipped the grid']);
    assert.equal(bf.build([day('2026-12-14', { type: 'daily', title: 'Daily log', detail: 'x'.repeat(200) })], '2026-12-15').yesterday[0].title.length, 90, 'a daily recap shows the start of what you wrote');
    assert.deepEqual(b.open.map((x) => x.text), ['Old one']); assert.equal(b.open[0].i, 0); assert.equal(b.open[0].month, '2026-12'); assert.deepEqual(b.blocked.map((x) => x.text), ['Waiting on review']);
    assert.deepEqual(b.left.map((x) => `${x.repo}:${x.title}`).sort(), ['frank:Fixed text', 'skylane:Shipped the grid']);
  });
  it('is empty when there is nothing, and forgets to-dos older than two weeks', () => {
    assert.deepEqual(bf.build([], '2026-12-15'), { day: null, yesterday: [], open: [], blocked: [], left: [] });
    assert.deepEqual(bf.build([day('2026-11-20', { type: 'daily', title: 'Daily log', marks: mk.clean({ todos: [{ text: 'stale', done: false }] }) })], '2026-12-15').open, []);
  });
});

describe('recall-format', () => {
  const piece = (i, o) => ({ kind: 'entry', id: `e${String(i).padStart(3, '0')}`, title: `Piece ${i}`, text: 't', date: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, ...o });
  const vec = (hot) => vf.unpack(vf.pack(Array.from({ length: 16 }, (_, k) => (k === hot ? 1 : 0.01))));
  it('reads a small memory whole, and a big one narrowed to what matches, the newest and the unembedded', () => {
    const small = Array.from({ length: 10 }, (_, i) => piece(i)); assert.equal(rc.pick(small, { dims: 16, items: new Map() }, Array(16).fill(1)).length, 10);
    const big = Array.from({ length: 90 }, (_, i) => piece(i, { date: i === 3 ? '2026-01-01' : `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` }));
    const items = new Map(big.slice(0, 89).map((p, i) => [`e:${p.id}`, { h: 'x', u: vec(i === 3 ? 0 : 1 + (i % 15)) }])); // piece 89 has no vector yet
    const q = Array.from({ length: 16 }, (_, k) => (k === 0 ? 1 : 0.01)), got = rc.pick(big, { dims: 16, items }, q);
    assert.ok(got.some((p) => p.id === 'e003'), 'the matching old piece is read'); assert.ok(got.some((p) => p.id === 'e089'), 'a piece with no vector yet is read'); assert.ok(got.length <= rc.LIMITS.top + rc.LIMITS.recent + rc.LIMITS.unknown); assert.ok(got.length < 90);
    assert.equal(rc.pick(big, null, q).length, 90); assert.equal(rc.pick(big, { dims: 16, items }, null).length, 90);
  });
});

describe('the endpoints', () => {
  let mock, site, jar, gem, calls, behave;
  const zero = () => new Array(cfg.embeddingDims).fill(0);
  const one = (hot) => { const v = zero(); v[hot] = 1; return v; };
  before(async () => {
    mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 });
    gem = await new Promise((done) => { const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const body = JSON.parse(b); calls.push({ url: q.url, body }); const x = behave(q.url, body); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
    process.env.GEMINI_API_BASE = `http://127.0.0.1:${gem.address().port}`; process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_TIMEOUT_MS = '1500';
  });
  after(async () => { await site.close(); await mock.close(); gem.closeAllConnections(); gem.close(); delete process.env.GEMINI_API_BASE; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_TIMEOUT_MS; });
  beforeEach(async () => {
    calls = []; behave = () => ({ status: 200, body: reply(MARKS) });
    for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar;
  });
  const today = require('../api/_lib/localday.js').dayIn(require('../scripts/config.json').timezone), month = today.slice(0, 7);
  const save = async (detail = RECAP, type = 'daily') => { const r = await api(site, jar, '/api/memory', { action: 'add', entry: { type, date: today, detail, ...(type === 'daily' ? {} : { title: 'Won a thing' }) } }); return { status: r.status, body: await r.json() }; };

  const read = (name) => mock.files.drafts.get(name);
  it('keeps your recap word for word, saves the entry untouched, and puts decisions, blockers, lessons and to-dos in their own file', async () => {
    const typed = '  Switched Skylane to a grid  because the pairwise check was too slow at 300 drones.\r\nThe CI kept timing out, which blocked the merge.\n\n\nLearned that sorting first makes everything simpler. Still need to write the readme.  ';
    const r = await save(typed); assert.equal(r.status, 200);
    assert.deepEqual(r.body.entry.marks.decisions, MARKS.decisions); assert.deepEqual(r.body.entry.marks.todos, [{ text: 'Write the readme.', done: false }]);
    const raw = read(`memory/raw/${month}.md`); assert.ok(raw.includes(typed.replace(/\r\n?/g, '\n')), 'the raw file has the text exactly as typed'); assert.match(raw, new RegExp(`--- \\S+ · ${today} · ${r.body.entry.id}`));
    const entry = mf.parseMonth(read(`memory/${month}.json`))[0]; assert.equal(entry.id, r.body.entry.id); assert.ok(!('marks' in entry)); assert.ok(!read(`memory/${month}.json`).includes('Write the readme'), 'the entry file holds none of the extracted items');
    const stored = mk.parseFile(read(`memory/marks/${month}.json`)).get(entry.id); assert.equal(stored.h, mk.hashOf(entry.detail)); assert.deepEqual(stored.marks.lessons, MARKS.lessons);
    assert.equal(calls.length, 1); assert.match(calls[0].body.contents[0].parts[0].text, /Switched Skylane to a grid/);
  });
  it('the raw file only grows: later saves are added, and editing or deleting an entry never touches it', async () => {
    const one = await save(RECAP), two = await save(`${RECAP} Second.`);
    const before = read(`memory/raw/${month}.md`); assert.ok(before.includes(RECAP) && before.includes('Second.'));
    const g = await (await api(site, jar, '/api/memory')).json();
    let r = await api(site, jar, '/api/memory', { action: 'edit', month, sha: g.sha, id: one.body.entry.id, patch: { detail: 'Rewritten completely, so the old words are gone from the entry.' } }); assert.equal(r.status, 200); const e2 = await r.json();
    r = await api(site, jar, '/api/memory', { action: 'delete', month, sha: e2.sha, id: two.body.entry.id }); assert.equal(r.status, 200);
    assert.equal(read(`memory/raw/${month}.md`), before); assert.ok(before.includes(RECAP));
  });
  it('marks follow the recap: an edited recap shows none until it is read again, and the Log lists them with each entry', async () => {
    const saved = await save(); const g1 = await (await api(site, jar, '/api/memory')).json(); assert.deepEqual(g1.entries[0].marks.blockers, MARKS.blockers);
    await api(site, jar, '/api/memory', { action: 'edit', month, sha: g1.sha, id: saved.body.entry.id, patch: { detail: `${RECAP} And more.` } });
    const g2 = await (await api(site, jar, '/api/memory')).json(); assert.equal(g2.entries[0].marks, null);
  });
  it('still saves the recap when Gemini is down or answers badly, and does not read other kinds of entry or very short recaps', async () => {
    behave = () => ({ status: 503, body: {} }); let r = await save(); assert.equal(r.status, 200); assert.equal(r.body.entry.marks, null); assert.equal(mf.parseMonth(read(`memory/${month}.json`))[0].detail, RECAP); assert.ok(read(`memory/raw/${month}.md`).includes(RECAP)); assert.equal(read(`memory/marks/${month}.json`), undefined);
    behave = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'nonsense' }] } }] } }); r = await save(); assert.equal(r.status, 200); assert.equal(r.body.entry.marks, null);
    calls.length = 0; behave = () => ({ status: 200, body: reply(MARKS) }); await save('Short.'); await save('', 'win'); assert.equal(calls.length, 0); assert.ok(!(read(`memory/raw/${month}.md`) || '').includes('Won a thing'), 'only recaps go to the raw file');
  });
  it('the brief is owner only, read only, and ticking a to-do off finishes it in the marks file', async () => {
    const d1 = E({ id: 'dd1', type: 'daily', title: 'Daily log', date: '2000-01-01', detail: RECAP }), d2 = E({ id: 'dd2', type: 'daily', title: 'Daily log', date: today, detail: RECAP });
    mock.put('drafts', `memory/${month}.json`, mf.serializeMonth([d1, d2]));
    mock.put('drafts', `memory/marks/${month}.json`, mk.serializeFile(new Map([['dd1', { h: mk.hashOf(RECAP), marks: mk.clean({ todos: [{ text: 'Write the readme', done: false }] }) }], ['dd2', { h: mk.hashOf(RECAP), marks: mk.clean({ blockers: ['Waiting on CI'], todos: [{ text: 'Write the readme', done: false }] }) }]])));
    assert.equal((await fetch(`${site.url}/api/memory?brief=1`)).status, 401);
    let b = await (await api(site, jar, '/api/memory?brief=1')).json(); assert.deepEqual(b.open.map((x) => x.text), ['Write the readme']); assert.equal(mock.writes().length, 0); assert.equal(b.limits.detail, mf.LIMITS.detail, 'Today limits its log box the same way the Log tab does');
    const it = b.open[0], entriesBefore = read(`memory/${month}.json`);
    let r = await api(site, jar, '/api/memory', { action: 'mark', month: it.month, sha: 'f'.repeat(40), id: it.id, index: it.i, done: true }); assert.equal(r.status, 409);
    r = await api(site, jar, '/api/memory', { action: 'mark', month: it.month, sha: it.sha, id: it.id, index: 5, done: true }); assert.equal(r.status, 404);
    r = await api(site, jar, '/api/memory', { action: 'mark', month: it.month, sha: it.sha, id: it.id, index: it.i, done: true }); assert.equal(r.status, 200);
    b = await (await api(site, jar, '/api/memory?brief=1')).json(); assert.deepEqual(b.open, []); assert.equal(read(`memory/${month}.json`), entriesBefore, 'the entries are not touched by ticking a to-do');
    assert.equal(mk.parseFile(read(`memory/marks/${month}.json`)).get('dd2').marks.todos[0].done, true);
    mock.put('drafts', `memory/marks/${month}.json`, '{broken'); b = await (await api(site, jar, '/api/memory?brief=1')).json(); assert.deepEqual(b.open, []);
  });
  it('the brief counts days where you are: a log from your today is not "yesterday" even when it is already tomorrow on the server', async () => {
    mock.put('drafts', `memory/${month}.json`, mf.serializeMonth([E({ id: 'dd1', type: 'daily', title: 'Daily log', date: today, detail: RECAP })]));
    const next = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10), far = new Date(Date.parse(today) + 5 * 86400000).toISOString().slice(0, 10);
    const day = async (q) => (await (await api(site, jar, `/api/memory?brief=1${q}`)).json()).day;
    assert.equal(await day(`&today=${today}`), null, 'your own today is never in the brief');
    assert.equal(await day(`&today=${next}`), today, 'your tomorrow makes it the day before');
    assert.equal(await day(`&today=${far}`), null, 'a date far from the server\'s is ignored; the server\'s date is used'); assert.equal(await day('&today=nonsense'), null); assert.equal(await day(''), null);
  });
  it('Ask reads only the pieces closest in meaning once the memory is big, and reads everything otherwise', async () => {
    const list = [E({ id: 'old1', title: 'Radar noise filtering', date: '2026-01-05', facts: ['Kalman filter tuned'] }), ...Array.from({ length: 80 }, (_, i) => E({ id: `n${String(i).padStart(2, '0')}`, title: `Unrelated thing ${i}`, date: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` }))];
    mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth(list.slice(1))); mock.put('drafts', 'memory/2026-01.json', mf.serializeMonth(list.slice(0, 1)));
    const items = new Map(list.map((e, i) => { const d = vf.describe(sf.fromEntry(e)); return [d.key, { h: d.h, b64: vf.pack(one(i === 0 ? 0 : 1 + (i % 100))) }]; }));
    mock.put('drafts', 'memory/vectors.json', vf.serialize({ model: cfg.embeddingModel, dims: cfg.embeddingDims, items }));
    behave = (url, body) => (url.includes('batchEmbedContents') ? { status: 200, body: { embeddings: body.requests.map(() => ({ values: one(0) })) } } : { status: 200, body: reply({ answer: 'You tuned a Kalman filter [1].', sources: [1] }) });
    let r = await (await api(site, jar, '/api/ask', { question: 'what did I do about radar noise?' })).json(); const prompt = calls.find((c) => c.url.includes('generateContent')).body.contents[0].parts[0].text;
    assert.match(prompt, /Radar noise filtering/); assert.ok((prompt.match(/^\[\d+\]/gm) || []).length < 50, 'only the closest pieces are sent'); assert.ok(r.sources.length >= 1);
    // a small memory is read whole, with no meaning lookup at all
    for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth(list.slice(1, 6))); calls.length = 0;
    await api(site, jar, '/api/ask', { question: 'anything at all?' }); assert.equal(calls.filter((c) => c.url.includes('batchEmbed')).length, 0); const small = calls.find((c) => c.url.includes('generateContent')).body.contents[0].parts[0].text; assert.ok(list.slice(1, 6).every((e) => small.includes(e.title)), 'every entry of a small memory is read');
  });
  it('Ask falls back to reading everything when the meaning model is down', async () => {
    mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth(Array.from({ length: 70 }, (_, i) => E({ id: `n${String(i).padStart(2, '0')}`, title: `Thing ${i}`, date: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` }))));
    mock.put('drafts', 'memory/vectors.json', vf.serialize({ model: cfg.embeddingModel, dims: cfg.embeddingDims, items: new Map([['e:n00', { h: 'x', b64: vf.pack(one(1)) }]]) }));
    behave = (url) => (url.includes('batchEmbedContents') ? { status: 503, body: {} } : { status: 200, body: reply({ answer: 'Fine [1].', sources: [1] }) });
    const r = await api(site, jar, '/api/ask', { question: 'what happened?' }); assert.equal(r.status, 200); const full = calls.find((c) => c.url.includes('generateContent')).body.contents[0].parts[0].text; assert.equal((full.match(/Thing \d+/g) || []).length, 70, 'all 70 entries are read');
  });
});

describe('scripts/memory/marks.mjs', () => {
  let tmp, gem, calls, behave;
  beforeEach(async () => {
    calls = []; behave = () => ({ status: 200, body: reply(MARKS) });
    gem = await new Promise((done) => { const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { calls.push(JSON.parse(b)); const x = behave(); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marks-')); fs.mkdirSync(path.join(tmp, 'memory'));
  });
  const write = (list) => fs.writeFileSync(path.join(tmp, 'memory', '2026-12.json'), mf.serializeMonth(list));
  const marksFile = () => path.join(tmp, 'memory', 'marks', '2026-12.json');
  const run = (extra = {}) => new Promise((done) => execFile(process.execPath, [path.join(repoRoot, 'scripts/memory/marks.mjs')], { env: { ...process.env, GEMINI_API_KEY: 'k', MEMORY_DIR: path.join(tmp, 'memory'), GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0', ...extra } }, (e, out, err) => done({ code: e ? e.code : 0, out: out + err })));
  const cleanup = () => { gem.closeAllConnections(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); };
  it('reads only your own recaps whose current text has no marks yet, writes them to the marks file and leaves entries alone', async () => {
    const list = [E({ id: 'dd1', type: 'daily', title: 'Daily log', detail: RECAP }), E({ id: 'dd2', type: 'daily', title: 'Daily log', detail: RECAP }), E({ id: 'dd3', type: 'daily', title: 'Daily log', detail: 'Short.' }), E({ id: 'gg1', type: 'shipped', source: 'github', detail: RECAP }), E({ id: 'dd4', type: 'daily', title: 'Daily log', detail: RECAP, deleted: true }), E({ id: 'dd5', type: 'daily', title: 'Daily log', detail: `${RECAP} Edited later.` })];
    write(list); fs.mkdirSync(path.join(tmp, 'memory', 'marks')); const keep = { h: mk.hashOf(RECAP), marks: mk.clean({}) };
    fs.writeFileSync(marksFile(), mk.serializeFile(new Map([['dd2', keep], ['dd5', { h: mk.hashOf(RECAP), marks: mk.clean({ lessons: ['old'] }) }]]))); // d5's marks were read from the text before it was edited
    const before = fs.readFileSync(path.join(tmp, 'memory', '2026-12.json'), 'utf8'); const r = await run(); assert.equal(r.code, 0, r.out);
    const got = mk.parseFile(fs.readFileSync(marksFile(), 'utf8')); assert.deepEqual([...got.keys()].sort(), ['dd1', 'dd2', 'dd5']); assert.deepEqual(got.get('dd1').marks.lessons, MARKS.lessons); assert.deepEqual(got.get('dd2'), keep); assert.equal(got.get('dd5').h, mk.hashOf(`${RECAP} Edited later.`));
    assert.equal(calls.length, 2); assert.equal(fs.readFileSync(path.join(tmp, 'memory', '2026-12.json'), 'utf8'), before); cleanup();
  });
  it('tries again next time when Gemini gives nothing usable, stops at a refused key, and skips a damaged marks file', async () => {
    write([E({ id: 'dd1', type: 'daily', title: 'Daily log', detail: RECAP })]); behave = () => ({ status: 503, body: {} });
    let r = await run(); assert.equal(r.code, 0, r.out); assert.match(r.out, /::warning::/); assert.ok(!fs.existsSync(marksFile()));
    behave = () => ({ status: 403, body: {} }); r = await run(); assert.notEqual(r.code, 0);
    fs.mkdirSync(path.join(tmp, 'memory', 'marks')); fs.writeFileSync(marksFile(), '{broken'); behave = () => ({ status: 200, body: reply(MARKS) }); calls.length = 0; r = await run(); assert.equal(r.code, 0, r.out); assert.equal(calls.length, 0); assert.equal(fs.readFileSync(marksFile(), 'utf8'), '{broken'); cleanup();
  });
});
