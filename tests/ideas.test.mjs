// Run: node --test tests/ideas.test.mjs   (mock GitHub; no network, no secrets)
// Project ideas: the format, and the Projects endpoint that saves them to memory/ideas.json in the private drafts repo.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, gitSha } from './support.mjs';

const require = createRequire(import.meta.url);
const ideas = require('../api/_lib/ideas-format.js');

describe('ideas-format', () => {
  it('gives a new idea an id and today (your day), keeps old ones as they are, and round-trips', () => {
    const [a] = ideas.clean([{ title: '  A drone tracker  ', note: 'Hackathon\n\n\n\nleftover', status: 'idea' }]);
    assert.match(a.id, /^idea-[0-9a-f]{8}$/); assert.match(a.added, /^\d{4}-\d{2}-\d{2}$/); assert.equal(a.title, 'A drone tracker'); assert.equal(a.note, 'Hackathon\n\nleftover');
    const again = ideas.clean([{ ...a, status: 'building', added: '2026-11-01' }]); assert.equal(again[0].id, a.id); assert.equal(again[0].added, '2026-11-01');
    assert.deepEqual(ideas.parse(ideas.serialize(again)), again);
  });
  it('refuses anything odd: no title, long text, markup, unknown status, bad id or date, duplicates, too many, bad JSON', () => {
    const ok = { title: 'x', note: '', status: 'idea' };
    for (const bad of [{ ...ok, title: ' ' }, { ...ok, title: 'x'.repeat(ideas.LIMITS.title + 1) }, { ...ok, note: 'x'.repeat(ideas.LIMITS.note + 1) }, { ...ok, title: '<b>x</b>' }, { ...ok, status: 'maybe' }, { ...ok, id: 'idea-zz' }, { ...ok, id: 'idea-aaaaaaaa', added: 'yesterday' }, { ...ok, note: 5 }, null]) assert.throws(() => ideas.clean([bad]), ideas.IdeaError);
    assert.throws(() => ideas.clean([{ ...ok, id: 'idea-aaaaaaaa' }, { ...ok, id: 'idea-aaaaaaaa' }]), ideas.IdeaError);
    assert.throws(() => ideas.clean(Array.from({ length: ideas.LIMITS.items + 1 }, () => ok)), ideas.IdeaError); assert.throws(() => ideas.clean('no'), ideas.IdeaError); assert.throws(() => ideas.parse('{nope'), ideas.IdeaError);
  });
});

describe('the Projects endpoint', () => {
  let mock, site, jar;
  const get = async () => (await api(site, jar, '/api/projects')).json();
  const save = async (body, extra) => { const r = await api(site, jar, '/api/projects', { action: 'ideas', ...body }, extra); return { status: r.status, body: await r.json() }; };
  before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); });
  beforeEach(async () => { mock.files.drafts.delete('memory/ideas.json'); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

  it('starts empty, saves to memory/ideas.json in the drafts repo only, and shows the ideas again', async () => {
    let g = await get(); assert.deepEqual(g.ideas.items, []); assert.equal(g.ideas.sha, null); assert.deepEqual(g.ideas.statuses, ideas.STATUSES); assert.ok(g.projects.length);
    const r = await save({ sha: null, ideas: [{ title: 'A drone tracker', note: 'From HackNC', status: 'idea' }] }); assert.equal(r.status, 200);
    const stored = mock.files.drafts.get('memory/ideas.json'); assert.equal(ideas.parse(stored)[0].title, 'A drone tracker'); assert.equal(r.body.ideas.sha, gitSha(stored)); assert.equal(r.body.ideas.items[0].id, ideas.parse(stored)[0].id);
    g = await get(); assert.equal(g.ideas.items.length, 1);
    const w = mock.writes(); assert.equal(w.length, 1); assert.match(JSON.stringify(w[0]), /memory\/ideas\.json/); assert.equal(mock.files.site.get('projects.json') !== undefined, true);
    const r2 = await save({ sha: r.body.ideas.sha, ideas: [{ ...r.body.ideas.items[0], status: 'building' }] }); assert.equal(r2.status, 200); assert.equal(r2.body.ideas.items[0].status, 'building');
  });
  it('refuses a stale version, bad input and a damaged file, and writes nothing; a damaged file never stops the tab opening', async () => {
    const first = await save({ sha: null, ideas: [{ title: 'One', status: 'idea' }] }); const before = mock.files.drafts.get('memory/ideas.json'); mock.log.length = 0;
    assert.equal((await save({ sha: null, ideas: [] })).status, 409); assert.equal((await save({ sha: 'f'.repeat(40), ideas: [] })).status, 409);
    assert.equal((await save({ sha: first.body.ideas.sha, ideas: [{ title: '', status: 'idea' }] })).status, 400); assert.equal((await save({ sha: 'nope', ideas: [] })).status, 400); assert.equal((await save({ sha: first.body.ideas.sha, ideas: 'x' })).status, 400);
    assert.equal(mock.writes().length, 0); assert.equal(mock.files.drafts.get('memory/ideas.json'), before);
    mock.put('drafts', 'memory/ideas.json', '{nope'); const g = await api(site, jar, '/api/projects'); assert.equal(g.status, 200); const body = await g.json(); assert.match(body.ideas.problem, /memory\/ideas\.json/); assert.ok(body.projects.length);
    assert.equal((await save({ sha: gitSha('{nope'), ideas: [] })).status, 422);
  });
  it('needs a signed-in owner and a same-site request', async () => {
    const body = JSON.stringify({ action: 'ideas', sha: null, ideas: [] });
    assert.equal((await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body })).status, 401);
    assert.equal((await save({ sha: null, ideas: [] }, { origin: 'https://evil.example' })).status, 403); assert.equal(mock.writes().length, 0);
  });
});
