// Run: node --test tests/posts.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { png } from './pictures.mjs';
import { startMock, startSite, signIn, api, gitSha } from './support.mjs';

const require = createRequire(import.meta.url);
const cf = require('../api/_lib/candidates-format.js');
const entry = { id: 'pr:KayzR1/skylane#7', date: '2026-12-08', type: 'shipped', repo: 'KayzR1/skylane', title: 'Replaced the collision check with a grid', facts: ['300 drones'], links: ['https://github.com/KayzR1/skylane/pull/7'] };
const C = (o = {}) => cf.cleanCandidate({ id: 'cand-2026-12-10-ab12', status: 'new', created: '2026-12-10T12:00:00Z', updated: '2026-12-10T12:00:00Z', title: 'Making Skylane handle 300 drones', why: ['A number'], question: 'What surprised you?', answer: '', score: 9, entries: [entry], ...o });
let mock, site, jar;
const get = async () => { const r = await api(site, jar, '/api/posts'); return { status: r.status, body: await r.json() }; };
const post = async (body, extra) => { const r = await api(site, jar, '/api/posts', body, extra); return { status: r.status, body: await r.json() }; };
const file = () => mock.files.drafts.get('memory/candidates.json');
const parsed = () => cf.parseCandidates(file());
const seed = (list) => mock.put('drafts', 'memory/candidates.json', cf.serializeCandidates(list));
const sha = () => gitSha(file());

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { for (const k of [...mock.files.drafts.keys()]) if (k.startsWith('memory/')) mock.files.drafts.delete(k); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('reading', () => {
  it('starts empty and writes nothing', async () => {
    const r = await get(); assert.equal(r.status, 200); assert.deepEqual(r.body.candidates, []); assert.equal(r.body.sha, null); assert.deepEqual(r.body.review, cf.EMPTY_REVIEW); assert.deepEqual(r.body.limits, cf.LIMITS); assert.equal(mock.writes().length, 0);
  });
  it('shows the candidates with the facts copied from your entries, and why the last check found what it found', async () => {
    seed([C(), C({ id: 'cand-2026-12-01-zz99', created: '2026-12-01T12:00:00Z', title: 'Older one' })]);
    mock.put('drafts', 'memory/review.json', cf.serializeReview({ lastReviewed: '2026-12-10T12:00:00Z', result: { kind: 'candidate', at: '2026-12-10T12:00:00Z', reason: 'A clear number.' } }));
    const r = await get(); assert.deepEqual(r.body.candidates.map((c) => c.title), ['Making Skylane handle 300 drones', 'Older one']); assert.deepEqual(r.body.candidates[0].entries[0].facts, ['300 drones']); assert.equal(r.body.review.result.reason, 'A clear number.');
  });
  it('says which file to fix when one is broken', async () => {
    mock.put('drafts', 'memory/candidates.json', '{nope'); const r = await get(); assert.equal(r.status, 422); assert.match(r.body.message, /memory\/candidates\.json/);
  });
});

describe('answering, skipping and restoring', () => {
  beforeEach(() => seed([C()]));
  it('saves your answer as plain text and marks the story answered; an empty answer puts it back to new', async () => {
    const r = await post({ action: 'answer', sha: sha(), id: 'cand-2026-12-10-ab12', answer: 'The grid worked first try.\n\nI had braced for a week of debugging.' });
    assert.equal(r.status, 200); const [c] = parsed(); assert.equal(c.status, 'answered'); assert.equal(c.answer, 'The grid worked first try.\n\nI had braced for a week of debugging.');
    assert.equal((await post({ action: 'answer', sha: sha(), id: c.id, answer: '   ' })).status, 200); assert.deepEqual([parsed()[0].status, parsed()[0].answer], ['new', '']);
    assert.deepEqual(mock.writes().map((w) => `${w.repo}:${w.path}`), Array(2).fill('KayzR1/website-drafts:memory/candidates.json'));
  });
  it('never changes what the story is based on: title, question, facts and score stay as they were', async () => {
    await post({ action: 'answer', sha: sha(), id: 'cand-2026-12-10-ab12', answer: 'x', title: 'Hacked', entries: [], score: 1, question: 'q' });
    const [c] = parsed(); assert.equal(c.title, 'Making Skylane handle 300 drones'); assert.equal(c.score, 9); assert.equal(c.question, 'What surprised you?'); assert.deepEqual(c.entries[0].facts, ['300 drones']);
  });
  it('skip and restore: a skipped story comes back as answered if you had answered it', async () => {
    await post({ action: 'answer', sha: sha(), id: 'cand-2026-12-10-ab12', answer: 'My answer' });
    assert.equal((await post({ action: 'skip', sha: sha(), id: 'cand-2026-12-10-ab12' })).status, 200); assert.equal(parsed()[0].status, 'skipped');
    assert.equal((await post({ action: 'restore', sha: sha(), id: 'cand-2026-12-10-ab12' })).status, 200); assert.equal(parsed()[0].status, 'answered');
  });
  it('refuses bad answers and writes nothing', async () => {
    for (const answer of ['x'.repeat(801), 'a <b>b</b>', 'bell\u0007', 5, undefined]) assert.equal((await post({ action: 'answer', sha: sha(), id: 'cand-2026-12-10-ab12', answer })).status, 400, String(answer));
    assert.equal(mock.writes().length, 0);
  });
  it('checks the file version, so a review that ran meanwhile is never overwritten', async () => {
    const old = sha(); seed([C(), C({ id: 'cand-2026-12-12-cd34', created: '2026-12-12T12:00:00Z' })]);
    const r = await post({ action: 'skip', sha: old, id: 'cand-2026-12-10-ab12' }); assert.equal(r.status, 409); assert.equal(r.body.error, 'conflict'); assert.equal(parsed().length, 2); assert.equal(mock.writes().length, 0);
    mock.beforeWrite = () => seed([C({ id: 'cand-2026-12-14-ef56' })]); const r2 = await post({ action: 'skip', sha: sha(), id: 'cand-2026-12-10-ab12' }); mock.beforeWrite = null; assert.equal(r2.status, 409); assert.equal(parsed()[0].id, 'cand-2026-12-14-ef56');
  });
  it('refuses a missing version, an unknown story and unknown actions', async () => {
    assert.equal((await post({ action: 'skip', id: 'cand-2026-12-10-ab12' })).status, 400); assert.equal((await post({ action: 'skip', sha: sha(), id: 'cand-2026-01-01-nope' })).status, 404); assert.equal((await post({ action: 'publish', sha: sha(), id: 'x' })).status, 400); assert.equal(mock.writes().length, 0);
  });
});

describe('who and how', () => {
  it('needs a signed-in session, a right Origin, content type and admin header, and refuses cross-site reads', async () => {
    assert.equal((await fetch(`${site.url}/api/posts`)).status, 401);
    assert.equal((await fetch(`${site.url}/api/posts`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' })).status, 401);
    seed([C()]);
    for (const [extra, status] of [[{ origin: 'https://evil.example' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'x-admin': '' }, 403]]) assert.equal((await post({ action: 'skip', sha: sha(), id: 'cand-2026-12-10-ab12' }, extra)).status, status);
    assert.equal((await api(site, jar, '/api/posts', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403); assert.equal(mock.writes().length, 0);
  });
});

describe('drafts: edit, mark posted, write again', () => {
  const D = { text: 'First line.\n\nSecond paragraph.', comment: 'Code: https://github.com/KayzR1/skylane', format: 'project', created: '2026-12-11T12:00:00Z' };
  const id = 'cand-2026-12-10-ab12';
  beforeEach(() => seed([C({ status: 'drafted', answer: 'My answer', draft: D })]));
  it('shows the draft and when it was posted', async () => {
    const r = await get(); assert.deepEqual(r.body.candidates[0].draft, { ...D, created: '2026-12-11T12:00:00.000Z' }); assert.equal(r.body.candidates[0].postedAt, null);
  });
  it('saves your edits to the post and the first comment and marks the draft edited; no change, no mark', async () => {
    assert.equal((await post({ action: 'edit-draft', sha: sha(), id, text: D.text, comment: D.comment })).status, 200); assert.ok(!parsed()[0].draft.edited);
    const r = await post({ action: 'edit-draft', sha: sha(), id, text: 'Better first line.\n\n\n\nSecond.', comment: '' }); assert.equal(r.status, 200);
    const [c] = parsed(); assert.equal(c.draft.text, 'Better first line.\n\nSecond.'); assert.equal(c.draft.comment, ''); assert.equal(c.draft.edited, true); assert.equal(c.draft.format, 'project'); assert.equal(c.status, 'drafted');
  });
  it('refuses a bad post and writes nothing', async () => {
    for (const body of [{ text: '', comment: '' }, { text: '  ', comment: '' }, { text: 'x'.repeat(3001), comment: '' }, { text: 'a <b>', comment: '' }, { text: 'ok', comment: 'y'.repeat(601) }, { text: 5, comment: '' }, { text: 'ok' }]) assert.equal((await post({ action: 'edit-draft', sha: sha(), id, ...body })).status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(mock.writes().length, 0);
  });
  it('mark posted, then undo; posted stories keep their draft and are never drafted or edited again', async () => {
    assert.equal((await post({ action: 'posted', sha: sha(), id })).status, 200); let [c] = parsed(); assert.equal(c.status, 'posted'); assert.ok(Date.parse(c.postedAt)); assert.equal(c.draft.text, D.text);
    assert.equal((await post({ action: 'edit-draft', sha: sha(), id, text: 'x', comment: '' })).status, 409); assert.equal((await post({ action: 'skip', sha: sha(), id })).status, 409); assert.equal((await post({ action: 'redraft', sha: sha(), id })).status, 409);
    assert.equal((await post({ action: 'unpost', sha: sha(), id })).status, 200); [c] = parsed(); assert.equal(c.status, 'drafted'); assert.ok(!c.postedAt);
  });
  it('write again drops the draft and puts the story back to answered for the next run', async () => {
    assert.equal((await post({ action: 'redraft', sha: sha(), id })).status, 200); const [c] = parsed(); assert.equal(c.status, 'answered'); assert.ok(!c.draft); assert.equal(c.answer, 'My answer');
  });
  it('write again also removes the story\'s demo picture so the next run retakes it, and leaves other pictures alone', async () => {
    mock.put('drafts', `memory/images/${id}.png`, png()); mock.put('drafts', 'memory/images/cand-other.png', png());
    assert.equal((await post({ action: 'redraft', sha: sha(), id })).status, 200);
    assert.equal(mock.files.drafts.has(`memory/images/${id}.png`), false); assert.equal(mock.files.drafts.has('memory/images/cand-other.png'), true);
  });
  it('a drafted story can be skipped and brought back as drafted; answering is only for new or answered stories', async () => {
    assert.equal((await post({ action: 'answer', sha: sha(), id, answer: 'changed' })).status, 409);
    assert.equal((await post({ action: 'skip', sha: sha(), id })).status, 200); assert.equal((await post({ action: 'restore', sha: sha(), id })).status, 200); assert.equal(parsed()[0].status, 'drafted'); assert.equal(parsed()[0].draft.text, D.text);
  });
  it('draft actions on a story with no draft, or restore of one that is not skipped, are refused', async () => {
    seed([C({ status: 'answered', answer: 'a' })]); for (const action of ['edit-draft', 'posted', 'unpost', 'redraft']) assert.equal((await post({ action, sha: sha(), id, text: 't', comment: '' })).status, 409, action);
    assert.equal((await post({ action: 'restore', sha: sha(), id })).status, 409); assert.equal(mock.writes().length, 0);
  });
  it('checks the file version before changing a draft', async () => {
    const old = sha(); seed([C({ status: 'drafted', answer: 'x', draft: D }), C({ id: 'cand-2026-12-12-cd34', created: '2026-12-12T12:00:00Z' })]);
    assert.equal((await post({ action: 'edit-draft', sha: old, id, text: 'x', comment: '' })).status, 409); assert.equal(mock.writes().length, 0);
  });
});

describe('the picture of a story\'s demo', () => {
  const id = 'cand-2026-12-10-ab12';
  const raw = async (u) => { const r = await api(site, jar, u); return { r, buf: Buffer.from(await r.arrayBuffer()) }; };
  it('lists which stories have a picture and serves it to the owner only, as a plain image', async () => {
    seed([C({ status: 'drafted', answer: 'a', draft: { text: 'T', comment: '', format: 'project', created: '2026-12-11T12:00:00Z' } })]); assert.deepEqual((await get()).body.pictures, []);
    const img = png(); mock.put('drafts', `memory/images/${id}.png`, img); assert.deepEqual((await get()).body.pictures, [id]);
    const { r, buf } = await raw(`/api/posts?image=${id}`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.ok(buf.equals(img));
    const anon = await fetch(`${site.url}/api/posts?image=${id}`); assert.equal(anon.status, 401);
  });
  it('refuses odd ids, missing pictures and anything that is not a plain image', async () => {
    seed([C()]); for (const bad of ['../x', 'cand-1', `${id}.png`, '']) assert.equal((await raw(`/api/posts?image=${encodeURIComponent(bad)}`)).r.status, 400, bad);
    assert.equal((await raw(`/api/posts?image=${id}`)).r.status, 404);
    mock.put('drafts', `memory/images/${id}.png`, Buffer.from('<svg onload=alert(1)>')); assert.equal((await raw(`/api/posts?image=${id}`)).r.status, 422);
  });
});
