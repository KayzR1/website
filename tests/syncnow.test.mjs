// Run: node --test tests/syncnow.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMock, startSite, signIn, api, repoRoot } from './support.mjs';

const original = fs.readFileSync(path.join(repoRoot, 'projects.json'), 'utf8');
const SYNC = 'KayzR1/website/sync-projects.yml', README = 'KayzR1/KayzR1/update-readme.yml';
let mock, site, jar;
const post = async (body, extra) => { const r = await api(site, jar, '/api/sync', body, extra); return { status: r.status, body: await r.json() }; };
const get = async (w, afterId) => { const r = await api(site, jar, `/api/sync?w=${w}&after=${afterId}`); return { status: r.status, body: await r.json() }; };
const addRun = (key, status, conclusion = null) => { const r = { id: ++mock.runId, key, status, conclusion }; mock.runs.push(r); return r; };

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { mock.put('site', 'projects.json', original); mock.runs.length = 0; mock.dispatches.length = 0; mock.actionsDenied.clear(); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('who and how', () => {
  it('needs a signed-in session', async () => {
    assert.equal((await fetch(`${site.url}/api/sync?w=sync&after=0`)).status, 401);
    const r = await fetch(`${site.url}/api/sync`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: '{"action":"sync"}' });
    assert.equal(r.status, 401); assert.deepEqual(mock.dispatches, []);
  });
  it('refuses a wrong Origin, a wrong content type and a missing admin header', async () => {
    for (const [extra, status] of [[{ origin: 'https://evil.example' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'x-admin': '' }, 403]]) {
      assert.equal((await post({ action: 'sync' }, extra)).status, status);
    }
    assert.deepEqual(mock.dispatches, []);
  });
  it('refuses a cross-site read', async () => {
    assert.equal((await api(site, jar, '/api/sync?w=sync&after=0', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  });
  it('allows only GET and POST', async () => {
    const r = await fetch(`${site.url}/api/sync`, { method: 'DELETE', headers: { cookie: jar.header() } }); assert.equal(r.status, 405);
  });
});

describe('starting a sync', () => {
  it('starts sync-projects.yml in the website repo on main, with no inputs, and says where the runs stood', async () => {
    const old = addRun(SYNC, 'completed', 'success');
    const r = await post({ action: 'sync' });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { after: old.id });
    assert.deepEqual(mock.dispatches, [SYNC]);
  });
  it('starts from zero when the workflow has never run', async () => {
    assert.deepEqual((await post({ action: 'sync' })).body, { after: 0 });
  });
  it('ignores any workflow, repo, ref or inputs the request names', async () => {
    const r = await post({ action: 'sync', workflow: 'evil.yml', repo: 'KayzR1/other', ref: 'evil', inputs: { dry_run_repo: 'pallas' } });
    assert.equal(r.status, 200); assert.deepEqual(mock.dispatches, [SYNC]); // the mock rejects any body but {ref:"main"}
  });
  it('refuses unknown actions', async () => {
    for (const action of ['delete', 'dispatch', '', undefined, 7]) assert.equal((await post({ action })).status, 400);
    assert.deepEqual(mock.dispatches, []);
  });
  it('does not start a second sync while one is queued or running, and says which run', async () => {
    for (const status of ['queued', 'in_progress', 'waiting']) {
      mock.runs.length = 0; const run = addRun(SYNC, status);
      const r = await post({ action: 'sync' });
      assert.equal(r.status, 409, status); assert.equal(r.body.error, 'already_running');
      assert.equal(r.body.after, run.id - 1); assert.equal(r.body.run.id, run.id); assert.match(r.body.run.url, new RegExp(`/KayzR1/website/actions/runs/${run.id}$`));
    }
    assert.deepEqual(mock.dispatches, []);
  });
  it('starts again once the last run is over, whatever its result', async () => {
    for (const c of ['failure', 'cancelled', 'success']) { addRun(SYNC, 'completed', c); assert.equal((await post({ action: 'sync' })).status, 200); }
    assert.equal(mock.dispatches.length, 3);
  });
});

describe('the README job', () => {
  it('starts update-readme.yml in KayzR1/KayzR1 on main, with no inputs', async () => {
    const old = addRun(README, 'completed', 'success');
    const r = await post({ action: 'readme' });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { after: old.id }); assert.deepEqual(mock.dispatches, [README]);
  });
  it('is not blocked by a README run in progress (GitHub queues it, and the queued run reads the newest file)', async () => {
    addRun(README, 'in_progress'); assert.equal((await post({ action: 'readme' })).status, 200); assert.deepEqual(mock.dispatches, [README]);
  });
});

describe('following a run', () => {
  it('shows nothing until a run newer than the one before the click exists', async () => {
    const old = addRun(SYNC, 'completed', 'success');
    assert.deepEqual((await get('sync', old.id)).body, { run: null });
    const mine = addRun(SYNC, 'queued');
    const r = (await get('sync', old.id)).body.run;
    assert.deepEqual([r.id, r.state], [mine.id, 'queued']);
  });
  it('walks queued, running, then success, failed or cancelled', async () => {
    const run = addRun(SYNC, 'queued');
    const state = async () => (await get('sync', run.id - 1)).body.run.state;
    assert.equal(await state(), 'queued');
    run.status = 'in_progress'; assert.equal(await state(), 'running');
    run.status = 'completed'; run.conclusion = 'success'; assert.equal(await state(), 'success');
    run.conclusion = 'failure'; assert.equal(await state(), 'failed');
    run.conclusion = 'timed_out'; assert.equal(await state(), 'failed');
    run.conclusion = 'cancelled'; assert.equal(await state(), 'cancelled');
  });
  it('picks the first run after the click, and builds the link itself instead of trusting the reply', async () => {
    addRun(SYNC, 'completed', 'success'); const first = addRun(SYNC, 'in_progress'); addRun(SYNC, 'queued');
    const r = (await get('sync', first.id - 1)).body.run;
    assert.equal(r.id, first.id); assert.equal(r.url, `${mock.url}/KayzR1/website/actions/runs/${first.id}`); assert.ok(!JSON.stringify(r).includes('evil.example'));
  });
  it('keeps the two workflows apart', async () => {
    const a = addRun(SYNC, 'completed', 'success'); const b = addRun(README, 'queued');
    assert.equal((await get('sync', 0)).body.run.id, a.id); assert.equal((await get('readme', 0)).body.run.id, b.id);
  });
  it('refuses odd queries', async () => {
    for (const q of [['other', 0], ['sync', '-1'], ['sync', 'abc'], ['sync', '1e3'], ['sync', '']]) assert.equal((await get(...q)).status, 400, q.join());
  });
});

describe('when GitHub will not allow it', () => {
  it('says what to change, names the repository, and leaves the rest of /admin working', async () => {
    mock.actionsDenied.add('KayzR1/KayzR1');
    const r = await post({ action: 'readme' });
    assert.equal(r.status, 502); assert.equal(r.body.error, 'actions_denied');
    assert.match(r.body.message, /Actions to Read and write/); assert.match(r.body.message, /KayzR1\/KayzR1/);
    assert.equal((await post({ action: 'sync' })).status, 200); // the other repo is fine
    assert.equal((await api(site, jar, '/api/projects')).status, 200); assert.equal((await api(site, jar, '/api/notes')).status, 200);
  });
  it('also covers the sync repository, for starting and for following', async () => {
    mock.actionsDenied.add('KayzR1/website');
    assert.equal((await post({ action: 'sync' })).body.error, 'actions_denied');
    assert.equal((await get('sync', 0)).body.error, 'actions_denied');
    assert.equal((await api(site, jar, '/api/projects')).status, 200);
  });
});

describe('saving in the Projects tab', () => {
  const save = async (mutate) => {
    const cur = await (await api(site, jar, '/api/projects')).json(); const projects = cur.projects.map((p) => ({ ...p })); mutate(projects);
    const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects }); return { status: r.status, body: await r.json() };
  };
  it('starts the README job after a change that was saved', async () => {
    const old = addRun(README, 'completed', 'success');
    const r = await save((ps) => { ps[0].hidden = !ps[0].hidden; });
    assert.equal(r.status, 200); assert.equal(r.body.changed, true); assert.deepEqual(r.body.readme, { after: old.id });
    assert.deepEqual(mock.dispatches, [README]);
  });
  it('does not start it when nothing changed', async () => {
    const r = await save(() => {}); assert.equal(r.body.changed, false); assert.equal(r.body.readme, undefined); assert.deepEqual(mock.dispatches, []);
  });
  it('still saves when GitHub will not start it, and says why', async () => {
    mock.actionsDenied.add('KayzR1/KayzR1');
    const r = await save((ps) => { ps[0].hidden = !ps[0].hidden; });
    assert.equal(r.status, 200); assert.equal(r.body.changed, true); assert.match(r.body.readme.problem, /Actions to Read and write/);
    assert.notEqual(mock.files.site.get('projects.json'), original);
  });
});
