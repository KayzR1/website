// Run: node --test tests/projects.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, repoRoot, gitSha, ALLOWED } from './support.mjs';
import { linkedinText } from '../scripts/linkedin.mjs';
import { projectItem } from '../scripts/projects-html.mjs';

const require = createRequire(import.meta.url);
const pf = require('../api/_lib/projects-format');
const { seal } = require('../api/_lib/crypto');
const original = fs.readFileSync(path.join(repoRoot, 'projects.json'), 'utf8');
let mock, site, jar;
const file = () => JSON.parse(mock.files.site.get('projects.json'));
const get = async () => (await api(site, jar, '/api/projects')).json();
const save = async (mutate, extra = {}) => {
  const cur = await get(); const projects = cur.projects.map((p) => ({ ...p })); mutate(projects);
  const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects, ...extra });
  return { status: r.status, body: await r.json() };
};
const find = (ps, slug) => ps.find((p) => p.slug === slug);
const writesToProjects = () => mock.writes().filter((w) => w.path === 'projects.json');

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { mock.put('site', 'projects.json', original); mock.beforeWrite = null; mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('reading', () => {
  it('needs a signed-in session', async () => {
    const r = await fetch(`${site.url}/api/projects`); assert.equal(r.status, 401);
  });
  it('lists the projects with the file version and the site origin, and nothing secret', async () => {
    const d = await get();
    assert.equal(d.sha, gitSha(original)); assert.equal(d.origin, site.origin); assert.equal(d.projects.length, 6);
    assert.deepEqual(d.projects.map((p) => p.slug), file().projects.map((p) => p.slug));
    assert.ok(d.projects.every((p) => p.hidden === false && p.new === false));
    assert.doesNotMatch(JSON.stringify(d), /ghu_|ghr_|secret/i);
  });
  it('only the owner: a different GitHub user id is refused', async () => {
    const c = `__Host-admin_session=${seal({ uid: 1234, login: 'someone', at: 'x', rt: 'x', ate: Date.now() + 1e6, rte: Date.now() + 1e9, sexp: Date.now() + 1e6 }, site.secret, 'session')}`;
    const r = await fetch(`${site.url}/api/projects`, { headers: { cookie: c } }); assert.ok(r.status === 401 || r.status === 403); assert.equal(writesToProjects().length, 0);
  });
});

describe('forged requests change nothing', () => {
  const body = () => ({ action: 'save', sha: gitSha(original), projects: file().projects.map((p) => ({ ...p, name: 'Hacked' })) });
  const attempts = {
    'no Origin': { origin: undefined }, 'wrong Origin': { origin: 'https://evil.example' }, 'cross-site fetch': { 'sec-fetch-site': 'cross-site' },
    'missing X-Admin': { 'x-admin': undefined }, 'form content type': { 'content-type': 'text/plain' },
  };
  for (const [name, h] of Object.entries(attempts)) it(name, async () => {
    const headers = { cookie: jar.header(), origin: site.origin, 'content-type': 'application/json', 'x-admin': '1', ...h };
    for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
    const r = await fetch(`${site.url}/api/projects`, { method: 'POST', headers, body: JSON.stringify(body()) });
    assert.ok([403, 415].includes(r.status), String(r.status)); assert.equal(mock.files.site.get('projects.json'), original); assert.equal(writesToProjects().length, 0);
  });
  it('no session', async () => {
    const r = await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify(body()) });
    assert.equal(r.status, 401); assert.equal(writesToProjects().length, 0);
  });
  it('cross-site read, and PUT/DELETE', async () => {
    assert.equal((await fetch(`${site.url}/api/projects`, { headers: { cookie: jar.header(), 'sec-fetch-site': 'cross-site' } })).status, 403);
    for (const method of ['PUT', 'DELETE', 'PATCH']) assert.equal((await fetch(`${site.url}/api/projects`, { method, headers: { cookie: jar.header(), origin: site.origin } })).status, 405);
  });
});

describe('saving', () => {
  it('edits name, links and both blurbs, and keeps everything else exactly as it was', async () => {
    const r = await save((ps) => { Object.assign(find(ps, 'ember'), { name: 'Ember 2', url: 'https://example.com/ember', live: '', website: 'A new website blurb for Ember.', readme: 'a new readme line for Ember.' }); });
    assert.equal(r.status, 200); assert.equal(r.body.changed, true);
    const f = file(), before = JSON.parse(original);
    const e = find(f.projects, 'ember');
    assert.deepEqual({ name: e.name, url: e.url, live: e.live, website: e.website, readme: e.readme, repo: e.repo }, { name: 'Ember 2', url: 'https://example.com/ember', live: null, website: 'A new website blurb for Ember.', readme: 'a new readme line for Ember.', repo: 'ruthwik-dhama/ember' });
    assert.deepEqual(f.known, before.known); assert.deepEqual(f.readme_order, before.readme_order);
    for (const p of before.projects.filter((p) => p.slug !== 'ember')) assert.deepEqual(find(f.projects, p.slug), p);
    assert.equal(r.body.sha, gitSha(mock.files.site.get('projects.json')));
  });
  it('saving with no edits writes nothing', async () => {
    const r = await save(() => {}); assert.equal(r.body.changed, false); assert.equal(writesToProjects().length, 0); assert.equal(mock.files.site.get('projects.json'), original);
  });
  it('the file stays in the same format (2 spaces, trailing newline)', async () => {
    await save((ps) => { find(ps, 'frank').name = 'Frank!'; });
    const t = mock.files.site.get('projects.json'); assert.ok(t.endsWith('}\n')); assert.equal(t, JSON.stringify(JSON.parse(t), null, 2) + '\n');
  });
  it('reorders: the Projects page follows the saved order', async () => {
    await save((ps) => { ps.reverse(); }); site.rebuildNow();
    const html = fs.readFileSync(path.join(site.dir, 'projects.html'), 'utf8');
    const order = [...html.matchAll(/<li id="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, JSON.parse(original).projects.map((p) => p.slug).reverse());
  });
  it('hides and unhides: gone from the page and the sitemap-free list, still in the file and still known', async () => {
    await save((ps) => { find(ps, 'frank').hidden = true; find(ps, 'ember').hidden = true; }); site.rebuildNow();
    let html = fs.readFileSync(path.join(site.dir, 'projects.html'), 'utf8');
    assert.doesNotMatch(html, /id="frank"|id="ember"|justtextfrank/); assert.match(html, /content="Skylane, skylaneDAA, Heelsville and swiftVision: the autonomous/);
    assert.equal(find(file().projects, 'frank').hidden, true); assert.deepEqual(file().known, JSON.parse(original).known);
    assert.equal((await get()).projects.filter((p) => p.hidden).length, 2);
    await save((ps) => { find(ps, 'frank').hidden = false; find(ps, 'ember').hidden = false; }); site.rebuildNow();
    html = fs.readFileSync(path.join(site.dir, 'projects.html'), 'utf8'); assert.match(html, /id="frank"/);
    assert.equal(mock.files.site.get('projects.json'), original);
  });
  it('deletes: removed from the file and README order, and the repo can never come back', async () => {
    const data = JSON.parse(original); data.known = data.known.filter((k) => k !== 'ruthwik-dhama/ember'); mock.put('site', 'projects.json', JSON.stringify(data, null, 2) + '\n');
    await save((ps) => { ps.splice(ps.findIndex((p) => p.slug === 'ember'), 1); ps.splice(ps.findIndex((p) => p.slug === 'frank'), 1); });
    const f = file();
    assert.deepEqual(f.projects.map((p) => p.slug), ['skylane', 'skylanedaa', 'heelsville', 'swiftvision']);
    assert.ok(f.known.includes('ruthwik-dhama/ember')); assert.ok(!f.readme_order.includes('ember') && !f.readme_order.includes('frank'));
  });
  it('the hourly sync never re-adds a hidden or a deleted project', async () => {
    await save((ps) => { find(ps, 'heelsville').hidden = true; ps.splice(ps.findIndex((p) => p.slug === 'swiftvision'), 1); });
    const repos = [['KayzR1/heelsville', 'heelsville'], ['KayzR1/swiftVision', 'swiftVision'], ['KayzR1/pallas', 'pallas']].map(([full_name, name]) => ({ name, full_name, private: false, fork: false, archived: false, html_url: `https://github.com/${full_name}`, homepage: '' }));
    const gh = await new Promise((ok) => { const s = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(q.url.includes('/repos?') ? repos : [])); }); s.listen(0, '127.0.0.1', () => ok(s)); });
    const copy = path.join(os.tmpdir(), `pj-${process.pid}.json`); fs.writeFileSync(copy, mock.files.site.get('projects.json'));
    const out = await new Promise((done) => execFile(process.execPath, [path.join(repoRoot, 'scripts/sync-projects.mjs')], { env: { ...process.env, GEMINI_API_KEY: 'k', PROJECTS_FILE: copy, GITHUB_API_URL: `http://127.0.0.1:${gh.address().port}` } }, (e, so, se) => done(so + se)));
    gh.close();
    assert.match(out, /No new repos/); assert.equal(fs.readFileSync(copy, 'utf8'), mock.files.site.get('projects.json'));
  });
});

describe('"new" and Reviewed', () => {
  const withNew = () => { const { data } = pf.addEntries(JSON.parse(original), [{ slug: 'pallas', name: 'Pallas', repo: 'KayzR1/newthing', url: 'https://github.com/KayzR1/newthing', live: null, website: 'Pallas does a thing for you.', readme: 'a thing that does a thing for you.' }]); mock.put('site', 'projects.json', pf.serialize(data)); };
  it('the sync marks what it adds as new, and the list shows it', async () => {
    withNew(); assert.equal(find((await get()).projects, 'pallas').new, true); assert.deepEqual(file().known.slice(-1), ['KayzR1/newthing']);
  });
  it('stays new until Reviewed is saved', async () => {
    withNew(); await save((ps) => { find(ps, 'pallas').name = 'Pallas!'; });
    assert.equal(find(file().projects, 'pallas').new, true);
    await save((ps) => { find(ps, 'pallas').new = false; });
    assert.equal('new' in find(file().projects, 'pallas'), false);
  });
  it('a save can never mark an ordinary project as new', async () => {
    await save((ps) => { find(ps, 'ember').new = true; }); assert.equal(mock.files.site.get('projects.json'), original);
  });
});

describe('what a save may not do', () => {
  it('cannot change repo, slug or the known list, or add a project', async () => {
    const r = await save((ps) => { Object.assign(find(ps, 'ember'), { repo: 'evil/repo', known: ['x'] }); ps.push({ slug: 'new-one', name: 'N', url: 'https://x.io', live: '', website: 'Some long enough text.', readme: 'some long enough text.' }); });
    assert.equal(r.status, 400); assert.equal(mock.files.site.get('projects.json'), original);
    const r2 = await save((ps) => { Object.assign(find(ps, 'ember'), { repo: 'evil/repo', slug: 'ember' }); });
    assert.equal(r2.status, 200); assert.equal(find(file().projects, 'ember').repo, 'ruthwik-dhama/ember'); assert.deepEqual(file().known, JSON.parse(original).known);
  });
  const bad = {
    'empty name': { name: '   ' }, 'long name': { name: 'x'.repeat(61) }, 'html in name': { name: '<script>alert(1)</script>' }, 'markdown in name': { name: 'a](https://evil)[b' },
    'javascript link': { url: 'javascript:alert(1)' }, 'data link': { url: 'data:text/html,<script>1</script>' }, 'ftp link': { url: 'ftp://x.io/a' }, 'link with space': { url: 'https://x.io/a b' },
    'link with paren': { url: 'https://x.io/a)b' }, 'long link': { url: 'https://x.io/' + 'a'.repeat(300) }, 'no link': { url: '' }, 'bad live link': { live: 'javascript:1' },
    'short blurb': { website: 'Short.' }, 'long blurb': { website: 'x'.repeat(1001) }, 'html in blurb': { website: 'Hello <img src=x onerror=alert(1)> world.' }, 'bracket in readme': { readme: 'see [this](https://evil.example) now.' },
    'control character': { website: 'A fine sentence.\u0007 Another one.' }, 'blurb is not text': { readme: { a: 1 } },
  };
  for (const [name, patch] of Object.entries(bad)) it(`rejects ${name}`, async () => {
    const r = await save((ps) => { Object.assign(find(ps, 'ember'), patch); });
    assert.equal(r.status, 400, JSON.stringify(r.body)); assert.equal(r.body.error, 'invalid'); assert.equal(mock.files.site.get('projects.json'), original);
  });
  it('rejects a list that is not a list, has repeats, or is too long', async () => {
    const cur = await get();
    for (const projects of ['nope', [cur.projects[0], cur.projects[0]], Array.from({ length: 101 }, () => cur.projects[0])]) {
      const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects }); assert.equal(r.status, 400);
    }
    assert.equal((await api(site, jar, '/api/projects', { action: 'nope', sha: cur.sha })).status, 400);
    assert.equal((await api(site, jar, '/api/projects', { action: 'save', projects: cur.projects })).status, 400);
    assert.equal(mock.files.site.get('projects.json'), original);
  });
  it('every project that is on the site today passes the rules', () => {
    const f = pf.applyEdit(JSON.parse(original), JSON.parse(original).projects); assert.deepEqual(f, JSON.parse(original));
  });
});

describe('conflicts (the hourly sync saving at the same time)', () => {
  it('refuses a save made from an older version and overwrites nothing', async () => {
    const cur = await get();
    const { data } = pf.addEntries(JSON.parse(original), [{ slug: 'pallas', name: 'Pallas', repo: 'KayzR1/newthing', url: 'https://github.com/KayzR1/newthing', live: null, website: 'Pallas does a thing for you.', readme: 'a thing that does a thing for you.' }]);
    mock.put('site', 'projects.json', pf.serialize(data)); const synced = mock.files.site.get('projects.json');
    const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects: cur.projects.map((p) => ({ ...p, name: 'Mine' })) });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, 'conflict'); assert.equal(mock.files.site.get('projects.json'), synced); assert.equal(writesToProjects().length, 0);
  });
  it('catches a change that lands between the server reading the file and writing it', async () => {
    const cur = await get(); let changed = false;
    mock.beforeWrite = (key, p) => { if (!changed && p === 'projects.json') { changed = true; mock.put('site', 'projects.json', original.replace('Skylane', 'Skylane (edited on GitHub)')); } };
    const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects: cur.projects.map((p) => ({ ...p, name: p.slug === 'ember' ? 'Mine' : p.name })) });
    assert.equal(r.status, 409); assert.match(mock.files.site.get('projects.json'), /Skylane \(edited on GitHub\)/); assert.ok(!/"Mine"/.test(mock.files.site.get('projects.json')));
  });
});

describe('the build and the LinkedIn text', () => {
  it('escapes anything hostile that is already in projects.json', () => {
    const d = JSON.parse(original); Object.assign(d.projects[0], { name: '<img src=x onerror=alert(1)>', website: '"><script>alert(1)</script>', url: 'https://x.io/?a="b"' });
    mock.put('site', 'projects.json', JSON.stringify(d)); site.rebuildNow();
    const html = fs.readFileSync(path.join(site.dir, 'projects.html'), 'utf8');
    assert.doesNotMatch(html, /<img src=x|<script>alert/); assert.match(html, /&lt;img src=x/);
  });
  it('the admin and the build produce the same list markup', () => {
    const d = JSON.parse(original); site.rebuildNow();
    const html = fs.readFileSync(path.join(site.dir, 'projects.html'), 'utf8');
    assert.ok(html.includes(d.projects.map(projectItem).join('\n')));
  });
  it('LinkedIn text has the name, blurb and links, and only links that exist', () => {
    const p = JSON.parse(original).projects[0];
    assert.equal(linkedinText(p, 'https://kartavyahirani.com'), `New project: Skylane\n\n${p.website}\n\nCode: https://github.com/KayzR1/skylane\nTry it: https://kayzr1.github.io/skylane/\nOn my site: https://kartavyahirani.com/projects.html#skylane`);
    assert.doesNotMatch(linkedinText({ ...p, live: null }), /Try it/);
  });
});
