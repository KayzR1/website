// Run: node --test tests/linkedin.test.mjs   (mock GitHub; no network, no secrets)
// What you tell the memory about your own LinkedIn: format, and the Posts endpoint that saves it.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, gitSha } from './support.mjs';

const require = createRequire(import.meta.url);
const li = require('../api/_lib/linkedin-format.js');
const POST = { date: '2026-11-02', text: 'I rebuilt my collision check as a grid.', note: 'Skylane' };

describe('linkedin-format', () => {
  it('keeps a profile and posts newest first, gives each post a stable id, and round-trips', () => {
    const d = li.clean({ profile: '  Student building drone software.  ', posts: [POST, { date: '2026-12-01', text: 'Newer post', note: '' }] });
    assert.equal(d.profile, 'Student building drone software.'); assert.deepEqual(d.posts.map((p) => p.date), ['2026-12-01', '2026-11-02']);
    assert.equal(li.clean({ posts: [POST] }).posts[0].id, d.posts[1].id); assert.deepEqual(li.parse(li.serialize(d)), d);
    assert.deepEqual(li.forPrompt(d).posts, ['2026-12-01: Newer post', '2026-11-02: I rebuilt my collision check as a grid. (story: Skylane)']);
  });
  it('refuses anything odd: no date, empty or huge text, markup, duplicates, too many posts, bad JSON', () => {
    for (const bad of [{ posts: [{ text: 'x' }] }, { posts: [{ date: '2026-13-45', text: 'x' }] }, { posts: [{ date: '2026-11-02', text: '  ' }] }, { posts: [{ date: '2026-11-02', text: 'x'.repeat(li.LIMITS.text + 1) }] }, { posts: [{ date: '2026-11-02', text: '<b>x</b>' }] }, { posts: [POST, POST] }, { posts: Array.from({ length: li.LIMITS.posts + 1 }, (_, i) => ({ date: '2026-11-02', text: `p${i}` })) }, { profile: 'x'.repeat(li.LIMITS.profile + 1), posts: [] }, { profile: 5, posts: [] }, { posts: 'no' }, null]) assert.throws(() => li.clean(bad), li.LinkedinError);
    assert.throws(() => li.parse('{nope'), li.LinkedinError);
  });
});

describe('the Posts endpoint', () => {
  let mock, site, jar;
  const get = async () => (await api(site, jar, '/api/posts')).json();
  const save = async (body, extra) => { const r = await api(site, jar, '/api/posts', { action: 'linkedin', ...body }, extra); return { status: r.status, body: await r.json() }; };
  before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); });
  beforeEach(async () => { for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

  it('starts empty, saves your profile and posts to memory/linkedin.json, and shows them again', async () => {
    let g = await get(); assert.deepEqual(g.linkedin, { sha: null, profile: '', posts: [] }); assert.deepEqual(g.linkedinLimits, li.LIMITS);
    const r = await save({ sha: null, profile: 'Student building drone software.', posts: [POST] }); assert.equal(r.status, 200);
    const stored = mock.files.drafts.get('memory/linkedin.json'); assert.equal(li.parse(stored).posts[0].text, POST.text); assert.equal(r.body.linkedin.sha, gitSha(stored));
    g = await get(); assert.equal(g.linkedin.profile, 'Student building drone software.'); assert.equal(g.linkedin.posts.length, 1);
    assert.equal(mock.writes().length, 1, 'one commit, and only that file'); assert.equal(mock.files.drafts.has('memory/candidates.json'), false);
  });
  it('refuses a stale version, bad input and a damaged file, and writes nothing', async () => {
    await save({ sha: null, profile: 'A', posts: [] }); const before = mock.files.drafts.get('memory/linkedin.json');
    let r = await save({ sha: null, profile: 'B', posts: [] }); assert.equal(r.status, 409);
    r = await save({ sha: 'f'.repeat(40), profile: 'B', posts: [] }); assert.equal(r.status, 409);
    r = await save({ sha: gitSha(before), profile: 'B', posts: [{ date: 'nope', text: 'x' }] }); assert.equal(r.status, 400);
    r = await save({ sha: 'not-a-sha', profile: 'B', posts: [] }); assert.equal(r.status, 400);
    assert.equal(mock.files.drafts.get('memory/linkedin.json'), before);
    mock.put('drafts', 'memory/linkedin.json', '{nope'); assert.equal((await api(site, jar, '/api/posts')).status, 422);
  });
  it('needs a signed-in owner and a same-site request', async () => {
    const body = JSON.stringify({ action: 'linkedin', sha: null, profile: 'x', posts: [] });
    assert.equal((await fetch(`${site.url}/api/posts`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body })).status, 401);
    assert.equal((await save({ sha: null, profile: 'x', posts: [] }, { origin: 'https://evil.example' })).status, 403); assert.equal(mock.writes().length, 0);
  });
});
