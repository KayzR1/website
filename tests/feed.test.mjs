// Run: node --test tests/feed.test.mjs   (the feed, its link in every public page, and Web Analytics only on public pages)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startMock, startSite, signIn, api, repoRoot } from './support.mjs';
import { feedXml, rfc822 } from '../scripts/feed.mjs';

const origin = 'https://kartavyahirani.com';
const read = (p) => fs.readFileSync(path.join(repoRoot, p), 'utf8');
const note = (slug, date, body, title = slug) => ({ slug, title, date, body });

// a small well-formedness check (no XML library): tags nest and close, text has no stray < or &
function assertWellFormed(xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
  const stack = []; const noCdata = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  assert.ok(!/<!\[CDATA\[|\]\]>/.test(noCdata), 'unbalanced CDATA');
  for (const m of noCdata.replace(/^<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z:][\w:.-]*)((?:\s+[\w:.-]+="[^"<&]*")*)\s*(\/?)>|([^<]+)/g)) {
    if (m[5] !== undefined) { assert.ok(!/&(?!(amp|lt|gt|quot|apos);)/.test(m[5]) && !m[5].includes('>') || !m[5].trim(), `bad text: ${m[5]}`); continue; }
    if (m[4]) continue; if (m[1]) assert.equal(stack.pop(), m[2], `closing ${m[2]}`); else stack.push(m[2]);
  }
  assert.deepEqual(stack, []); assert.equal(noCdata.replace(/<[^>]*>/g, '').includes('<'), false);
}

describe('feedXml', () => {
  const base = { origin, title: 'T', description: 'D' };
  it('lists the notes in the order given, with the permanent address, date and text of each', () => {
    const xml = feedXml({ ...base, notes: [note('b-note', '2026-03-02', 'Second **note**.\n\nMore.', 'B note'), note('a-note', '2026-02', 'First note.', 'A note')] });
    assertWellFormed(xml);
    assert.deepEqual([...xml.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => m[1]), [`${origin}/notes/b-note.html`, `${origin}/notes/a-note.html`]);
    assert.match(xml, /<guid isPermaLink="true">https:\/\/kartavyahirani\.com\/notes\/b-note\.html<\/guid>/);
    assert.match(xml, /<pubDate>Mon, 02 Mar 2026 12:00:00 GMT<\/pubDate>/); assert.match(xml, /<pubDate>Sun, 01 Feb 2026 12:00:00 GMT<\/pubDate>/); // month-only notes count as the 1st
    assert.match(xml, /<description>Second note\.<\/description>/); assert.match(xml, /<content:encoded><!\[CDATA\[\s*<p>Second <strong>note<\/strong>\.<\/p>\s*<p>More\.<\/p>\s*\]\]><\/content:encoded>/);
    assert.match(xml, /<lastBuildDate>Mon, 02 Mar 2026 12:00:00 GMT<\/lastBuildDate>/); assert.match(xml, /<atom:link href="https:\/\/kartavyahirani\.com\/feed\.xml" rel="self" type="application\/rss\+xml"\/>/);
  });
  it('makes the links and pictures in a note work outside the site', () => {
    const xml = feedXml({ ...base, notes: [note('n', '2026-01-01', 'See [the code](https://github.com/x/y) and [another note](/notes/other.html).\n\n![a cat](/notes/img/n/0123456789abcdef.jpg)')] });
    assert.match(xml, /href="https:\/\/github\.com\/x\/y"/); assert.match(xml, /href="https:\/\/kartavyahirani\.com\/notes\/other\.html"/); assert.match(xml, /src="https:\/\/kartavyahirani\.com\/notes\/img\/n\/0123456789abcdef\.jpg"/); assert.doesNotMatch(xml, /(?:src|href)="\/[^/]/);
  });
  it('escapes titles and text, and cannot be broken out of with markup or a CDATA end', () => {
    const xml = feedXml({ ...base, notes: [note('x', '2026-01-01', 'Fish & chips <script>alert(1)</script> ]]> done.\n\n```\n]]> in code & <b>\n```', 'Q&A: <b>"quotes"</b> & more')] });
    assertWellFormed(xml);
    assert.match(xml, /<title>Q&amp;A: &lt;b&gt;"quotes"&lt;\/b&gt; &amp; more<\/title>/); assert.doesNotMatch(xml, /<script>/); assert.doesNotMatch(xml, /<b>"quotes"/);
    assert.match(xml, /Fish &amp; chips &lt;script&gt;alert\(1\)&lt;\/script&gt; \]\]&gt; done\./); // the body is HTML-escaped inside the CDATA, so a ]]> in a note cannot end it early
    assert.equal(xml.split(']]>').length - 1, 1, 'only the real end of the CDATA');
  });
  it('is valid with no notes, and the same input always gives the same bytes', () => {
    const empty = feedXml({ ...base, notes: [] }); assertWellFormed(empty); assert.doesNotMatch(empty, /<item>|lastBuildDate/);
    const n = [note('a', '2026-01-01', 'x')]; assert.equal(feedXml({ ...base, notes: n }), feedXml({ ...base, notes: n }));
  });
  it('dates come out right whatever the time zone or the month', () => {
    for (const [d, want] of [['2026-12-26', 'Sat, 26 Dec 2026 12:00:00 GMT'], ['2024-02-29', 'Thu, 29 Feb 2024 12:00:00 GMT'], ['2026-07', 'Wed, 01 Jul 2026 12:00:00 GMT'], ['1999-01-01', 'Fri, 01 Jan 1999 12:00:00 GMT']]) assert.equal(rfc822(d), want);
  });
});

describe('the built site', () => {
  it('feed.xml in the repo is exactly what the build makes from the notes', () => {
    const before = read('feed.xml'); execFileSync('node', ['scripts/build.mjs'], { cwd: repoRoot, stdio: 'pipe' }); assert.equal(read('feed.xml'), before); assertWellFormed(before);
    const slugs = (fs.existsSync(path.join(repoRoot, 'notes')) ? fs.readdirSync(path.join(repoRoot, 'notes')) : []).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, ''));
    assert.deepEqual([...before.matchAll(/<guid[^>]*>[^<]*\/notes\/([^<]+)\.html</g)].map((m) => m[1]).sort(), slugs.sort());
  });
  const publicPages = () => ['index.html', 'projects.html', 'notes.html', ...(fs.existsSync(path.join(repoRoot, 'notes')) ? fs.readdirSync(path.join(repoRoot, 'notes')) : []).filter((f) => f.endsWith('.html')).map((f) => `notes/${f}`)];
  it('every public page links the feed and loads Vercel Web Analytics once, from this site, in the head', () => {
    for (const f of publicPages()) {
      const html = read(f); const head = html.slice(0, html.indexOf('</head>'));
      assert.equal((head.match(/<link rel="alternate" type="application\/rss\+xml" title="[^"]+" href="\/feed\.xml">/g) || []).length, 1, f);
      assert.equal((html.match(/<script[^>]*insights/g) || []).length, 1, f); assert.match(head, /<script defer src="\/_vercel\/insights\/script\.js"><\/script>/, f);
      assert.doesNotMatch(html, /https?:\/\/[^"']*(vercel|analytics)[^"']*script/i, f); // never a third-party address
    }
  });
  it('/admin, its code and its API never load analytics', async () => {
    for (const f of ['admin/app.js', 'admin/app.css', 'api/_lib/pages.js', 'admin/autosave.mjs', 'admin/idea.mjs']) assert.doesNotMatch(read(f), /insights|analytics|va\(/i, f);
    const mock = await startMock(); const site = await startSite(mock, {});
    try {
      const { jar } = await signIn(site, mock);
      for (const headers of [{}, { cookie: jar.header() }]) { const html = await (await fetch(site.url + '/admin', { headers })).text(); assert.doesNotMatch(html, /insights|analytics|feed\.xml/i); }
    } finally { await site.close(); await mock.close(); }
  });
  it('the feed is served as RSS', () => {
    const rule = JSON.parse(read('vercel.json')).headers.find((h) => h.source === '/feed.xml'); assert.equal(rule.headers[0].value, 'application/rss+xml; charset=utf-8');
  });
});

describe('publishing from /admin changes the feed', () => {
  let mock, site, jar;
  before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); });
  beforeEach(async () => { jar = (await signIn(site, mock)).jar; });
  const feed = async () => (await fetch(`${site.url}/feed.xml`)).text();
  it('a published note appears, an unpublished or deleted one disappears, and a draft never does', async () => {
    const post = (b) => api(site, jar, '/api/notes', b);
    assert.doesNotMatch(await feed(), /feed-test/);
    assert.equal((await post({ action: 'save', slug: 'feed-test', title: 'Feed test', date: '2026-04-05', body: 'Draft only.' })).status, 200); site.rebuildNow(); assert.doesNotMatch(await feed(), /feed-test/);
    const sha = (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=feed-test')).json()).note.sha;
    assert.equal((await post({ action: 'publish', slug: 'feed-test', title: 'Feed test', date: '2026-04-05', body: 'Now **live**.', from: 'draft', sha })).status, 200); site.rebuildNow();
    const xml = await feed(); assertWellFormed(xml); assert.match(xml, /<link>https:\/\/kartavyahirani\.com\/notes\/feed-test\.html<\/link>/); assert.match(xml, /Now <strong>live<\/strong>/); assert.match(xml, /<pubDate>Sun, 05 Apr 2026 12:00:00 GMT<\/pubDate>/);
    const sha2 = (await (await api(site, jar, '/api/notes?op=get&kind=note&slug=feed-test')).json()).note.sha;
    assert.equal((await post({ action: 'unpublish', slug: 'feed-test', sha: sha2 })).status, 200); site.rebuildNow(); assert.doesNotMatch(await feed(), /feed-test/);
  });
});
