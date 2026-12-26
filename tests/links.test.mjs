// Run: node --test tests/links.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api } from './support.mjs';

const require = createRequire(import.meta.url);
const lf = require('../api/_lib/links-format.js');
const mf = require('../api/_lib/memory-format.js');
const P = (kind, id, title, text, extra = {}) => ({ kind, id, title, text, ...extra });
const proj = [P('project', 'skylane', 'Skylane', 'drone traffic simulator', { repo: 'KayzR1/skylane' }), P('project', 'heelsville', 'Heelsville', 'campus sim', { repo: 'KayzR1/heelsville' })];
const kinds = (g, kind) => g.edges.filter((e) => e.kind === kind).map((e) => [g.nodes[e.a].id, g.nodes[e.b].id].sort().join(' - '));

describe('the rules', () => {
  const entries = [P('entry', 'e1', 'ORCA planner', 'collision avoidance radar drones separation', { date: '2026-12-16', type: 'shipped', repo: 'KayzR1/skylane' }), P('entry', 'e2', 'Touch controls', 'phone layout touch campus', { date: '2026-12-19', type: 'shipped', repo: 'KayzR1/heelsville' }), P('entry', 'e3', 'Radar noise tuning', 'radar noise drones sensing', { date: '2026-12-17', type: 'daily' }), P('entry', 'week:2026-12-14', 'Week', 'x', { date: '2026-12-20', type: 'week' }), P('entry', 'e5', 'Old', 'unrelated gardening', { date: '2026-11-01', type: 'note' })];
  const note = P('note', 'n1', 'No one is flying', 'In Skylane there is no controller. https://github.com/KayzR1/heelsville is another thing.', { date: '2026-12' });
  const g = lf.build([...proj, note, ...entries]);
  it('ties entries to the project of their repo, and repo-less entries or notes to a project they name', () => {
    assert.deepEqual(kinds(g, 'project').sort(), ['e1 - skylane', 'e2 - heelsville']);
    assert.ok(kinds(g, 'mention').includes('n1 - skylane')); assert.ok(kinds(g, 'mention').includes('heelsville - n1')); // by name and by repo link
  });
  it('ties a weekly summary to the entries of its week and nothing else', () => {
    assert.deepEqual(kinds(g, 'week').sort(), ['e1 - week:2026-12-14', 'e2 - week:2026-12-14', 'e3 - week:2026-12-14']);
  });
  it('finds similar pieces by rare shared words, never between a summary or project and anything, never inside one project', () => {
    const sim = kinds(g, 'similar'); assert.ok(sim.includes('e1 - e3')); assert.ok(sim.every((k) => !k.includes('week:2026-12-14'))); assert.ok(!sim.some((k) => k.includes('e5')));
    assert.ok(g.edges.filter((e) => e.kind === 'similar').every((e) => e.w >= lf.LIMITS.minSimilarity && e.w <= 1));
  });
  it('is the same every time, has no duplicate or self edges, and reports each node\'s degree', () => {
    assert.deepEqual(lf.build([...proj, note, ...entries]), g); const seen = new Set();
    for (const e of g.edges) { assert.notEqual(e.a, e.b); const k = [e.a, e.b].sort().join('|'); assert.ok(!seen.has(k)); seen.add(k); }
    assert.equal(g.nodes.reduce((n, x) => n + x.degree, 0), g.edges.length * 2);
  });
  it('keeps the newest entries when there are too many, trims labels and snippets, and never copies full text', () => {
    const many = Array.from({ length: 200 }, (_, i) => P('entry', `x${i}`, `Entry ${i} ${'long '.repeat(40)}`, `text ${'y '.repeat(500)}`, { date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10`, type: 'note' }));
    const big = lf.build(many); assert.equal(big.nodes.length, lf.LIMITS.entries); assert.ok(big.nodes.every((n) => n.label.length <= lf.LIMITS.label && n.snippet.length <= lf.LIMITS.snippet));
  });
  it('works with nothing at all', () => { assert.deepEqual(lf.build([]), { nodes: [], edges: [] }); });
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
    assert.equal(mock.writes().length, 0); assert.equal((await fetch(`${site.url}/api/links`)).status, 401); assert.equal((await api(site, jar, '/api/links', {})).status, 405);
  });
});
