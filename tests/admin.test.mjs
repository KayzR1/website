// Run: node --test tests/
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, Jar, repoRoot, FIXTURE_NOTES, gitSha, CLIENT_SECRET, ALLOWED } from './support.mjs';
import { render, renderBody, inline, safeHref } from '../scripts/markdown.mjs';

const require = createRequire(import.meta.url);
const { seal, open } = require('../api/_lib/crypto');
const fmt = require('../api/_lib/note-format');
const SESSION = '__Host-admin_session', OAUTH = '__Host-admin_oauth';

let mock, site;
const seen = [], consoleLines = [];
const realFetch = globalThis.fetch;
const origConsole = { log: console.log, error: console.error, warn: console.warn };
const originalNotes = () => Object.fromEntries(fs.readdirSync(FIXTURE_NOTES).filter((f) => f.endsWith('.md')).map((f) => [`notes/${f}`, fs.readFileSync(path.join(FIXTURE_NOTES, f), 'utf8')]));
const note = (title, date, body) => fmt.serialize({ title, date, body });
const reset = () => { mock.files.site.clear(); mock.files.drafts.clear(); for (const [p, t] of Object.entries(originalNotes())) mock.put('site', p, t); mock.user = { id: ALLOWED, login: 'KayzR1' }; mock.failRevoke = false; mock.accessTtl = 28800; mock.refreshDelayMs = 0; mock.tokens.clear(); mock.refresh.clear(); mock.grants.length = 0; };
const sessionOf = (jar) => open(jar.get(SESSION), site.secret, 'session');
const withSession = (over) => `${SESSION}=${seal({ uid: ALLOWED, login: 'KayzR1', at: 'ghu_none', rt: 'ghr_none', ate: Date.now() + 36e5, rte: Date.now() + 36e8, sexp: Date.now() + 36e5, ...over }, site.secret, 'session')}`;
const good = async () => (await signIn(site, mock)).jar;
const post = (jar, body, extra) => api(site, jar, '/api/notes', body, extra);
const allWrites = [];

before(async () => {
  mock = await startMock(); site = await startSite(mock, { buildDelayMs: 50 });
  globalThis.fetch = async (...a) => { // record only what the browser-facing site sends back
    const r = await realFetch(...a);
    if (String(a[0]).startsWith(site.url)) { const c = r.clone(); seen.push({ url: String(a[0]), headers: [...c.headers].filter(([k]) => k !== 'set-cookie'), body: await c.text() }); }
    return r;
  };
  for (const k of Object.keys(origConsole)) console[k] = (...x) => consoleLines.push(x.map(String).join(' '));
});
after(async () => { Object.assign(console, origConsole); globalThis.fetch = realFetch; await site.close(); await mock.close(); });
beforeEach(() => { allWrites.push(...mock.writes()); mock.log.length = 0; reset(); });

describe('sign-in', () => {
  it('shows only a sign-in page when signed out', async () => {
    const r = await realFetch(`${site.url}/admin`); const t = await r.text();
    assert.equal(r.status, 200); assert.match(t, /Sign in with GitHub/); assert.match(t, /href="\/api\/auth\/login"/); assert.doesNotMatch(t, /app\.js/);
  });
  it('says "not set up" instead of crashing when env vars are missing', async () => {
    const keep = process.env.GITHUB_APP_CLIENT_ID; delete process.env.GITHUB_APP_CLIENT_ID;
    assert.equal((await realFetch(`${site.url}/admin`)).status, 503); assert.equal((await realFetch(`${site.url}/api/notes`)).status, 503);
    process.env.GITHUB_APP_CLIENT_ID = keep;
  });
  it('login sends state + PKCE S256 and sets a hardened one-use cookie', async () => {
    const r = await realFetch(`${site.url}/api/auth/login`, { redirect: 'manual' });
    const u = new URL(r.headers.get('location'));
    assert.equal(r.status, 302); assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('code_challenge').length, 43); assert.ok(u.searchParams.get('state').length >= 40);
    assert.equal(u.searchParams.get('redirect_uri'), `${site.origin}/api/auth/callback`);
    const c = r.headers.getSetCookie()[0];
    assert.match(c, /^__Host-admin_oauth=/); for (const f of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', 'Max-Age=600']) assert.ok(c.includes(f), f); assert.doesNotMatch(c, /Domain=/i);
  });
  it('signs in the right user: hardened session cookie, editor served', async () => {
    const { jar, res } = await signIn(site, mock);
    assert.equal(res.status, 302); assert.equal(res.headers.get('location'), '/admin');
    const raw = res.headers.getSetCookie().find((c) => c.startsWith(SESSION));
    for (const f of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax']) assert.ok(raw.includes(f), f); assert.doesNotMatch(raw, /Domain=/i);
    assert.ok(!raw.includes('ghu_') && !raw.includes('ghr_'), 'cookie must be encrypted');
    const page = await realFetch(`${site.url}/admin`, { headers: { cookie: jar.header() } }); const t = await page.text();
    assert.match(t, /\/admin\/app\.js/); const me = await (await api(site, jar, '/api/notes?op=me')).json();
    assert.deepEqual([me.user.login, me.user.id], ['KayzR1', ALLOWED]);
  });
  it('rejects the wrong GitHub user: no cookie, grant revoked', async () => {
    mock.user = { id: 4242, login: 'someone-else' };
    const { jar, res } = await signIn(site, mock);
    assert.equal(res.status, 403); assert.equal(jar.get(SESSION), undefined); assert.equal(mock.grants.length, 1);
    assert.equal((await api(site, jar, '/api/notes?op=list')).status, 401);
    const page = await (await realFetch(`${site.url}/admin`, { headers: { cookie: jar.header() } })).text(); assert.match(page, /Sign in with GitHub/);
  });
  it('rejects a mismatched state, a missing state cookie, and a cancelled sign-in', async () => {
    let jar = new Jar(); let r = await realFetch(`${site.url}/api/auth/login`, { redirect: 'manual' }); jar.take(r);
    const cb = new URL((await realFetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location'));
    cb.searchParams.set('state', 'forged'); r = await realFetch(cb, { redirect: 'manual', headers: { cookie: jar.header() } }); jar.take(r);
    assert.equal(r.status, 400); assert.equal(jar.get(SESSION), undefined);
    const cb2 = new URL(cb); r = await realFetch(cb2, { redirect: 'manual' }); assert.equal(r.status, 400);
    r = await realFetch(`${site.url}/api/auth/callback?error=access_denied`, { redirect: 'manual' }); assert.equal(r.status, 400);
  });
  it('rejects a PKCE verifier mismatch', async () => {
    const r = await realFetch(`${site.url}/api/auth/login`, { redirect: 'manual' }); const state = new URL(r.headers.get('location')).searchParams.get('state');
    const cb = (await realFetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
    const forged = `${OAUTH}=${seal({ state, verifier: 'attacker-verifier', exp: Date.now() + 6e4 }, site.secret, 'oauth')}`;
    const res = await realFetch(cb, { redirect: 'manual', headers: { cookie: forged } });
    assert.equal(res.status, 400); assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith(`${SESSION}=`) && !/Max-Age=0/.test(c)));
  });
  it('a sign-in code works once (replay fails)', async () => {
    const jar = new Jar(); let r = await realFetch(`${site.url}/api/auth/login`, { redirect: 'manual' }); jar.take(r);
    const cb = (await realFetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location'); const cookie = jar.header();
    assert.equal((await realFetch(cb, { redirect: 'manual', headers: { cookie } })).status, 302);
    assert.equal((await realFetch(cb, { redirect: 'manual', headers: { cookie } })).status, 400);
  });
  it('a session cookie cannot be used as an OAuth-state cookie, or the reverse', async () => {
    const jar = await good(); const as = `${OAUTH}=${jar.get(SESSION)}`;
    assert.equal((await realFetch(`${site.url}/api/auth/callback?code=x&state=y`, { redirect: 'manual', headers: { cookie: as } })).status, 400);
  });
});

describe('sessions', () => {
  it('no cookie, tampered, truncated and foreign-key cookies are refused', async () => {
    const jar = await good(); const v = jar.get(SESSION);
    for (const c of ['', `${SESSION}=${v.slice(0, -4)}AAAA`, `${SESSION}=${v.slice(0, 40)}`, `${SESSION}=garbage`, `${SESSION}=${seal({ uid: ALLOWED, sexp: Date.now() + 1e6, ate: Date.now() + 1e6, rte: Date.now() + 1e6 }, Buffer.alloc(32, 7).toString('base64'), 'session')}`]) {
      const r = await realFetch(`${site.url}/api/notes?op=list`, { headers: { cookie: c } }); assert.equal(r.status, 401, c.slice(0, 30));
    }
    assert.equal(mock.log.filter((l) => l.method === 'GET' && l.repo).length, 0, 'no GitHub call for a bad cookie');
  });
  it('checks the numeric user ID on every request, even with a genuine cookie', async () => {
    const r = await realFetch(`${site.url}/api/notes?op=me`, { headers: { cookie: withSession({ uid: 4242 }) } });
    assert.equal(r.status, 403); const pg = await realFetch(`${site.url}/admin`, { headers: { cookie: withSession({ uid: 4242 }) } }); assert.equal(pg.status, 403);
  });
  it('an expired session is refused and the page falls back to sign-in', async () => {
    const c = withSession({ sexp: Date.now() - 1000 });
    const r = await realFetch(`${site.url}/api/notes?op=me`, { headers: { cookie: c } }); assert.equal(r.status, 401); assert.equal((await r.json()).error, 'session_expired');
    assert.match(await (await realFetch(`${site.url}/admin`, { headers: { cookie: c } })).text(), /Sign in with GitHub/);
  });
  it('refreshes an expired access token and rotates the cookie', async () => {
    const jar = await good(); const s = sessionOf(jar); mock.expireAccess();
    const c = `${SESSION}=${seal({ ...s, ate: Date.now() - 1000 }, site.secret, 'session')}`;
    const r = await realFetch(`${site.url}/api/notes?op=list`, { headers: { cookie: c } });
    assert.equal(r.status, 200); const sc = r.headers.getSetCookie().find((x) => x.startsWith(SESSION)); assert.ok(sc && !/Max-Age=0/.test(sc));
    const next = open(sc.split(';')[0].split('=').slice(1).join('='), site.secret, 'session'); assert.notEqual(next.rt, s.rt); assert.equal(next.sexp, s.sexp, 'the 24h limit is not extended');
  });
  it('an expired refresh token ends the session', async () => {
    const jar = await good(); const s = sessionOf(jar);
    const r = await realFetch(`${site.url}/api/notes?op=list`, { headers: { cookie: `${SESSION}=${seal({ ...s, ate: 0, rte: Date.now() - 1 }, site.secret, 'session')}` } });
    assert.equal((await r.json()).error, 'session_expired');
  });
  it('simultaneous refreshes: one wins, the loser is not signed out and succeeds on retry', async () => {
    const jar = await good(); const s = sessionOf(jar); mock.refreshDelayMs = 60;
    const stale = new Jar(); stale.c.set(SESSION, seal({ ...s, ate: Date.now() - 1000 }, site.secret, 'session'));
    const rs = await Promise.all([api(site, stale, '/api/notes?op=list'), api(site, stale, '/api/notes?op=list'), api(site, stale, '/api/notes?op=list')]);
    const ok = rs.filter((r) => r.status === 200), lost = rs.filter((r) => r.status === 401);
    assert.equal(ok.length, 1); assert.equal(lost.length, 2);
    for (const r of lost) { assert.equal((await r.json()).error, 'refresh_failed'); assert.deepEqual(r.headers.getSetCookie(), [], 'a failed refresh must not clear the cookie'); }
    const winner = new Jar(); winner.take(ok[0]);
    assert.equal((await api(site, winner, '/api/notes?op=list')).status, 200, 'the retry carries the rotated cookie');
  });
  it('sign out revokes at GitHub, clears the cookie, and the old cookie stops working', async () => {
    const jar = await good(); const old = jar.header();
    assert.equal((await api(site, jar, '/api/auth/logout', {}, { origin: undefined })).status, 403, 'needs Origin');
    const r = await api(site, jar, '/api/auth/logout', {}); jar.take(r);
    assert.deepEqual(await r.json(), { ok: true, revoked: true }); assert.equal(jar.get(SESSION), undefined); assert.equal(mock.grants.length, 1);
    const again = await realFetch(`${site.url}/api/notes?op=list`, { headers: { cookie: old } }); assert.equal(again.status, 401);
  });
  it('sign out still clears the cookie when GitHub revoke fails, and says so', async () => {
    const jar = await good(); mock.failRevoke = true; const r = await api(site, jar, '/api/auth/logout', {}); jar.take(r);
    assert.equal((await r.json()).revoked, false); assert.equal(jar.get(SESSION), undefined);
  });
});

describe('forged requests', () => {
  const attempts = [
    ['no Origin', { origin: undefined }, 403], ['foreign Origin', { origin: 'https://evil.example' }, 403], ['Origin: null', { origin: 'null' }, 403],
    ['look-alike Origin', (s) => ({ origin: s.origin + '.evil.example' }), 403], ['cross-site fetch metadata', { 'sec-fetch-site': 'cross-site' }, 403],
    ['same-site (sibling domain) fetch metadata', { 'sec-fetch-site': 'same-site' }, 403],
    ['form content type', { 'content-type': 'application/x-www-form-urlencoded' }, 415], ['text/plain content type', { 'content-type': 'text/plain' }, 415],
    ['missing X-Admin header', { 'x-admin': undefined }, 403], ['oversized body (120 KB)', { big: true }, 413],
  ];
  for (const [name, extra, status] of attempts) {
    it(`rejects: ${name}`, async () => {
      const jar = await good(); const e = typeof extra === 'function' ? extra(site) : extra; const { big, ...hdr } = e;
      const body = JSON.stringify({ action: 'save', slug: 'x', title: 'X', date: '2026-01-01', body: e.big ? 'x'.repeat(120000) : 'x' });
      const headers = { cookie: jar.header(), origin: site.origin, 'content-type': 'application/json', 'x-admin': '1', ...hdr };
      for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
      const r = await realFetch(`${site.url}/api/notes`, { method: 'POST', headers, body });
      assert.equal(r.status, status); assert.equal(mock.writes().length, 0);
    });
  }
  it('rejects cross-site reads, and PUT/DELETE/PATCH', async () => {
    const jar = await good();
    assert.equal((await api(site, jar, '/api/notes?op=list', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
    for (const m of ['PUT', 'DELETE', 'PATCH']) assert.equal((await realFetch(`${site.url}/api/notes`, { method: m, headers: { cookie: jar.header(), origin: site.origin } })).status, 405);
    assert.equal(mock.writes().length, 0);
  });
  it('the /admin page itself still loads after GitHub redirects back (browser marks it cross-site)', async () => {
    const jar = await good(); const r = await realFetch(`${site.url}/admin`, { headers: { cookie: jar.header(), 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
    assert.equal(r.status, 200); assert.match(await r.text(), /app\.js/);
  });
  it('rejects a write with no session even with a perfect Origin', async () => {
    assert.equal((await post(new Jar(), { action: 'save', slug: 'x', title: 'X', date: '2026-01-01', body: 'x' })).status, 401); assert.equal(mock.writes().length, 0);
  });
  it('rejects non-object and malformed JSON', async () => {
    const jar = await good();
    for (const raw of ['[]', '"x"', '{bad', 'null']) {
      const r = await realFetch(`${site.url}/api/notes`, { method: 'POST', headers: { cookie: jar.header(), origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: raw });
      assert.equal(r.status, 400, raw);
    }
  });
});

describe('validation', () => {
  const base = { action: 'save', slug: 'ok-slug', title: 'Fine', date: '2026-05-01', body: 'text' };
  it('refuses bad slugs on every action', async () => {
    const jar = await good();
    const slugs = ['../x', '..', '../../.github/workflows/x', 'a/b', 'notes/x', 'A', 'Upper', 'a_b', 'a b', 'a--b', '-a', 'a-', '', 'x'.repeat(61), 'é', 'a.b', 'a.md', 'x%2e%2e', 'con\u0000', null, 42, ['a'], { a: 1 }, true];
    for (const slug of slugs) for (const action of ['save', 'publish', 'unpublish', 'delete']) {
      const r = await post(jar, { ...base, action, slug, from: 'new', kind: 'draft', sha: 'a'.repeat(40) });
      assert.equal(r.status, 400, `${action} ${JSON.stringify(slug)}`);
    }
    assert.equal(mock.writes().length, 0);
  });
  it('accepts a 60-character slug and refuses 61', async () => {
    const jar = await good();
    assert.equal((await post(jar, { ...base, slug: 'a'.repeat(60) })).status, 200); assert.equal((await post(jar, { ...base, slug: 'a'.repeat(61) })).status, 400);
  });
  it('refuses bad titles', async () => {
    const jar = await good();
    for (const title of ['', '   ', 'x'.repeat(121), 'two\nlines', 'a\r\ndate: 1999-01-01', 'tab\u0000', '\u2028', null, 7, []]) assert.equal((await post(jar, { ...base, title })).status, 400, JSON.stringify(title));
    assert.equal(mock.writes().length, 0);
  });
  it('refuses impossible and malformed dates, accepts real ones', async () => {
    const jar = await good();
    for (const date of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-10', '2026-12-32', '2026-12-00', '2026-1-1', '26-01-01', 'abcd', '', '2026', '1969-12', '2101-01', '2026-12-01T00:00', '2026-12-01 ', null, 20261201, ['2026-12-01']]) assert.equal((await post(jar, { ...base, date })).status, 400, JSON.stringify(date));
    for (const date of ['2024-02-29', '2026-12', '1970-01', '2100-12-31']) assert.equal((await post(jar, { ...base, slug: 'd' + date.replace(/-/g, ''), date })).status, 200, date);
  });
  it('refuses bad bodies; enforces the size cap on bytes; requires a body to publish', async () => {
    const jar = await good();
    for (const body of ['a\u0000b', '\u0007', null, 5, {}]) assert.equal((await post(jar, { ...base, body })).status, 400, JSON.stringify(body));
    assert.equal((await post(jar, { ...base, body: 'x'.repeat(50000) })).status, 200);
    assert.equal((await post(jar, { ...base, body: 'x'.repeat(50001) })).status, 400);
    assert.equal((await post(jar, { ...base, body: 'é'.repeat(25001) })).status, 400, 'bytes, not characters');
    assert.equal((await post(jar, { ...base, action: 'publish', from: 'new', body: '   ' })).status, 400);
  });
  it('only ever writes notes/<slug>.md and drafts/<slug>.md, whatever the client adds', async () => {
    const jar = await good();
    await post(jar, { ...base, repo: 'KayzR1/other', path: '../../.github/workflows/pwn.yml', branch: 'evil', owner: 'x', dir: '../..' });
    await post(jar, { ...base, action: 'publish', from: 'new', slug: 'pub-one', path: 'index.html', repo: 'KayzR1/KayzR1' });
    assert.equal((await post(jar, { action: 'delete', kind: '../..', slug: 'x', sha: 'a'.repeat(40) })).status, 400);
    assert.equal((await post(jar, { action: 'delete', kind: 'repo', slug: 'x', sha: 'a'.repeat(40) })).status, 400);
    assert.equal((await post(jar, { action: 'rm -rf' })).status, 400);
    const w = mock.writes(); assert.ok(w.length >= 2);
    for (const x of w) assert.ok((x.repo === 'KayzR1/website' && /^notes\/[a-z0-9-]+\.md$/.test(x.path)) || (x.repo === 'KayzR1/website-drafts' && /^drafts\/[a-z0-9-]+\.md$/.test(x.path)), JSON.stringify(x));
  });
});

describe('notes operations', () => {
  const P = { slug: 'fresh-note', title: 'A fresh note', date: '2026-12-26', body: 'Hello **world**.' };
  it('an empty notes folder is an empty list: Git drops the folder when the last note is deleted', async () => {
    const jar = await good(); for (const k of [...mock.files.site.keys()]) if (k.startsWith('notes/')) mock.files.site.delete(k);
    const r = await api(site, jar, '/api/notes?op=list'); assert.equal(r.status, 200); const d = await r.json(); assert.deepEqual(d.notes, []);
  });
  it('lists published notes and drafts, flags unreadable files, never lists generated pages', async () => {
    const jar = await good(); mock.put('site', 'notes/broken.md', 'no front matter'); mock.put('site', 'notes/page.html', '<html>');
    mock.put('drafts', 'drafts/wip.md', note('WIP', '2026-11', 'later'));
    const d = await (await api(site, jar, '/api/notes?op=list')).json();
    assert.deepEqual(d.notes.map((n) => n.slug), ['no-one-is-flying-the-drones', 'the-value-of-curiosity', 'why-i-like-building-things', 'broken']);
    assert.equal(d.notes.at(-1).invalid, true); assert.deepEqual(d.drafts.map((n) => n.title), ['WIP']);
  });
  it('an empty drafts repo is an empty list, not an error', async () => {
    const jar = await good(); const d = await (await api(site, jar, '/api/notes?op=list')).json(); assert.deepEqual(d.drafts, []);
  });
  it('save creates a draft in the private repo only; saving again needs the current version', async () => {
    const jar = await good();
    const a = await (await post(jar, { action: 'save', ...P })).json();
    assert.equal(mock.files.drafts.get('drafts/fresh-note.md'), note(P.title, P.date, P.body)); assert.equal(mock.files.site.has('notes/fresh-note.md'), false);
    const b = await (await post(jar, { action: 'save', ...P, body: 'v2', sha: a.saved.sha })).json(); assert.notEqual(b.saved.sha, a.saved.sha);
    const stale = await post(jar, { action: 'save', ...P, body: 'v3', sha: a.saved.sha });
    assert.equal(stale.status, 409); assert.equal((await stale.json()).error, 'conflict'); assert.match(mock.files.drafts.get('drafts/fresh-note.md'), /v2/);
    assert.equal((await post(jar, { action: 'save', ...P, body: 'again' })).status, 409, 'creating over an existing draft is refused');
  });
  it('save refuses a slug that a published note already uses', async () => {
    const jar = await good(); const r = await post(jar, { action: 'save', ...P, slug: 'the-value-of-curiosity' });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, 'slug_taken'); assert.equal(mock.writes().length, 0);
  });
  it('publish writes notes/<slug>.md and removes the draft', async () => {
    const jar = await good(); const d = await (await post(jar, { action: 'save', ...P })).json();
    const r = await (await post(jar, { action: 'publish', from: 'draft', ...P, sha: d.saved.sha })).json();
    assert.equal(r.draftRemoved, true); assert.equal(mock.files.site.get('notes/fresh-note.md'), note(P.title, P.date, P.body)); assert.equal(mock.files.drafts.has('drafts/fresh-note.md'), false);
  });
  it('publish a new note straight from the editor', async () => {
    const jar = await good(); const r = await post(jar, { action: 'publish', from: 'new', ...P });
    assert.equal(r.status, 200); assert.ok(mock.files.site.has('notes/fresh-note.md'));
  });
  it('publish refuses to overwrite an existing note as "new"', async () => {
    const jar = await good(); const before = mock.files.site.get('notes/the-value-of-curiosity.md');
    const r = await post(jar, { action: 'publish', from: 'new', ...P, slug: 'the-value-of-curiosity' });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, 'slug_taken'); assert.equal(mock.files.site.get('notes/the-value-of-curiosity.md'), before);
  });
  it('editing a published note needs its current version; a stale one is refused untouched', async () => {
    const jar = await good(); const f = 'notes/the-value-of-curiosity.md'; const sha = gitSha(mock.files.site.get(f));
    const stale = await post(jar, { action: 'publish', from: 'note', slug: 'the-value-of-curiosity', title: 'T', date: '2025-11', body: 'edited', sha: 'b'.repeat(40) });
    assert.equal(stale.status, 409); assert.equal(gitSha(mock.files.site.get(f)), sha);
    const ok = await post(jar, { action: 'publish', from: 'note', slug: 'the-value-of-curiosity', title: 'The value of curiosity', date: '2025-11', body: 'edited', sha }); assert.equal(ok.status, 200);
    assert.match(mock.files.site.get(f), /edited/);
    assert.equal((await post(jar, { action: 'publish', from: 'note', slug: 'the-value-of-curiosity', title: 'T', date: '2025-11', body: 'x' })).status, 400, 'sha is required to edit');
  });
  it('when the file changed on GitHub meanwhile, nothing is overwritten', async () => {
    const jar = await good(); const f = 'notes/why-i-like-building-things.md'; const opened = gitSha(mock.files.site.get(f));
    mock.put('site', f, note('Why I like building things', '2025-10', 'changed elsewhere'));
    const r = await post(jar, { action: 'publish', from: 'note', slug: 'why-i-like-building-things', title: 'Why I like building things', date: '2025-10', body: 'my edit', sha: opened });
    assert.equal(r.status, 409); assert.match(mock.files.site.get(f), /changed elsewhere/);
  });
  it('unpublish moves the note to a draft, then deletes it from notes/', async () => {
    const jar = await good(); const f = 'notes/the-value-of-curiosity.md'; const text = mock.files.site.get(f);
    const r = await post(jar, { action: 'unpublish', slug: 'the-value-of-curiosity', sha: gitSha(text) });
    assert.equal(r.status, 200); assert.equal(mock.files.site.has(f), false); assert.equal(mock.files.drafts.get('drafts/the-value-of-curiosity.md'), text, 'draft is an exact copy');
    const order = mock.writes().map((w) => `${w.method} ${w.repo.split('/')[1]}`); assert.deepEqual(order, ['PUT website-drafts', 'DELETE website'], 'draft first, so nothing is lost');
  });
  it('unpublish with a stale version, or over an existing draft, changes nothing', async () => {
    const jar = await good(); const f = 'notes/the-value-of-curiosity.md';
    assert.equal((await post(jar, { action: 'unpublish', slug: 'the-value-of-curiosity', sha: 'c'.repeat(40) })).status, 409);
    mock.put('drafts', 'drafts/the-value-of-curiosity.md', note('Other', '2026-01', 'x'));
    const r = await post(jar, { action: 'unpublish', slug: 'the-value-of-curiosity', sha: gitSha(mock.files.site.get(f)) });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, 'draft_exists'); assert.ok(mock.files.site.has(f)); assert.equal(mock.writes().length, 0);
    assert.equal((await post(jar, { action: 'unpublish', slug: 'nope', sha: 'c'.repeat(40) })).status, 404);
  });
  it('delete needs the current version', async () => {
    const jar = await good(); mock.put('drafts', 'drafts/old.md', note('Old', '2026-01', 'x'));
    assert.equal((await post(jar, { action: 'delete', kind: 'draft', slug: 'old', sha: 'd'.repeat(40) })).status, 409); assert.ok(mock.files.drafts.has('drafts/old.md'));
    assert.equal((await post(jar, { action: 'delete', kind: 'draft', slug: 'old', sha: gitSha(mock.files.drafts.get('drafts/old.md')) })).status, 200); assert.equal(mock.files.drafts.has('drafts/old.md'), false);
  });
  it('GitHub refusing access is reported as setup help, not a crash', async () => {
    const jar = await good(); mock.files.drafts.clear(); const t = [...mock.tokens.values()][0]; t.revoked = true;
    const r = await api(site, jar, '/api/notes?op=list'); assert.equal(r.status, 401); assert.equal((await r.json()).error, 'session_expired');
  });
  it('existing notes round-trip byte for byte through parse and serialize', () => {
    for (const [p, text] of Object.entries(originalNotes())) { const n = fmt.parse(text); assert.equal(fmt.serialize(n), text, p); }
  });
  it('a note with --- in the body or a colon in the title survives', async () => {
    const jar = await good(); const body = 'Intro\n\n---\n\ntitle: not metadata\n\n---';
    await post(jar, { action: 'publish', from: 'new', slug: 'tricky', title: 'Rule: one --- two', date: '2026-01', body });
    const n = fmt.parse(mock.files.site.get('notes/tricky.md')); assert.deepEqual([n.title, n.body], ['Rule: one --- two', body]);
  });
});

describe('script injection and unsafe links', () => {
  const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  const safe = (h) => /^(https?:|mailto:|\/|#)/i.test(h) || !/^[a-z][a-z0-9+.-]*:/i.test(h);
  it('escapes raw HTML everywhere', () => {
    for (const x of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<iframe src=//evil>', '</p><script>x</script>']) {
      const out = render(x).join(''); assert.doesNotMatch(out, /<(script|img|svg|iframe|a )/i, x); assert.match(out, /&lt;/);
    }
  });
  it('blocks javascript:, data:, vbscript:, file: and obfuscated schemes; keeps https, mailto, relative', () => {
    const bad = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', '&#106;avascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x', '\\\\evil\\share', 'javascript&colon;alert(1)'];
    for (const u of bad) { const out = render(`[click](${u})`).join(''); assert.ok(hrefs(out).every(safe), `${JSON.stringify(u)} -> ${out}`); assert.doesNotMatch(out, /href="(javascript|data|vbscript|file|blob):/i); }
    assert.equal(safeHref('javascript:1'), null); assert.equal(safeHref(' javascript:1'), null);
    for (const u of ['https://github.com/KayzR1/skylane', 'http://x.example/a?b=c', 'mailto:a@b.co', '/notes/x.html', '#top', 'notes/x']) assert.match(render(`[t](${u})`).join(''), /<a href="/, u);
    assert.equal(render('[click](javascript:alert)').join(''), '<p>click</p>', 'unsafe link shows as plain text');
  });
  it('cannot break out of an attribute', () => {
    const out = render('[x](https://a.example/"onmouseover="alert(1))').join(''); const tags = out.match(/<a [^>]*>/g); assert.ok(tags.every((t) => /^<a href="[^"]*">$/.test(t)), `only an href attribute: ${tags}`); assert.match(out, /&quot;/);
    assert.doesNotMatch(render('![x](https://a.example/y.png" onerror="alert(1))').join(''), /<img/i);
  });
  it('cannot forge the renderer\'s internal placeholders', () => assert.doesNotMatch(inline('`a` \u00000\u0000 \u00005\u0000').replace(/<code>a<\/code>/, ''), /undefined/));
  it('code is escaped inside fences and inline code', () => {
    const out = render('```js\n<script>alert(1)</script>\n\nsecond paragraph <b>\n```\n\n`<img onerror=1>`').join('\n');
    assert.match(out, /<pre><code class="language-js">&lt;script&gt;alert\(1\)&lt;\/script&gt;\n\nsecond paragraph &lt;b&gt;<\/code><\/pre>/); assert.doesNotMatch(out, /<(script|img|b)[ >]/);
  });
  it('fence info strings cannot inject attributes; an unterminated fence swallows to the end safely', () => {
    assert.doesNotMatch(render('```js" onload="x\ncode\n```').join(''), /onload/);
    assert.doesNotMatch(render('```"><script>alert(1)</script>\ncode\n```').join(''), /<script/);
    const out = render('before\n\n```\n<script>x</script>\nno closing fence').join(''); assert.match(out, /<pre><code>&lt;script&gt;/);
  });
  it('numbered lists', () => {
    assert.deepEqual(render('1. one\n2. two'), ['<ol><li>one</li><li>two</li></ol>']);
    assert.deepEqual(render('3. three\n4. four'), ['<ol start="3"><li>three</li><li>four</li></ol>']);
    assert.deepEqual(render('1) a\n2) b'), ['<ol><li>a</li><li>b</li></ol>']);
    assert.deepEqual(render('1. <b>x</b>'), ['<ol><li>&lt;b&gt;x&lt;/b&gt;</li></ol>']);
    assert.match(render('1.no space')[0], /^<p>/); assert.match(render('1. a\n- b')[0], /^<p>/); assert.deepEqual(render('- a\n- b'), ['<ul><li>a</li><li>b</li></ul>']);
  });
  it('plain notes render exactly as before (no fences, lists, or links changed)', () => {
    assert.deepEqual(render('Hello\n\nIn [Skylane](https://github.com/KayzR1/skylane) there is **bold** and *it* and `code`.'),
      ['<p>Hello</p>', '<p>In <a href="https://github.com/KayzR1/skylane">Skylane</a> there is <strong>bold</strong> and <em>it</em> and <code>code</code>.</p>']);
    assert.deepEqual(render(''), ['<p></p>']);
  });
  const buildIn = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b-')); fs.cpSync(repoRoot, dir, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|tests)([\\/]|$)/.test(p) });
    fs.mkdirSync(path.join(dir, 'notes'), { recursive: true }); for (const f of fs.readdirSync(path.join(dir, 'notes'))) fs.unlinkSync(path.join(dir, 'notes', f));
    for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'notes', n), t);
    const out = execFileSync('node', ['scripts/build.mjs'], { cwd: dir, encoding: 'utf8' }); return { dir, out };
  };
  it('published pages are safe even for hostile notes', () => {
    const { dir } = buildIn({ 'evil.md': note('</title><script>alert(1)</script> <img src=x onerror=alert(2)>', '2026-01-02', '<script>alert(3)</script>\n\n[a](javascript:alert(4)) [b](data:text/html,x) [c](https://ok.example)\n\n```\n<script>alert(5)</script>\n```\n\n1. <b>x</b>\n2. y') });
    for (const f of ['notes/evil.html', 'notes.html']) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').replace('<script defer src="/_vercel/insights/script.js"></script>', ''); assert.doesNotMatch(t, /<script/i, f); /* the one script every page has is from Vercel, removed above */ assert.doesNotMatch(t, /<img[^>]*onerror/i, f); assert.doesNotMatch(t, /href="(javascript|data):/i, f); assert.doesNotMatch(t, /<b>x/i, f);
    }
    assert.match(fs.readFileSync(path.join(dir, 'notes/evil.html'), 'utf8'), /href="https:\/\/ok\.example"/); assert.match(fs.readFileSync(path.join(dir, 'sitemap.xml'), 'utf8'), /notes\/evil\.html/);
  });
  it('one bad note never breaks the build; the good ones still publish', () => {
    const { dir, out } = buildIn({ 'good.md': note('Good', '2026-03-04', 'fine'), 'bad-date.md': '---\ntitle: Bad\ndate: 2026-02-30\n---\n\nx', 'no-title.md': '---\ndate: 2026-02-03\n---\n\nx', 'no-front.md': 'hello', 'Bad Name.md': note('X', '2026-01', 'x'), 'x--y.md': note('X', '2026-01', 'x'), 'empty-title.md': '---\ntitle:\ndate: 2026-01\n---\n\nx' });
    assert.match(out, /built \d+ projects, 1 notes/); assert.equal((out.match(/::warning/g) || []).length, 6);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'notes')).filter((f) => f.endsWith('.html')), ['good.html']);
    const list = fs.readFileSync(path.join(dir, 'notes.html'), 'utf8'); assert.match(list, /Good/); assert.doesNotMatch(list, /Bad/);
  });
  it('your existing notes and pages still build byte-identical', () => {
    const { dir } = buildIn(Object.fromEntries(Object.entries(originalNotes()).map(([p, t]) => [path.basename(p), t])));
    assert.equal(fs.readFileSync(path.join(dir, 'projects.html'), 'utf8'), fs.readFileSync(path.join(repoRoot, 'projects.html'), 'utf8'), 'projects.html');
    for (const f of fs.readdirSync(FIXTURE_NOTES).filter((x) => x.endsWith('.html'))) assert.equal(fs.readFileSync(path.join(dir, 'notes', f), 'utf8'), fs.readFileSync(path.join(FIXTURE_NOTES, f), 'utf8'), f); // pages the site really published, kept as they were
    assert.equal(renderBody('a\n\nb'), '      <p>a</p>\n      <p>b</p>');
  });
});

describe('headers, cookies and secrets', () => {
  const want = { 'x-frame-options': 'DENY', 'cache-control': /no-store/, 'x-robots-tag': /noindex/, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
  const check = (h, name) => { for (const [k, v] of Object.entries(want)) v instanceof RegExp ? assert.match(h.get(k) || '', v, `${name} ${k}`) : assert.equal(h.get(k), v, `${name} ${k}`); const csp = h.get('content-security-policy'); assert.ok(csp, name); assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /unsafe-(inline|eval)/); };
  it('every admin and API response, and the admin assets, carry the security headers', async () => {
    const jar = await good();
    for (const [p, h] of [['/admin', { cookie: jar.header() }], ['/admin', {}], ['/admin/', { cookie: jar.header() }], ['/api/notes?op=me', { cookie: jar.header() }], ['/api/notes?op=me', {}], ['/api/auth/login', {}], ['/api/auth/callback', {}], ['/admin/app.js', {}], ['/admin/app.css', {}], ['/admin/shell.mjs', {}], ['/admin/today.mjs', {}], ['/admin/search.mjs', {}]]) check((await realFetch(`${site.url}${p}`, { headers: h, redirect: 'manual' })).headers, p);
    check((await post(jar, { action: 'nope' })).headers, 'POST error');
  });
  it('other pages are untouched by the admin headers', async () => {
    for (const p of ['/', '/notes.html', '/projects.html', '/style.css', '/notes/the-value-of-curiosity.html']) { const h = (await realFetch(`${site.url}${p}`)).headers; assert.equal(h.get('content-security-policy'), null, p); assert.equal(h.get('x-robots-tag'), null, p); }
  });
  it('the admin page uses no inline script, style or event handler (so the CSP can be strict)', async () => {
    const jar = await good(); const t = await (await realFetch(`${site.url}/admin`, { headers: { cookie: jar.header() } })).text();
    assert.doesNotMatch(t, /<script(?![^>]*\ssrc=)/i); assert.doesNotMatch(t, /\sstyle=/i); assert.doesNotMatch(t, /\son[a-z]+=/i);
    for (const f of ['admin/app.js', 'admin/shell.mjs', 'admin/today.mjs', 'admin/search.mjs', 'admin/notify.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(repoRoot, f), 'utf8'), /\beval\(|new Function|document\.write|insertAdjacentHTML|outerHTML/);
  });
  it('the site stays within 12 serverless functions, the most the Hobby plan on Vercel will deploy (a 13th makes every deploy fail)', () => {
    const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.name.startsWith('_') ? [] : d.isDirectory() ? files(path.join(dir, d.name)) : /\.(js|mjs|ts)$/.test(d.name) ? [path.join(dir, d.name)] : []));
    const fns = files(path.join(repoRoot, 'api')); assert.ok(fns.length <= 12, `${fns.length} functions: ${fns.map((f) => path.relative(repoRoot, f)).join(', ')}`);
  });
  it('vercel.json: rewrites /admin, covers /admin, /admin/* and /api/* (and sets the feed content type), plus only the three old-page redirects', () => {
    const v = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
    assert.deepEqual(v.headers.map((h) => h.source).sort(), ['/admin', '/admin/(.*)', '/api/(.*)', '/feed.xml']); assert.ok(v.rewrites.every((r) => r.destination === '/api/admin')); assert.deepEqual(Object.keys(v).sort(), ['functions', 'headers', 'redirects', 'rewrites']); assert.deepEqual(v.functions, { 'api/ask.js': { maxDuration: 30 }, 'api/links.js': { maxDuration: 30 }, 'api/memory.js': { maxDuration: 30 }, 'api/projects.js': { maxDuration: 30 } }); assert.deepEqual(v.redirects.map((r) => r.source).sort(), ['/books.html', '/movies.html', '/thoughts.html']);
  });
  it('nothing on the site links to /admin', () => {
    for (const f of fs.readdirSync(repoRoot).filter((f) => /\.(html|xml|txt|js|json)$/.test(f) && f !== 'vercel.json')) assert.doesNotMatch(fs.readFileSync(path.join(repoRoot, f), 'utf8'), /\/admin\b/i, f);
    for (const f of fs.existsSync(path.join(repoRoot, 'notes')) ? fs.readdirSync(path.join(repoRoot, 'notes')) : []) assert.doesNotMatch(fs.readFileSync(path.join(repoRoot, 'notes', f), 'utf8'), /\/admin\b/i, f);
  });
  it('no token, client secret or session secret ever reaches a response, log line or page', async () => {
    const jar = (await signIn(site, mock)).jar;
    await api(site, jar, '/api/notes?op=list'); await post(jar, { action: 'publish', from: 'new', slug: 'leak-check', title: 'L', date: '2026-01', body: 'x' });
    mock.expireAccess(); const s = sessionOf(jar); jar.c.set(SESSION, seal({ ...s, ate: 0 }, site.secret, 'session')); await api(site, jar, '/api/notes?op=list');
    mock.user = { id: 1, login: 'x' }; await signIn(site, mock); await api(site, jar, '/api/auth/logout', {});
    const blob = JSON.stringify(seen) + consoleLines.join('\n');
    for (const needle of ['ghu_', 'ghr_', CLIENT_SECRET, site.secret]) assert.ok(!blob.includes(needle), `leaked: ${needle}`);
  });
  it('final check: every GitHub write in this whole run stayed inside notes/ or drafts/', () => {
    const w = [...allWrites, ...mock.writes()]; assert.ok(w.length > 10);
    for (const x of w) assert.ok((x.repo === 'KayzR1/website' && /^notes\/[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(x.path)) || (x.repo === 'KayzR1/website-drafts' && /^drafts\/[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(x.path)), JSON.stringify(x));
  });
});
