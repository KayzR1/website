// Run: node --test tests/memory.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, gitSha } from './support.mjs';

const mf = createRequire(import.meta.url)('../api/_lib/memory-format.js');
const CAPTURE = 'KayzR1/website-drafts/memory-capture.yml';
const E = (o) => mf.cleanEntry({ id: 'pr:KayzR1/skylane#7', date: '2026-12-08', type: 'shipped', title: 'Replaced the collision check with a grid', facts: ['300 drones'], detail: 'PR text', repo: 'KayzR1/skylane', links: ['https://github.com/KayzR1/skylane/pull/7'], source: 'github', created: '2026-12-09T00:00:00Z', ...o });
let mock, site, jar;
const get = async (q = '') => { const r = await api(site, jar, `/api/memory${q}`); return { status: r.status, body: await r.json() }; };
const post = async (body, extra) => { const r = await api(site, jar, '/api/memory', body, extra); return { status: r.status, body: await r.json() }; };
const fileOf = (m) => mock.files.drafts.get(`memory/${m}.json`);
const parsed = (m) => mf.parseMonth(fileOf(m));
const seed = (m, entries) => mock.put('drafts', `memory/${m}.json`, mf.serializeMonth(entries));

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.runs.length = 0; mock.dispatches.length = 0; mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('reading', () => {
  it('starts empty, with the types and limits, and nothing written', async () => {
    const r = await get(); assert.equal(r.status, 200); assert.deepEqual(r.body.entries, []); assert.equal(r.body.sha, null); assert.deepEqual(r.body.types, mf.TYPES); assert.deepEqual(r.body.limits, mf.LIMITS);
    assert.equal(r.body.month, r.body.today.slice(0, 7)); assert.equal(mock.writes().length, 0);
  });
  it('shows the newest month first, newest day first, without deleted entries; other months by ?month=', async () => {
    seed('2026-12', [E({}), E({ id: 'manual-b1', date: '2026-12-10', type: 'win', title: 'Won a thing' }), E({ id: 'manual-c1', date: '2026-12-09', title: 'Deleted one', deleted: true })]); seed('2026-11', [E({ id: 'manual-a1', date: '2026-11-20', type: 'note', title: 'November' })]);
    const r = await get(); assert.equal(r.body.month, '2026-12'); assert.deepEqual(r.body.months, ['2026-12', '2026-11']); assert.deepEqual(r.body.entries.map((e) => e.id), ['manual-b1', 'pr:KayzR1/skylane#7']);
    assert.deepEqual((await get('?month=2026-11')).body.entries.map((e) => e.title), ['November']);
    assert.equal((await get('?month=2026-13')).status, 400); assert.equal((await get('?month=../x')).status, 400);
  });
  it('says so, and offers the file to fix, when a month file is broken', async () => {
    mock.put('drafts', 'memory/2026-12.json', '{nope'); const r = await get('?month=2026-12'); assert.equal(r.status, 422); assert.match(r.body.message, /memory\/2026-12\.json/);
  });
});

describe('adding', () => {
  it('adds a typed entry to the month of its date, as manual, with a fresh id', async () => {
    const r = await post({ action: 'add', entry: { type: 'hackathon', date: '2026-12-12', title: 'HackNC kickoff', facts: ['Team of four'], detail: 'We are building a tracker.' } });
    assert.equal(r.status, 200); const [e] = parsed('2026-12'); assert.equal(e.source, 'manual'); assert.match(e.id, /^manual-/); assert.equal(e.type, 'hackathon'); assert.equal(e.repo, null); assert.deepEqual(e.facts, ['Team of four']);
    assert.deepEqual(mock.writes().map((w) => `${w.repo}:${w.path}`), ['KayzR1/website-drafts:memory/2026-12.json']);
  });
  it('a daily log needs no title, keeps its line breaks, and an entry never overwrites another', async () => {
    seed('2026-12', [E({})]);
    const r = await post({ action: 'add', entry: { type: 'daily', date: '2026-12-11', detail: 'Worked on the grid.\n\nTalked to a mentor about the demo.' } }); assert.equal(r.status, 200);
    const all = parsed('2026-12'); assert.equal(all.length, 2); const d = all.find((e) => e.type === 'daily'); assert.equal(d.title, 'Daily log'); assert.equal(d.detail, 'Worked on the grid.\n\nTalked to a mentor about the demo.');
  });
  it('refuses bad input and writes nothing', async () => {
    const ok = { type: 'note', date: '2026-12-11', title: 'x' };
    for (const e of [{ ...ok, type: 'nonsense' }, { ...ok, date: '2026-13-01' }, { ...ok, date: 'yesterday' }, { ...ok, title: '' }, { ...ok, title: 'x'.repeat(141) }, { ...ok, facts: Array(9).fill('f') }, { ...ok, facts: [3] }, { ...ok, detail: 'd'.repeat(4001) }, { ...ok, title: 'bell\u0007' }, null, 'text']) {
      assert.equal((await post({ action: 'add', entry: e })).status, 400, JSON.stringify(e));
    }
    assert.equal(mock.writes().length, 0);
  });
  it('ignores fields it did not offer: no choosing the id, source, links or deleted flag', async () => {
    await post({ action: 'add', entry: { type: 'note', date: '2026-12-11', title: 'Mine', id: 'pr:evil/x#1', source: 'github', links: ['https://evil.example'], repo: 'evil/x', deleted: true } });
    const [e] = parsed('2026-12'); assert.match(e.id, /^manual-/); assert.equal(e.source, 'manual'); assert.deepEqual(e.links, []); assert.equal(e.repo, null); assert.ok(!e.deleted);
  });
});

describe('editing and deleting', () => {
  beforeEach(() => seed('2026-12', [E({}), E({ id: 'manual-b1', date: '2026-12-10', type: 'win', title: 'Won a thing', source: 'manual', repo: null, links: [] })]));
  const sha = () => gitSha(fileOf('2026-12'));

  it('edits only the title, facts, details, type and date, and marks it edited', async () => {
    const r = await post({ action: 'edit', month: '2026-12', sha: sha(), id: 'pr:KayzR1/skylane#7', patch: { title: 'My own words', facts: ['It was fast'], repo: 'evil/x', links: ['https://evil.example'], source: 'manual', id: 'other' } });
    assert.equal(r.status, 200); const e = parsed('2026-12').find((x) => x.id === 'pr:KayzR1/skylane#7'); assert.equal(e.title, 'My own words'); assert.deepEqual(e.facts, ['It was fast']); assert.equal(e.edited, true);
    assert.equal(e.repo, 'KayzR1/skylane'); assert.deepEqual(e.links, ['https://github.com/KayzR1/skylane/pull/7']); assert.equal(e.source, 'github'); assert.equal(parsed('2026-12').length, 2);
  });
  it('will not move an entry to another month, and validates like add', async () => {
    assert.equal((await post({ action: 'edit', month: '2026-12', sha: sha(), id: 'manual-b1', patch: { date: '2026-11-30' } })).status, 400);
    assert.equal((await post({ action: 'edit', month: '2026-12', sha: sha(), id: 'manual-b1', patch: { title: '' } })).status, 400);
    assert.equal((await post({ action: 'edit', month: '2026-12', sha: sha(), id: 'manual-b1', patch: { date: '2026-12-02' } })).status, 200);
  });
  it('delete keeps the entry in the file, flagged, so the daily capture cannot add it back', async () => {
    const r = await post({ action: 'delete', month: '2026-12', sha: sha(), id: 'pr:KayzR1/skylane#7' }); assert.equal(r.status, 200);
    assert.deepEqual(r.body.entries.map((e) => e.id), ['manual-b1']); assert.equal(parsed('2026-12').find((e) => e.id === 'pr:KayzR1/skylane#7').deleted, true);
    assert.equal((await post({ action: 'delete', month: '2026-12', sha: gitSha(fileOf('2026-12')), id: 'pr:KayzR1/skylane#7' })).status, 404);
  });
  it('checks the file version, so a capture that ran meanwhile is never overwritten', async () => {
    const old = sha(); seed('2026-12', [...parsed('2026-12'), E({ id: 'commits:KayzR1/skylane:2026-12-11', date: '2026-12-11' })]);
    const r = await post({ action: 'edit', month: '2026-12', sha: old, id: 'manual-b1', patch: { title: 'Mine' } }); assert.equal(r.status, 409); assert.equal(r.body.error, 'conflict');
    assert.equal(parsed('2026-12').length, 3); assert.equal(mock.writes().length, 0);
    mock.beforeWrite = () => seed('2026-12', [E({ id: 'manual-z9' })]); // changed between the check and the write
    const r2 = await post({ action: 'delete', month: '2026-12', sha: sha(), id: 'manual-b1' }); mock.beforeWrite = null; assert.equal(r2.status, 409); assert.equal(parsed('2026-12')[0].id, 'manual-z9');
  });
  it('refuses a missing or bad version, month or id', async () => {
    for (const body of [{ month: '2026-12', id: 'manual-b1' }, { month: '2026-12', sha: 'abc', id: 'manual-b1' }, { month: 'x', sha: sha(), id: 'manual-b1' }, { month: '2026-12', sha: sha() }]) assert.equal((await post({ action: 'delete', ...body })).status, 400);
    assert.equal(mock.writes().length, 0);
  });
});

describe('who and how', () => {
  it('needs a signed-in session, a right Origin, content type and admin header, and refuses cross-site reads', async () => {
    assert.equal((await fetch(`${site.url}/api/memory`)).status, 401);
    assert.equal((await fetch(`${site.url}/api/memory`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' })).status, 401);
    for (const [extra, status] of [[{ origin: 'https://evil.example' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'x-admin': '' }, 403]]) assert.equal((await post({ action: 'add', entry: { type: 'note', date: '2026-12-11', title: 'x' } }, extra)).status, status);
    assert.equal((await api(site, jar, '/api/memory', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal(mock.writes().length, 0);
  });
  it('only ever writes memory files in the drafts repo; unknown actions are refused', async () => {
    assert.equal((await post({ action: 'wipe' })).status, 400); await post({ action: 'add', entry: { type: 'note', date: '2026-12-11', title: 'x', repo: 'a/b', path: 'index.html' } });
    assert.ok(mock.writes().every((w) => w.repo === 'KayzR1/website-drafts' && /^memory\/\d{4}-\d{2}\.json$/.test(w.path)));
  });
});

describe('Capture now', () => {
  const sync = async (body) => { const r = await api(site, jar, '/api/sync', body); return { status: r.status, body: await r.json() }; };
  it('starts memory-capture.yml in the drafts repo on main with no inputs, and shows its run', async () => {
    const r = await sync({ action: 'memory' }); assert.equal(r.status, 200); assert.deepEqual(mock.dispatches, [CAPTURE]);
    const g = await api(site, jar, `/api/sync?w=memory&after=${r.body.after}`); const run = (await g.json()).run; assert.equal(run.state, 'queued'); assert.ok(run.url.endsWith(`/KayzR1/website-drafts/actions/runs/${run.id}`));
  });
  it('blocks a repeat click while a capture is running', async () => {
    await sync({ action: 'memory' }); const r = await sync({ action: 'memory' }); assert.equal(r.status, 409); assert.equal(r.body.error, 'already_running'); assert.match(r.body.message, /capture/); assert.equal(mock.dispatches.length, 1);
  });
  it('says what to do when the app may not use Actions on the drafts repo', async () => {
    mock.actionsDenied.add('KayzR1/website-drafts'); const r = await sync({ action: 'memory' }); assert.equal(r.status, 502); assert.equal(r.body.error, 'actions_denied'); assert.match(r.body.message, /website-drafts/);
  });
});
