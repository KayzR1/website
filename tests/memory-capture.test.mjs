// Run: node --test tests/memory-capture.test.mjs   (fake GitHub and fake Gemini on localhost; no network, no key)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './support.mjs';

const fmt = createRequire(import.meta.url)('../api/_lib/memory-format.js');
const script = path.join(repoRoot, 'scripts', 'memory', 'capture.mjs');
const NOW = '2026-12-10T12:00:00Z';
const reply = (o) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] } }] });
const GOOD = reply({ log: true, type: 'shipped', title: 'Replaced the pairwise collision check with a grid', facts: ['The sim went from 40 to 300 drones'] });
const repo = (name, extra = {}) => ({ name, full_name: `KayzR1/${name}`, private: false, fork: false, archived: false, created_at: '2025-01-01T00:00:00Z', pushed_at: '2026-12-09T10:00:00Z', description: '', topics: [], ...extra });
const commit = (sha, message, date) => ({ sha, commit: { message, author: { date } } });

let gh, gem, tmp, world, behave, prompts, ghPaths;
const listen = (fn) => new Promise((done) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => done(s)); });
beforeEach(async () => {
  prompts = []; ghPaths = []; behave = () => ({ status: 200, body: GOOD });
  world = {
    repos: [repo('skylane')], pulls: {}, commits: { skylane: [commit('a'.repeat(40), 'Use a grid for collision checks', '2026-12-08T15:00:00Z')] }, releases: {},
  };
  gh = await listen((q, r) => {
    ghPaths.push(q.url); r.setHeader('content-type', 'application/json');
    const u = new URL(q.url, 'http://x'); const m = u.pathname.match(/^\/repos\/KayzR1\/([^/]+)\/(pulls|commits|releases)$/);
    if (u.pathname === '/users/KayzR1/repos') return r.end(JSON.stringify(world.repos));
    if (m) return r.end(JSON.stringify((world[m[2]][m[1]]) || []));
    r.statusCode = 404; r.end('{}');
  });
  gem = await listen((q, r) => {
    let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => {
      prompts.push(JSON.parse(b).contents[0].parts[0].text);
      const x = behave(prompts.length); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body));
    });
  });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
});
afterEach(() => { gh.closeAllConnections(); gem.closeAllConnections(); gh.close(); gem.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const projectsFile = (obj) => { const f = path.join(tmp, 'projects.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f; };
const SITE = { known: ['KayzR1/skylane', 'KayzR1/pallas'], projects: [{ slug: 'skylane', repo: 'KayzR1/skylane' }, { slug: 'pallas', repo: 'KayzR1/pallas', hidden: true }] };
const run = (extra = {}, args = []) => new Promise((done) => execFile(process.execPath, [script, ...args], {
  env: { ...process.env, GEMINI_API_KEY: 'test-key', MEMORY_DIR: path.join(tmp, 'memory'), PROJECTS_FILE: projectsFile(SITE), NOW, ADDED_FILE: path.join(tmp, 'added.json'), GITHUB_API_URL: `http://127.0.0.1:${gh.address().port}`, GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra },
}, (err, stdout, stderr) => done({ code: err ? err.code : 0, out: stdout + stderr })));
const month = (m = '2026-12') => fmt.parseMonth(fs.readFileSync(path.join(tmp, 'memory', `${m}.json`), 'utf8'));
const state = () => JSON.parse(fs.readFileSync(path.join(tmp, 'memory', 'state.json'), 'utf8'));

test('a commit day becomes one entry: plain title, facts, evidence link, written to the month file', async () => {
  const r = await run(); assert.equal(r.code, 0, r.out);
  const [e] = month(); assert.equal(e.id, 'commits:KayzR1/skylane:2026-12-08'); assert.equal(e.date, '2026-12-08'); assert.equal(e.type, 'shipped');
  assert.equal(e.title, 'Replaced the pairwise collision check with a grid'); assert.deepEqual(e.facts, ['The sim went from 40 to 300 drones']);
  assert.deepEqual(e.links, [`https://github.com/KayzR1/skylane/commit/${'a'.repeat(40)}`]); assert.equal(e.repo, 'KayzR1/skylane'); assert.equal(e.source, 'github');
  assert.match(e.detail, /Use a grid for collision checks/); assert.equal(e.created, '2026-12-10T12:00:00.000Z');
});

test('the prompt says to use only what the text says, and the text is what GitHub gave', async () => {
  await run(); assert.match(prompts[0], /Use ONLY facts stated in the activity text/); assert.match(prompts[0], /Use a grid for collision checks/);
});

test('a merged PR by the owner is one entry, and the same day’s commits are not logged twice', async () => {
  world.pulls.skylane = [{ number: 7, title: 'Grid collision check', body: 'Cuts the cost from O(n^2).', merged_at: '2026-12-08T16:00:00Z', user: { login: 'KayzR1' } }, { number: 8, title: 'Someone else', body: '', merged_at: '2026-12-08T16:00:00Z', user: { login: 'other' } }, { number: 6, title: 'Old', body: '', merged_at: '2026-10-01T00:00:00Z', user: { login: 'KayzR1' } }];
  await run(); const ids = month().map((e) => e.id); assert.deepEqual(ids, ['pr:KayzR1/skylane#7']);
  assert.deepEqual(month()[0].links, ['https://github.com/KayzR1/skylane/pull/7']);
});

test('a release and a new repo are logged as released and started', async () => {
  world.repos = [repo('skylane'), repo('newthing', { created_at: '2026-12-05T09:00:00Z', description: 'A thing', topics: ['drones'] })];
  world.releases.skylane = [{ tag_name: 'v1.0', name: 'v1.0', body: 'First release', published_at: '2026-12-07T10:00:00Z', draft: false }, { tag_name: 'v0.9', name: 'v0.9', body: '', published_at: '2026-12-07T10:00:00Z', draft: true }];
  world.commits.newthing = []; behave = () => ({ status: 200, body: reply({ log: true, type: 'shipped', title: 'Started a project about drones', facts: [] }) });
  await run(); const by = Object.fromEntries(month().map((e) => [e.id, e]));
  assert.equal(by['release:KayzR1/skylane:v1.0'].type, 'released'); assert.equal(by['new:KayzR1/newthing'].type, 'started'); assert.ok(!by['release:KayzR1/skylane:v0.9']);
});

test('noise is not logged, and is not asked about again', async () => {
  behave = () => ({ status: 200, body: reply({ log: false, type: 'fixed', title: 'typo', facts: [] }) });
  const r = await run(); assert.equal(r.code, 0); assert.ok(!fs.existsSync(path.join(tmp, 'memory', '2026-12.json'))); assert.deepEqual(state().skipped, ['commits:KayzR1/skylane:2026-12-08']);
  const n = prompts.length; await run(); assert.equal(prompts.length, n);
});

test('running again adds nothing, and never changes an entry you edited or deleted', async () => {
  await run(); const f = path.join(tmp, 'memory', '2026-12.json'); const [e] = month();
  fs.writeFileSync(f, fmt.serializeMonth([{ ...e, title: 'My own words', edited: true, deleted: true }]));
  const n = prompts.length; const r = await run(); assert.equal(r.code, 0); assert.equal(prompts.length, n);
  assert.equal(month()[0].title, 'My own words'); assert.equal(month().length, 1); assert.equal(month()[0].deleted, true);
});

test('repos you hid or deleted on the site, private repos, forks and the profile repo are skipped; unknown new repos are kept', async () => {
  world.repos = [repo('skylane'), repo('pallas'), repo('secret', { private: true }), repo('forked', { fork: true }), repo('KayzR1'), repo('brandnew')];
  for (const n of ['pallas', 'secret', 'forked', 'KayzR1', 'brandnew']) world.commits[n] = [commit('b'.repeat(40), 'work', '2026-12-08T15:00:00Z')];
  await run(); assert.deepEqual(month().map((e) => e.repo).sort(), ['KayzR1/brandnew', 'KayzR1/skylane']);
  assert.ok(!ghPaths.some((p) => /pallas|secret|forked/.test(p)));
});

test('emails, phone numbers and long secret-looking strings never reach Gemini or the file', async () => {
  world.commits.skylane = [commit('c'.repeat(40), 'Email me at kartu@example.com or +1 984 555 0100 token ghp_0123456789abcdefghijklmnopqrstuvwxyzABCD', '2026-12-08T15:00:00Z')];
  await run(); assert.doesNotMatch(prompts[0], /kartu@example|984 555|ghp_0123/); const raw = fs.readFileSync(path.join(tmp, 'memory', '2026-12.json'), 'utf8'); assert.doesNotMatch(raw, /kartu@example|984 555|ghp_0123/);
});

test('a Gemini outage adds nothing and is tried again next run; the cursor does not move', async () => {
  behave = () => ({ status: 503, body: {} });
  let r = await run(); assert.equal(r.code, 0); assert.ok(!fs.existsSync(path.join(tmp, 'memory', '2026-12.json'))); assert.equal(state().lastRun, null);
  behave = () => ({ status: 200, body: GOOD }); r = await run(); assert.equal(month().length, 1); assert.equal(state().lastRun, '2026-12-10T12:00:00.000Z');
});

test('a bad key stops at once and the run goes red; a missing key does too', async () => {
  behave = () => ({ status: 403, body: {} }); world.commits.skylane.push(commit('d'.repeat(40), 'more', '2026-12-07T15:00:00Z'));
  let r = await run(); assert.equal(r.code, 1); assert.match(r.out, /refused the key/); assert.equal(prompts.length, 1); // one call, then stop: every model would fail
  r = await run({ GEMINI_API_KEY: '' }); assert.equal(r.code, 1); assert.match(r.out, /GEMINI_API_KEY is not set/);
});

test('quoted code names keep their words but lose the markup', async () => {
  behave = () => ({ status: 200, body: reply({ log: true, type: 'shipped', title: 'Added `ORCA` planning to **Skylane** [beta] <fast>', facts: ['Uses `grid[i]` lookups'] }) });
  await run(); const [e] = month(); assert.equal(e.title, 'Added ORCA planning to Skylane beta fast'); assert.deepEqual(e.facts, ['Uses gridi lookups']);
});

test('a reply with the wrong shape is rejected, not stored', async () => {
  for (const bad of [{ log: true, type: 'nonsense', title: 'A fine long title', facts: [] }, { log: true, type: 'fixed', title: 'short', facts: [] }]) {
    behave = () => ({ status: 200, body: reply(bad) }); await run(); assert.ok(!fs.existsSync(path.join(tmp, 'memory', '2026-12.json')));
  }
});

test('at most MAX_ACTIVITIES per run, newest first; the rest wait and the cursor stays', async () => {
  world.commits.skylane = ['01', '02', '03'].map((d) => commit(d.repeat(20), `work ${d}`, `2026-12-${d}T10:00:00Z`));
  await run({ MAX_ACTIVITIES: '2' }); assert.deepEqual(month().map((e) => e.date), ['2026-12-02', '2026-12-03']); assert.equal(state().lastRun, null);
  await run({ MAX_ACTIVITIES: '2' }); assert.equal(month().length, 3); assert.notEqual(state().lastRun, null);
});

test('the first run looks back BACKFILL_DAYS; later runs start two days before the last run', async () => {
  await run({ BACKFILL_DAYS: '30' }); assert.ok(ghPaths.some((p) => p.includes('since=2026-11-10T12%3A00%3A00.000Z') || p.includes('since=2026-11-10T12:00:00.000Z')));
  ghPaths = []; await run({ NOW: '2026-12-20T12:00:00Z' }); assert.ok(ghPaths.some((p) => p.includes('2026-12-08T12')));
});

test('--apply puts saved entries on top of the files as they are now, without Gemini or GitHub', async () => {
  await run(); const added = JSON.parse(fs.readFileSync(path.join(tmp, 'added.json'), 'utf8')); assert.equal(added.length, 1);
  const f = path.join(tmp, 'memory', '2026-12.json'); fs.rmSync(f); fs.writeFileSync(f, fmt.serializeMonth([fmt.cleanEntry({ id: 'manual-x1', date: '2026-12-03', type: 'win', title: 'Won something', created: NOW })]));
  const n = prompts.length; const r = await run({}, ['--apply', path.join(tmp, 'added.json')]); assert.equal(r.code, 0); assert.equal(prompts.length, n);
  assert.deepEqual(month().map((e) => e.id), ['manual-x1', 'commits:KayzR1/skylane:2026-12-08']);
});

test('DRY_RUN prints and writes nothing', async () => {
  const r = await run({ DRY_RUN: '1' }); assert.equal(r.code, 0); assert.match(r.out, /Dry run: 1 entries/); assert.ok(!fs.existsSync(path.join(tmp, 'memory')));
});

// ---------- the commit step ----------
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const ident = (cwd, name) => { git(cwd, 'config', 'user.name', name); git(cwd, 'config', 'user.email', `${name}@example.com`); };

test('commit step: an edit from /admin while the capture runs is kept, and the new entry still lands', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'memgit-')); const remote = path.join(base, 'remote.git'), runner = path.join(base, 'runner'), admin = path.join(base, 'admin');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote); git(base, 'clone', '-q', remote, runner); ident(runner, 'runner'); git(runner, 'checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(runner, 'memory')); const older = fmt.cleanEntry({ id: 'manual-old1', date: '2026-12-01', type: 'win', title: 'Won a thing', created: NOW });
  fs.writeFileSync(path.join(runner, 'memory', '2026-12.json'), fmt.serializeMonth([older])); git(runner, 'add', '-A'); git(runner, 'commit', '-qm', 'start'); git(runner, 'push', '-q', '-u', 'origin', 'main');
  git(base, 'clone', '-q', remote, admin); ident(admin, 'admin');
  // the capture has written its entry, but you edit in /admin before it pushes
  const fresh = fmt.cleanEntry({ id: 'pr:KayzR1/skylane#7', date: '2026-12-08', type: 'shipped', title: 'A grid collision check', repo: 'KayzR1/skylane', source: 'github', created: NOW });
  const added = path.join(base, 'added.json'); fs.writeFileSync(added, JSON.stringify([fresh]));
  fs.writeFileSync(path.join(runner, 'memory', '2026-12.json'), fmt.serializeMonth([older, fresh]));
  fs.writeFileSync(path.join(admin, 'memory', '2026-12.json'), fmt.serializeMonth([{ ...older, title: 'My own words', edited: true }])); git(admin, 'commit', '-qam', 'Edit memory entry'); git(admin, 'push', '-q', 'origin', 'main');
  const out = execFileSync('bash', [path.join(repoRoot, 'scripts/memory/commit-and-push.sh')], { cwd: runner, encoding: 'utf8', env: { ...process.env, CODE: repoRoot, ADDED_FILE: added } });
  assert.match(out, /Push rejected/); assert.match(out, /Pushed\./);
  const check = path.join(base, 'check'); git(base, 'clone', '-q', remote, check);
  const entries = fmt.parseMonth(fs.readFileSync(path.join(check, 'memory', '2026-12.json'), 'utf8'));
  assert.equal(entries.find((e) => e.id === 'manual-old1').title, 'My own words'); assert.ok(entries.some((e) => e.id === 'pr:KayzR1/skylane#7'));
  assert.deepEqual(git(check, 'log', '--format=%s').split('\n'), ['Update memory', 'Edit memory entry', 'start']);
  fs.rmSync(base, { recursive: true, force: true });
});

test('commit step: nothing to commit says so and pushes nothing', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'memgit-')); const remote = path.join(base, 'remote.git'), runner = path.join(base, 'runner');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote); git(base, 'clone', '-q', remote, runner); ident(runner, 'runner'); git(runner, 'checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(runner, 'memory')); fs.writeFileSync(path.join(runner, 'memory', 'state.json'), '{}\n'); git(runner, 'add', '-A'); git(runner, 'commit', '-qm', 'start'); git(runner, 'push', '-q', '-u', 'origin', 'main');
  assert.match(execFileSync('bash', [path.join(repoRoot, 'scripts/memory/commit-and-push.sh')], { cwd: runner, encoding: 'utf8', env: { ...process.env, CODE: repoRoot } }), /No changes\./);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a day is your day, not UTC\'s: a commit at 8:30 pm New York time on the 7th is the 7th, even though it is the 8th in UTC', async () => {
  world.commits.skylane = [commit('b'.repeat(40), 'Late night grid fix', '2026-12-08T01:30:00Z')];
  const r = await run(); assert.equal(r.code, 0, r.out); const [e] = month(); assert.equal(e.date, '2026-12-07'); assert.equal(e.id, 'commits:KayzR1/skylane:2026-12-07');
});
