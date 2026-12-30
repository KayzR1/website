// Run: node --test tests/search.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { startMock, startSite, signIn, api } from './support.mjs';

const require = createRequire(import.meta.url);
const mf = require('../api/_lib/memory-format.js');
const sf = require('../api/_lib/search-format.js');
const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'manual', created: '2026-12-01T00:00:00Z', repo: null, links: [], detail: '', facts: [], type: 'shipped', date: '2026-12-01', title: 'x', ...o });
let mock, site, jar;
const find = async (q, extra) => { const r = await api(site, jar, `/api/search?q=${encodeURIComponent(q)}`, undefined, extra); return { status: r.status, body: await r.json() }; };
const seedMonth = (m, list) => mock.put('drafts', `memory/${m}.json`, mf.serializeMonth(list));

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('finding things', () => {
  it('searches entries from every month, notes and project descriptions, and reads only', async () => {
    seedMonth('2026-12', [E({ title: 'Grid collision check in Skylane', facts: ['300 drones'], date: '2026-12-08' }), E({ title: 'Unrelated', facts: ['a thing'] })]);
    seedMonth('2026-09', [E({ title: 'Won a hackathon prize', type: 'win', detail: 'The drone idea won at the hackathon in Raleigh.', date: '2026-09-14' })]);
    const r = await find('drone'); assert.equal(r.status, 200);
    const kinds = r.body.results.map((x) => `${x.kind}:${x.title}`);
    assert.ok(kinds.includes('entry:Grid collision check in Skylane')); assert.ok(kinds.includes('entry:Won a hackathon prize')); assert.ok(kinds.some((k) => k.startsWith('note:'))); assert.ok(kinds.some((k) => k === 'project:Skylane')); assert.ok(!kinds.includes('entry:Unrelated'));
    assert.equal(mock.writes().length, 0);
  });
  it('ranks pieces with every word first, title matches above the text, and shows where the words are', async () => {
    seedMonth('2026-12', [E({ title: 'Plain title', detail: 'I spent the weekend debugging the planner and the grid together.' }), E({ title: 'Grid planner rewrite', facts: ['faster'] })]);
    const r = await find('grid planner'); assert.equal(r.body.results[0].title, 'Grid planner rewrite'); assert.match(r.body.results.find((x) => x.title === 'Plain title').snippet, /debugging the planner and the grid/);
    const part = (await find('grid zebra')).body.results; assert.ok(part.length && part.every((x) => /grid/i.test(x.title + x.snippet)), 'with a word nobody has, the ones with the other words still show');
    assert.equal((await find('zebra giraffe')).body.results.length, 0);
  });
  it('is case-insensitive, ignores filler words and never shows deleted entries', async () => {
    seedMonth('2026-12', [E({ title: 'Kept Heelsville demo' }), E({ title: 'Heelsville secret', deleted: true })]);
    const r = await find('what did I do with HEELSVILLE'); assert.deepEqual(r.body.results.filter((x) => x.kind === 'entry').map((x) => x.title), ['Kept Heelsville demo']);
  });
  it('does not show hidden projects', async () => {
    const f = JSON.parse(mock.files.site.get('projects.json')); f.projects.push({ slug: 'pallas', name: 'Pallas', repo: 'KayzR1/pallas', hidden: true, website: 'quietword', readme: '' }); mock.put('site', 'projects.json', JSON.stringify(f));
    assert.equal((await find('quietword')).body.results.length, 0);
  });
  it('skips a broken month instead of failing the search', async () => {
    mock.put('drafts', 'memory/2026-11.json', '{nope'); seedMonth('2026-12', [E({ title: 'Still found' })]); assert.deepEqual((await find('found')).body.results.map((x) => x.title), ['Still found']);
  });
  it('works with an empty memory', async () => { const r = await find('drone'); assert.equal(r.status, 200); assert.ok(r.body.results.every((x) => x.kind !== 'entry')); });
});

describe('better than exact words', () => {
  it('forgives a typo and a half-typed word', async () => {
    seedMonth('2026-12', [E({ title: 'Replaced the collision check with a grid' }), E({ title: 'Unrelated gardening' })]);
    assert.ok((await find('colision')).body.results.some((x) => /collision/.test(x.title)), 'a missing letter');
    assert.ok((await find('collis')).body.results.some((x) => /collision/.test(x.title)), 'half a word');
    assert.ok(!(await find('colision')).body.results.some((x) => /gardening/.test(x.title)));
  });
  it('says whether a hit matched the words, the meaning, or both', async () => {
    seedMonth('2026-12', [E({ title: 'Grid collision check' })]); const r = (await find('collision')).body.results.find((x) => x.kind === 'entry'); assert.equal(r.match, 'words');
  });
});

describe('narrowing', () => {
  it('searches only one kind of thing, or only what is dated within the period', async () => {
    const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
    seedMonth('2026-12', [E({ title: 'Skylane grid today', date: day(2) }), E({ title: 'Skylane grid long ago', date: day(200) })]);
    const get = async (q) => (await api(site, jar, `/api/search?q=${q}`)).json();
    assert.deepEqual((await get('skylane&kind=entry')).results.map((x) => x.kind), ['entry', 'entry']); assert.ok((await get('skylane&kind=project')).results.every((x) => x.kind === 'project') && (await get('skylane&kind=project')).results.length);
    assert.deepEqual((await get('skylane&days=30&kind=entry')).results.map((x) => x.title), ['Skylane grid today']); assert.deepEqual((await get('skylane&days=365&kind=entry')).results.length, 2);
    for (const bad of ['kind=x', 'days=7', 'kind=entry%27']) assert.equal((await api(site, jar, `/api/search?q=skylane&${bad}`)).status, 400);
  });
});

describe('finding by meaning', () => {
  const { embeddingDims } = require('../scripts/config.json'); let gem, calls, behave;
  const one = (...hot) => { const v = new Array(embeddingDims).fill(0.0); hot.forEach(([i, x]) => { v[i] = x; }); return v; };
  // "crash" and "collision" are the same idea to the model, though they share no word
  const by = (t) => (/crash|collision|grid/i.test(t) ? one([0, 1]) : /garden/i.test(t) ? one([5, 1]) : /cook/i.test(t) ? one([9, 1]) : one([20 + (t.length % 100), 0.5]));
  before(async () => {
    gem = await new Promise((done) => { const sv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const reqs = JSON.parse(b).requests; calls.push(reqs.map((x) => x.content.parts[0].text)); const x = behave(reqs); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); sv.listen(0, '127.0.0.1', () => done(sv)); });
    process.env.GEMINI_API_BASE = `http://127.0.0.1:${gem.address().port}`; process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_TIMEOUT_MS = '1500';
  });
  after(() => { gem.closeAllConnections(); gem.close(); delete process.env.GEMINI_API_BASE; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_TIMEOUT_MS; });
  beforeEach(() => { require('../api/_lib/live-vectors').forget(); calls = []; behave = (reqs) => ({ status: 200, body: { embeddings: reqs.map((x) => ({ values: by(x.content.parts[0].text) })) } }); });
  const seed = () => seedMonth('2026-12', [E({ id: 'aa1', title: 'Grid collision check', facts: ['300 drones'] }), E({ id: 'aa2', title: 'Gardening notes' }), E({ id: 'aa3', title: 'Cooking pasta' })]);

  it('finds what the words miss, and puts what both agree on first', async () => {
    seed(); const r = (await find('drone crash')).body.results.filter((x) => x.kind === 'entry');
    assert.deepEqual(r.map((x) => x.title), ['Grid collision check']); assert.equal(r[0].match, 'both');
    const m = (await find('plane crash')).body.results.filter((x) => x.kind === 'entry'); assert.deepEqual(m.map((x) => [x.title, x.match]), [['Grid collision check', 'meaning']]);
  });
  it('asks the model once for the question, and not again for the same question while it is warm', async () => {
    seed(); await find('plane crash'); const first = calls.length; assert.ok(calls.flat().includes('plane crash')); await find('plane crash'); assert.equal(calls.length, first);
  });
  it('is just the words when the model is down, the key is missing or the answer is slow', async () => {
    seed(); behave = () => ({ status: 503, body: {} }); let r = await find('plane crash'); assert.equal(r.status, 200); assert.equal(r.body.results.filter((x) => x.kind === 'entry').length, 0);
    r = await find('collision'); assert.equal(r.body.results.filter((x) => x.kind === 'entry')[0].match, 'words');
    behave = (reqs) => ({ status: 200, body: { embeddings: reqs.map(() => ({ values: [1, 2] })) } }); assert.equal((await find('plane crash')).status, 200);
    delete process.env.GEMINI_API_KEY; calls.length = 0; require('../api/_lib/live-vectors').forget(); assert.equal((await find('collision')).status, 200); assert.equal(calls.length, 0); process.env.GEMINI_API_KEY = 'k';
  });
  it('does not show unrelated pieces just because there is a vector for everything', async () => {
    seed(); const r = (await find('plane crash')).body.results.filter((x) => x.kind === 'entry').map((x) => x.title); assert.ok(!r.includes('Gardening notes') && !r.includes('Cooking pasta'));
  });
});

describe('guards', () => {
  it('refuses empty, tiny, long and too many words, and non-GET', async () => {
    for (const q of ['', '  ', 'a', 'the of', 'x'.repeat(81), 'one two three four five six seven']) assert.equal((await find(q)).status, 400, q);
    const r = await api(site, jar, '/api/search', { q: 'x' }); assert.equal(r.status, 405);
  });
  it('needs the owner session', async () => {
    assert.equal((await fetch(`${site.url}/api/search?q=drone`)).status, 401);
  });
});
