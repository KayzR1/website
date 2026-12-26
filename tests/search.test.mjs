// Run: node --test tests/search.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
  it('needs every word, ranks title matches first and shows where the words are', async () => {
    seedMonth('2026-12', [E({ title: 'Plain title', detail: 'I spent the weekend debugging the planner and the grid together.' }), E({ title: 'Grid planner rewrite', facts: ['faster'] })]);
    const r = await find('grid planner'); assert.equal(r.body.results[0].title, 'Grid planner rewrite'); assert.match(r.body.results.find((x) => x.title === 'Plain title').snippet, /debugging the planner and the grid/);
    assert.equal((await find('grid zebra')).body.results.length, 0);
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

describe('guards', () => {
  it('refuses empty, tiny, long and too many words, and non-GET', async () => {
    for (const q of ['', '  ', 'a', 'the of', 'x'.repeat(81), 'one two three four five six seven']) assert.equal((await find(q)).status, 400, q);
    const r = await api(site, jar, '/api/search', { q: 'x' }); assert.equal(r.status, 405);
  });
  it('needs the owner session', async () => {
    assert.equal((await fetch(`${site.url}/api/search?q=drone`)).status, 401);
  });
});
