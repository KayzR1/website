// Run: node --test tests/home.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, repoRoot, gitSha, PROFILE_README } from './support.mjs';
import { homeCopy } from '../scripts/home-html.mjs';

const require = createRequire(import.meta.url);
const hf = require('../api/_lib/home-format');
const original = fs.readFileSync(path.join(repoRoot, 'home.json'), 'utf8');
const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
const CURRENTLY = 'building Frank and Skylane · exploring defense tech and autonomous drones';
let mock, site, jar;

const get = async () => (await api(site, jar, '/api/home')).json();
const post = async (body) => { const r = await api(site, jar, '/api/home', body); return { status: r.status, body: await r.json() }; };
const paragraphs = () => JSON.parse(mock.files.site.get('home.json')).paragraphs;
const readme = () => mock.files.profile.get('README.md');

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => { mock.put('site', 'home.json', original); mock.put('profile', 'README.md', PROFILE_README); mock.contentsDenied.clear(); mock.log.length = 0; jar = (await signIn(site, mock)).jar; });

describe('the current wording is imported exactly, and nothing changes until you edit it', () => {
  it('home.json holds exactly the paragraphs that index.html shows now', () => {
    const shown = [...indexHtml.match(/<!-- home:start -->\n([\s\S]*?)\n\s*<!-- home:end -->/)[1].matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]);
    assert.deepEqual(JSON.parse(original).paragraphs, shown);
    assert.deepEqual(shown, ['I’m Kartavya. I study applied math and computer science at UNC Chapel Hill.', 'I build agents, drones and software that works on its own.', 'If you’re building something, say hi.']);
  });
  it('building leaves index.html byte for byte as it is', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
    fs.cpSync(repoRoot, dir, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p) });
    execFileSync('node', ['scripts/build.mjs'], { cwd: dir, stdio: 'pipe' });
    assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), indexHtml);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('the tab shows the paragraphs and the Currently line exactly as they are, with the limits', async () => {
    const d = await get();
    assert.deepEqual(d.site.paragraphs, JSON.parse(original).paragraphs); assert.equal(d.site.sha, gitSha(original));
    assert.equal(d.readme.currently, CURRENTLY); assert.equal(d.readme.sha, gitSha(PROFILE_README));
    assert.deepEqual(d.limits, hf.LIMITS);
    assert.equal(mock.writes().length, 0); // opening the tab writes nothing
  });
  it('saving the same text changes nothing and writes nothing', async () => {
    const d = await get();
    const a = await post({ action: 'saveSite', sha: d.site.sha, paragraphs: d.site.paragraphs }); assert.equal(a.body.changed, false);
    const b = await post({ action: 'saveReadme', sha: d.readme.sha, currently: d.readme.currently }); assert.equal(b.body.changed, false);
    assert.equal(mock.writes().length, 0);
  });
});

describe('the home page text', () => {
  it('saves to home.json and the build puts it on the home page, changing nothing else in the file', async () => {
    const d = await get(); const next = ['First paragraph & more.', 'Second.'];
    const r = await post({ action: 'saveSite', sha: d.site.sha, paragraphs: next }); assert.equal(r.status, 200); assert.equal(r.body.changed, true);
    assert.deepEqual(paragraphs(), next); assert.equal(mock.writes().length, 1); assert.equal(mock.writes()[0].path, 'home.json');
    site.rebuildNow(); const html = await (await fetch(site.url + '/')).text();
    assert.ok(html.includes(homeCopy(next))); assert.match(html, /<p>First paragraph &amp; more\.<\/p>/);
    assert.equal(html.replace(/<!-- home:start -->[\s\S]*?<!-- home:end -->/, ''), indexHtml.replace(/<!-- home:start -->[\s\S]*?<!-- home:end -->/, ''));
  });
  it('shows text as text: nothing typed can become markup', () => {
    assert.equal(homeCopy(['a & b "c"']), '      <p>a &amp; b "c"</p>');
    assert.throws(() => hf.paragraphs(['hello <script>alert(1)</script>']), /plain text/);
  });
  it('enforces the limits and plain text', async () => {
    const d = await get(); const sha = d.site.sha;
    const bad = [[[], 'at least one'], [Array(6).fill('x'), 'up to 5'], [['x'.repeat(281)], 'up to 280'], [[''], 'cannot be empty'], [['   '], 'cannot be empty'], [['two\nlines'], 'one line'], [['tab\u0000nul'], 'one line'], [['a <b> c'], 'plain text'], [[5], 'must be text'], ['not a list', 'at least one']];
    for (const [paragraphsIn, msg] of bad) { const r = await post({ action: 'saveSite', sha, paragraphs: paragraphsIn }); assert.equal(r.status, 400, msg); assert.match(r.body.message, new RegExp(msg), msg); }
    assert.equal((await post({ action: 'saveSite', sha, paragraphs: ['x'.repeat(280)] })).status, 200); // exactly the limit is fine
    assert.equal(mock.writes().length, 1);
  });
  it('checks the file version: a change on GitHub since you opened it is never overwritten', async () => {
    const d = await get(); mock.put('site', 'home.json', hf.serializeHome(['Changed elsewhere.']));
    const r = await post({ action: 'saveSite', sha: d.site.sha, paragraphs: ['Mine.'] }); assert.equal(r.status, 409); assert.equal(r.body.error, 'conflict');
    assert.deepEqual(paragraphs(), ['Changed elsewhere.']); assert.equal(mock.writes().length, 0);
    mock.beforeWrite = () => mock.put('site', 'home.json', hf.serializeHome(['Sneaked in.'])); // changed between the check and the write
    const d2 = await get(); const r2 = await post({ action: 'saveSite', sha: d2.site.sha, paragraphs: ['Mine again.'] }); mock.beforeWrite = null;
    assert.equal(r2.status, 409); assert.deepEqual(paragraphs(), ['Sneaked in.']);
  });
  it('refuses a missing or bad file version', async () => {
    for (const sha of [undefined, 'abc', 5, 'g'.repeat(40)]) assert.equal((await post({ action: 'saveSite', sha, paragraphs: ['x'] })).status, 400);
  });
});

describe('the Currently line in the GitHub README', () => {
  it('changes only that line, and the rest of the README stays byte for byte', async () => {
    const d = await get(); const r = await post({ action: 'saveReadme', sha: d.readme.sha, currently: 'building Frank · reading about drones' });
    assert.equal(r.status, 200); assert.equal(r.body.changed, true);
    assert.equal(readme(), PROFILE_README.replace(CURRENTLY, 'building Frank · reading about drones'));
    assert.equal(mock.writes().length, 1); assert.equal(mock.writes()[0].repo, 'KayzR1/KayzR1'); assert.equal(mock.writes()[0].path, 'README.md');
  });
  it('keeps the project list, the markers and a Windows line ending as they were', async () => {
    const crlf = PROFILE_README.replace(/\n/g, '\r\n'); mock.put('profile', 'README.md', crlf);
    const d = await get(); assert.equal(d.readme.currently, CURRENTLY);
    await post({ action: 'saveReadme', sha: d.readme.sha, currently: 'new words' });
    assert.equal(readme(), crlf.replace(CURRENTLY, 'new words'));
  });
  it('enforces the limit and plain text (the README is Markdown)', async () => {
    const d = await get(); const sha = d.readme.sha;
    for (const [text, msg] of [['', 'cannot be empty'], ['x'.repeat(201), 'up to 200'], ['a\nb', 'one line'], ['see [this](https://x.example)', 'plain text'], ['**bold**', 'plain text'], ['`code`', 'plain text'], ['<b>x</b>', 'plain text'], ['back\\slash', 'plain text'], [7, 'must be text']]) {
      const r = await post({ action: 'saveReadme', sha, currently: text }); assert.equal(r.status, 400, String(text)); assert.match(r.body.message, new RegExp(msg), String(text));
    }
    assert.equal(readme(), PROFILE_README); assert.equal(mock.writes().length, 0);
  });
  it('accepts normal punctuation, including the dot between items', async () => {
    const d = await get(); const t = "building Frank & Skylane · exploring defense tech (and drones) - it's fun!";
    assert.equal((await post({ action: 'saveReadme', sha: d.readme.sha, currently: t })).status, 200); assert.ok(readme().includes(`**Currently:** ${t}\n`));
  });
  it('checks the file version, so an update from the daily README job is never overwritten', async () => {
    const d = await get(); mock.put('profile', 'README.md', PROFILE_README + '\nedited elsewhere\n');
    const r = await post({ action: 'saveReadme', sha: d.readme.sha, currently: 'mine' }); assert.equal(r.status, 409); assert.equal(r.body.error, 'conflict');
    assert.ok(readme().endsWith('edited elsewhere\n')); assert.equal(mock.writes().length, 0);
  });
  it('says so and refuses to guess when the README has no single Currently line', async () => {
    for (const text of ['# Hi\n\nNothing here.\n', `${PROFILE_README}\n**Currently:** twice\n`]) {
      mock.put('profile', 'README.md', text); const d = await get(); assert.match(d.readme.problem, /single "\*\*Currently:\*\*" line/); assert.ok(d.site.paragraphs.length);
      assert.equal((await post({ action: 'saveReadme', sha: gitSha(text), currently: 'x' })).status, 422); assert.equal(readme(), text);
    }
  });
  it('when the app cannot reach the profile repo, the home page part still works and the message says what to do', async () => {
    mock.contentsDenied.add('KayzR1/KayzR1'); const d = await get();
    assert.match(d.readme.problem, /added to the GitHub App's installation/); assert.ok(d.site.sha);
    assert.equal((await post({ action: 'saveSite', sha: d.site.sha, paragraphs: ['Still works.'] })).status, 200);
    assert.notEqual((await post({ action: 'saveReadme', sha: gitSha(PROFILE_README), currently: 'x' })).status, 200);
  });
});

describe('who and how', () => {
  it('needs a signed-in session', async () => {
    assert.equal((await fetch(`${site.url}/api/home`)).status, 401);
    const r = await fetch(`${site.url}/api/home`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ action: 'saveSite' }) }); assert.equal(r.status, 401);
  });
  it('refuses a wrong Origin, content type and missing admin header, and cross-site reads', async () => {
    const d = await get();
    for (const [extra, status] of [[{ origin: 'https://evil.example' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'x-admin': '' }, 403]]) {
      assert.equal((await api(site, jar, '/api/home', { action: 'saveSite', sha: d.site.sha, paragraphs: ['x'] }, extra)).status, status);
    }
    assert.equal((await api(site, jar, '/api/home', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal(mock.writes().length, 0);
  });
  it('only does what it says: unknown actions are refused, and it only ever writes home.json and the README', async () => {
    assert.equal((await post({ action: 'delete', path: 'index.html' })).status, 400);
    assert.equal((await post({ action: 'saveSite', sha: (await get()).site.sha, paragraphs: ['ok'], path: 'index.html', repo: 'x/y' })).status, 200);
    assert.deepEqual(mock.writes().map((w) => `${w.repo}:${w.path}`), ['KayzR1/website:home.json']);
  });
});
