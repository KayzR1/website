// Run: node --test tests/links.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api } from './support.mjs';

const require = createRequire(import.meta.url);
const lf = require('../api/_lib/links-format.js');
const vf = require('../api/_lib/vectors-format.js');
const mf = require('../api/_lib/memory-format.js');
const sf = require('../api/_lib/search-format.js');
const P = (kind, id, title, text, extra = {}) => ({ kind, id, title, text, ...extra });
const proj = [P('project', 'skylane', 'Skylane', 'drone traffic simulator', { repo: 'KayzR1/skylane' }), P('project', 'heelsville', 'Heelsville', 'campus sim', { repo: 'KayzR1/heelsville' })];
const kinds = (g, kind) => g.edges.filter((e) => e.kind === kind).map((e) => [g.nodes[e.a].id, g.nodes[e.b].id].sort().join(' - '));

const V = (map) => vf.parse(vf.serialize({ model: 'm', dims: 8, items: new Map(Object.entries(map).map(([k, v]) => [k, { h: 'x', b64: vf.pack(v) }])) }));
// pieces whose vectors point the same way mean the same; orthogonal ones do not
const A = [1, 0, 0, 0, 0, 0, 0, 0], A2 = [0.98, 0.1, 0, 0, 0, 0, 0, 0], B = [0, 1, 0, 0, 0, 0, 0, 0], C = [0, 0, 1, 0, 0, 0, 0, 0];

describe('the rules', () => {
  const entries = [P('entry', 'e1', 'ORCA planner', 'collision avoidance radar drones separation', { date: '2026-12-16', type: 'shipped', repo: 'KayzR1/skylane' }), P('entry', 'e2', 'Touch controls', 'phone layout touch campus', { date: '2026-12-19', type: 'shipped', repo: 'KayzR1/heelsville' }), P('entry', 'e3', 'Radar noise tuning', 'radar noise drones sensing', { date: '2026-12-17', type: 'daily' }), P('entry', 'week:2026-12-14', 'Week', 'x', { date: '2026-12-20', type: 'week' }), P('entry', 'e5', 'Old', 'unrelated gardening', { date: '2026-11-01', type: 'note' })];
  const note = P('note', 'n1', 'No one is flying', 'In Skylane there is no controller. https://github.com/KayzR1/heelsville is another thing.', { date: '2026-12' });
  const g = lf.build([...proj, note, ...entries], null);
  it('ties entries to the project of their repo, and repo-less entries or notes to a project they name', () => {
    assert.deepEqual(kinds(g, 'project').sort(), ['e1 - skylane', 'e2 - heelsville']);
    assert.ok(kinds(g, 'mention').includes('n1 - skylane')); assert.ok(kinds(g, 'mention').includes('heelsville - n1')); // by name and by repo link
  });
  it('ties a weekly summary to the entries of its week and nothing else', () => {
    assert.deepEqual(kinds(g, 'week').sort(), ['e1 - week:2026-12-14', 'e2 - week:2026-12-14', 'e3 - week:2026-12-14']);
  });
  const vec = V({ 'e:e1': A, 'e:e3': A2, 'e:e2': B, 'n:n1': A2, 'e:e5': C, 'e:week:2026-12-14': A, 'p:skylane': A, 'p:heelsville': B });
  const gm = lf.build([...proj, note, ...entries], vec);
  it('links pieces whose meaning is close, whatever words they use, by a trained embedding model (after removing what all pieces share)', () => {
    const sim = kinds(gm, 'similar'); assert.ok(sim.includes('e1 - e3')); assert.ok(sim.includes('e3 - n1')); assert.ok(sim.includes('e1 - n1')); assert.ok(!sim.some((k) => k.includes('e5') || k.includes('e2'))); assert.equal(gm.meaning, true);
    assert.ok(gm.edges.filter((e) => e.kind === 'similar').every((e) => e.w >= lf.LIMITS.minSimilarity && e.w <= 1));
  });
  it('does not link everything just because all vectors lean the same way', () => {
    const lean = (x) => [10, ...x]; const ents = ['a1x', 'b1x', 'c1x', 'd1x'].map((id, i) => P('entry', id, id, 't', { date: `2026-12-0${i + 1}`, type: 'note' }));
    const g2 = lf.build(ents, V({ 'e:a1x': lean([1, 0, 0, 0, 0, 0, 0].slice(0, 7)), 'e:b1x': lean([0, 1, 0, 0, 0, 0, 0]), 'e:c1x': lean([0, 0, 1, 0, 0, 0, 0]), 'e:d1x': lean([1, 0.1, 0, 0, 0, 0, 0]) }));
    const sim = kinds(g2, 'similar'); assert.deepEqual(sim, ['a1x - d1x']);
  });
  it('never links a summary or a project by meaning, nor two entries of one project, and keeps only the best matches', () => {
    const sim = kinds(gm, 'similar'); assert.ok(sim.every((k) => !k.includes('week:2026-12-14') && !k.includes('skylane') && !k.includes('heelsville')));
    const same = lf.build([...proj, P('entry', 'a', 'A', 'x', { date: '2026-12-01', type: 'shipped', repo: 'KayzR1/skylane' }), P('entry', 'b', 'B', 'x', { date: '2026-12-02', type: 'shipped', repo: 'KayzR1/skylane' })], V({ 'e:a': A, 'e:b': A }));
    assert.equal(kinds(same, 'similar').length, 0);
    const crowd = lf.build(['a', 'b', 'c', 'd', 'e'].map((x, i) => P('entry', x, x.toUpperCase(), 't', { date: `2026-12-0${i + 1}`, type: 'note' })), V(Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((x, i) => [`e:${x}`, [1, i * 0.01, 0, 0, 0, 0, 0, 0]]))));
    assert.ok(crowd.nodes.every((n) => crowd.edges.filter((e) => e.kind === 'similar' && (e.a === n.i || e.b === n.i)).length <= 2 * 4)); // at most its own two plus those that picked it
  });
  it('shows only the facts when there are no vectors yet, and says so', () => {
    const none = lf.build([...proj, note, ...entries], null); assert.equal(none.meaning, false); assert.equal(kinds(none, 'similar').length, 0); assert.ok(kinds(none, 'project').length > 0);
  });
  it('is the same every time, has no duplicate or self edges, and reports each node\'s degree', () => {
    assert.deepEqual(lf.build([...proj, note, ...entries], vec), gm); const seen = new Set();
    for (const e of gm.edges) { assert.notEqual(e.a, e.b); const k = [e.a, e.b].sort().join('|'); assert.ok(!seen.has(k)); seen.add(k); }
    assert.equal(gm.nodes.reduce((n, x) => n + x.degree, 0), gm.edges.length * 2);
  });
  it('keeps the newest entries when there are too many, trims labels and snippets, and never copies full text', () => {
    const many = Array.from({ length: 200 }, (_, i) => P('entry', `x${i}`, `Entry ${i} ${'long '.repeat(40)}`, `text ${'y '.repeat(500)}`, { date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10`, type: 'note' }));
    const big = lf.build(many, null); assert.equal(big.nodes.length, lf.LIMITS.entries); assert.ok(big.nodes.every((n) => n.label.length <= lf.LIMITS.label && n.snippet.length <= lf.LIMITS.snippet));
  });
  it('marks the main connections (project, mention, the closest few by meaning) and leaves week links and the rest as minor', () => {
    const pcs = [{ kind: 'project', id: 'sky', title: 'Skylane', text: 'x', repo: 'a/sky' }, { kind: 'entry', id: 'e1', title: 'Grid', text: 'x', date: '2026-12-10', type: 'shipped', repo: 'a/sky' },
      { kind: 'entry', id: 'e2', title: 'Note', text: 'x', date: '2026-12-11', type: 'learned' }, { kind: 'entry', id: 'w1', title: 'Week', text: 'x', date: '2026-12-13', type: 'week' }, { kind: 'entry', id: 'e3', title: 'Skylane again', text: 'about Skylane', date: '2026-12-12', type: 'event' }];
    pcs[3].id = 'week:2026-12-07'; const g = lf.build(pcs, null);
    const kinds = (m) => g.edges.filter((e) => e.main === m).map((e) => e.kind).sort();
    assert.deepEqual(kinds(true), ['mention', 'project']); assert.ok(kinds(false).length >= 1); assert.ok(kinds(false).every((k) => k === 'week'));
  });
  it('works with nothing at all', () => { assert.deepEqual(lf.build([], null), { nodes: [], edges: [], meaning: false }); });
});

describe('the endpoint', () => {
  let mock, site, jar;
  before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); });
  beforeEach(async () => { for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });
  const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'github', created: '2026-12-01T00:00:00Z', links: [], detail: '', facts: [], type: 'shipped', date: '2026-12-08', title: 'x', ...o });
  it('returns the map to the owner only, read only, with deleted entries and hidden projects left out', async () => {
    mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth([E({ title: 'Grid for Skylane', repo: 'KayzR1/skylane' }), E({ title: 'Secret thing', deleted: true })]));
    const f = JSON.parse(mock.files.site.get('projects.json')); f.projects.push({ slug: 'pallas', name: 'Pallas', repo: 'KayzR1/pallas', hidden: true, website: 'x', readme: '' }); mock.put('site', 'projects.json', JSON.stringify(f));
    const r = await api(site, jar, '/api/links'); assert.equal(r.status, 200); const g = await r.json();
    assert.ok(g.nodes.some((n) => n.kind === 'entry' && n.label === 'Grid for Skylane')); assert.ok(!g.nodes.some((n) => /Secret|Pallas/i.test(n.label))); assert.ok(g.edges.some((e) => e.kind === 'project'));
    assert.equal(g.meaning, false); assert.equal(mock.writes().length, 0); assert.equal((await fetch(`${site.url}/api/links`)).status, 401); assert.equal((await api(site, jar, '/api/links', {})).status, 405);
  });
  it('uses memory/vectors.json when it exists, and survives a damaged one', async () => {
    mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth([E({ id: 'aa1', title: 'Radar noise', repo: null, type: 'daily' }), E({ id: 'aa2', title: 'Sensor uncertainty', repo: null, type: 'daily' }), E({ id: 'aa3', title: 'Gardening', repo: null, type: 'daily' }), E({ id: 'aa4', title: 'Cooking', repo: null, type: 'daily' })]));
    mock.put('drafts', 'memory/vectors.json', vf.serialize({ model: 'm', dims: 8, items: new Map([['e:aa1', { h: 'x', b64: vf.pack(A) }], ['e:aa2', { h: 'x', b64: vf.pack(A2) }], ['e:aa3', { h: 'x', b64: vf.pack(B) }], ['e:aa4', { h: 'x', b64: vf.pack(C) }]]) }));
    let g = await (await api(site, jar, '/api/links')).json(); assert.equal(g.meaning, true); const sim = g.edges.filter((e) => e.kind === 'similar').map((e) => [g.nodes[e.a].id, g.nodes[e.b].id].sort().join('-')); assert.ok(sim.includes('aa1-aa2')); assert.ok(!sim.some((k) => /aa3|aa4/.test(k) && /aa1|aa2/.test(k)));
    mock.put('drafts', 'memory/vectors.json', '{broken'); g = await (await api(site, jar, '/api/links')).json(); assert.equal(g.meaning, false); assert.ok(g.nodes.length > 0);
  });
});

describe('new things are linked by meaning straight away', () => {
  let mock, site, jar, gem, calls, behave;
  const { embeddingDims } = require('../scripts/config.json');
  const one = (...hot) => { const v = new Array(embeddingDims).fill(0.0); hot.forEach(([i, x]) => { v[i] = x; }); return v; };
  const by = (t) => (/radar/i.test(t) ? one([0, 1]) : /sensor/i.test(t) ? one([0, 1], [1, 0.2]) : /garden/i.test(t) ? one([5, 1]) : /cook/i.test(t) ? one([9, 1]) : one([20 + (t.length % 100), 1]));
  before(async () => {
    mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 });
    gem = await new Promise((done) => { const sv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const reqs = JSON.parse(b).requests; calls.push({ key: q.headers['x-goog-api-key'], texts: reqs.map((x) => x.content.parts[0].text) }); const x = behave(reqs); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); sv.listen(0, '127.0.0.1', () => done(sv)); });
    process.env.GEMINI_API_BASE = `http://127.0.0.1:${gem.address().port}`; process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_TIMEOUT_MS = '1500';
  });
  after(async () => { await site.close(); await mock.close(); gem.closeAllConnections(); gem.close(); delete process.env.GEMINI_API_BASE; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_TIMEOUT_MS; });
  beforeEach(async () => { require('../api/_lib/live-vectors').forget(); calls = []; behave = (reqs) => ({ status: 200, body: { embeddings: reqs.map((x) => ({ values: by(x.content.parts[0].text) })) } }); for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });
  const E = (o) => mf.cleanEntry({ id: `m-${Math.random().toString(36).slice(2, 10)}`, source: 'manual', created: '2026-12-01T00:00:00Z', repo: null, links: [], detail: '', facts: [], type: 'daily', date: '2026-12-08', title: 'x', ...o });
  const entries = () => [E({ id: 'aa1', title: 'Radar noise' }), E({ id: 'aa2', title: 'Sensor uncertainty' }), E({ id: 'aa3', title: 'Gardening' }), E({ id: 'aa4', title: 'Cooking' })];
  const four = (list = entries()) => mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth(list));
  const similar = (g) => g.edges.filter((e) => e.kind === 'similar').map((e) => [g.nodes[e.a].id, g.nodes[e.b].id].sort().join('-'));

  it('embeds what the daily run has not seen yet, links it, and saves nothing', async () => {
    four(); const g = await (await api(site, jar, '/api/links')).json();
    assert.equal(g.meaning, true); assert.ok(similar(g).includes('aa1-aa2')); assert.ok(!similar(g).some((k) => /aa3|aa4/.test(k) && /aa1|aa2/.test(k)));
    assert.equal(calls.length, 1); assert.equal(calls[0].key, 'k'); assert.ok(calls[0].texts.some((t) => /Radar noise/.test(t))); assert.equal(mock.writes().length, 0);
  });
  it('a saved entry is matched only to something close in meaning that names the same project; nothing named: the model is not asked', async () => {
    const was = mock.files.site.get('projects.json'); mock.files.site.set('projects.json', JSON.stringify({ projects: [{ slug: 'skylane', name: 'Skylane', repo: 'KayzR1/skylane', website: 'Drones' }] }));
    const list = [E({ id: 'new1', detail: 'More radar work in skylane today' }), E({ id: 'old1', title: 'Radar noise', repo: 'KayzR1/skylane', type: 'shipped' }), E({ id: 'old2', title: 'Radar at home' }), E({ id: 'old3', title: 'Gardening for Skylane' }), E({ id: 'new2', detail: 'More radar work today' }), E({ id: 'aa4', title: 'Cooking' }), ...[1, 2, 3, 4].map((i) => E({ id: `zz${i}`, title: 'w'.repeat(i * 7) }))];
    four(list); const ask = async (id) => (await (await api(site, jar, `/api/memory?related=${id}`)).json()).related;
    assert.deepEqual(await ask('new1'), [{ kind: 'entry', id: 'old1', title: 'Radar noise', date: '2026-12-08', why: 'Skylane' }, { kind: 'note', id: 'no-one-is-flying-the-drones', title: 'No one is flying the drones', date: '2026-12', why: 'Skylane' }]); // the note is about Skylane and radar too; not old2 (names nothing), not old3 (another subject)
    assert.equal(mock.writes().length, 0); calls.length = 0; assert.deepEqual(await ask('new2'), []); assert.deepEqual(await ask('nope'), []); assert.equal(calls.length, 0);
    require('../api/_lib/live-vectors').forget(); behave = () => ({ status: 503, body: {} }); assert.deepEqual(await ask('new1'), []); // an outage: silence
    if (was === undefined) mock.files.site.delete('projects.json'); else mock.files.site.set('projects.json', was);
  });
  it('names: a short project name must be written with its capital, a long one or a repo need not', () => {
    const { namesIn } = require('../api/_lib/related.js'), ps = [P('project', 'e', 'Ember', ''), P('project', 's', 'Skylane', '', { repo: 'K/skylane' }), P('project', 'd', 'skylaneDAA', ''), P('pipeline', 'x', 'Acme Robotics (YC S25)', '')];
    const n = (t, x) => namesIn(P('entry', 'q', 'Daily log', t, x), ps);
    assert.deepEqual(n('an ember in the fire'), []); assert.deepEqual(n('worked on Ember'), ['Ember']); assert.deepEqual(n('skylanedaa bench'), ['skylaneDAA']); assert.deepEqual(n('x', { repo: 'K/Skylane' }), ['Skylane']); assert.deepEqual(n('Wrote to Acme Robotics'), ['Acme Robotics']);
  });
  it('only sends what has no vector: pieces the daily run already embedded are not sent again', async () => {
    const list = entries(); four(list); const done = vf.describe(sf.fromEntry(list[2])); // Gardening was embedded by the daily run
    mock.put('drafts', 'memory/vectors.json', vf.serialize({ model: require('../scripts/config.json').embeddingModel, dims: embeddingDims, items: new Map([[done.key, { h: done.h, b64: vf.pack(one([5, 1])) }]]) }));
    await api(site, jar, '/api/links'); assert.equal(calls.length, 1); assert.ok(calls[0].texts.some((t) => /Radar noise/.test(t))); assert.ok(!calls[0].texts.some((t) => /Gardening/.test(t)));
  });
  it('a model outage, a bad reply, no key or a huge backlog never breaks the map', async () => {
    four(); behave = () => ({ status: 503, body: {} }); let g = await (await api(site, jar, '/api/links')).json(); assert.equal(g.meaning, false); assert.ok(g.nodes.length >= 4);
    behave = () => ({ status: 200, body: { embeddings: [{ values: [1, 2] }] } }); g = await (await api(site, jar, '/api/links')).json(); assert.equal(g.meaning, false);
    delete process.env.GEMINI_API_KEY; calls.length = 0; g = await (await api(site, jar, '/api/links')).json(); assert.equal(g.meaning, false); assert.equal(calls.length, 0); process.env.GEMINI_API_KEY = 'k';
    mock.put('drafts', 'memory/2026-12.json', mf.serializeMonth(Array.from({ length: 100 }, (_, i) => E({ id: `bb${String(i).padStart(3, '0')}`, title: `Thing ${i}` })))); calls.length = 0; g = await (await api(site, jar, '/api/links')).json(); assert.equal(calls.length, 0); assert.ok(g.nodes.length >= 100);
  });
});

