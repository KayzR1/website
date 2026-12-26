// Run: node --test tests/images.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, repoRoot } from './support.mjs';
import { render, IMAGE_SRC } from '../scripts/markdown.mjs';
import { scrub } from '../scripts/image-scrub.mjs';

// what the renderer really draws as pictures, to compare with what the server thinks the note uses
const imageRefs = (md) => [...render(md).join('').matchAll(/<img src="([^"]+)"/g)].map((m) => { const x = IMAGE_SRC.exec(m[1]); return { note: x[1], name: x[2] }; });

const require = createRequire(import.meta.url);
const imgfmt = require('../api/_lib/image-format');
const fmt = require('../api/_lib/note-format');

// ---- pictures made by hand (no libraries): a JPEG shell and a PNG
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const seg = (marker, data) => Buffer.concat([Buffer.from([0xff, marker]), u16(data.length + 2), data]);
function jpeg({ w = 40, h = 30, extra = [], tail = Buffer.alloc(0) } = {}) {
  const sof = Buffer.concat([Buffer.from([8]), u16(h), u16(w), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), ...extra, seg(0xdb, Buffer.alloc(65, 3)), seg(0xc0, sof), seg(0xc4, Buffer.alloc(20, 1)),
    seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])), Buffer.alloc(120, 0x55), Buffer.from([0xff, 0x00, 0x12]), Buffer.from([0xff, 0xd9]), tail]);
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type, 'latin1'), len = Buffer.alloc(4), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
function png({ w = 20, h = 20, extra = [] } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 200)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const exif = seg(0xe1, Buffer.from('Exif\0\0GPSLatitude=35.9132N GPSLongitude=79.0558W camera-owner-secret', 'latin1'));

let mock, site, jar;
const draftMd = (slug, body) => fmt.serialize({ title: slug, date: '2026-01-05', body });
const NAME = (n) => `${String(n).padStart(16, '0').replace(/[^0-9a-f]/g, 'a')}`;
const upload = (slug, buf, headers = {}) => fetch(`${site.url}/api/images?slug=${slug}`, { method: 'POST', headers: { cookie: jar.header(), origin: site.origin, 'content-type': 'application/octet-stream', 'x-admin': '1', ...headers }, body: buf });
const keys = (repo, prefix) => [...mock.files[repo].keys()].filter((k) => k.startsWith(prefix)).sort();
const imgWrites = () => mock.writes().filter((w) => w.path.includes('/img/'));
const ref = (slug, name, alt = 'a picture') => `![${alt}](/notes/img/${slug}/${name})`;
async function addImage(slug, buf = png()) { const r = await upload(slug, buf); assert.equal(r.status, 200); return (await r.json()).name; }
const post = (body) => api(site, jar, '/api/notes', body);
async function saveDraft(slug, body) {
  const have = await api(site, jar, `/api/notes?op=get&kind=draft&slug=${slug}`); // a second save of the same draft needs its current sha
  const sha = have.status === 200 ? (await have.json()).note.sha : undefined;
  const r = await post({ action: 'save', slug, title: slug, date: '2026-01-05', body, ...(sha ? { sha } : {}) }); assert.equal(r.status, 200, JSON.stringify(await r.clone().json())); return (await r.json()).saved;
}

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => {
  for (const f of ['site', 'drafts']) for (const k of [...mock.files[f].keys()]) if (k.includes('/img/') || k.startsWith('drafts/')) mock.files[f].delete(k);
  mock.beforeWrite = null; mock.log.length = 0; jar = (await signIn(site, mock)).jar;
});

describe('what the server accepts', () => {
  it('takes a plain JPEG and a plain PNG', () => {
    assert.deepEqual(imgfmt.inspect(jpeg({ w: 800, h: 600 })), { ext: 'jpg', type: 'image/jpeg', width: 800, height: 600 });
    assert.deepEqual(imgfmt.inspect(png({ w: 33, h: 7 })), { ext: 'png', type: 'image/png', width: 33, height: 7 });
  });
  const refused = {
    'JPEG with EXIF and GPS': jpeg({ extra: [exif] }), 'JPEG with a comment': jpeg({ extra: [seg(0xfe, Buffer.from('hello'))] }), 'JPEG with an XMP/other app segment': jpeg({ extra: [seg(0xed, Buffer.from('Photoshop 3.0\0'))] }),
    'JPEG with a JFXX thumbnail': jpeg({ extra: [seg(0xe0, Buffer.from('JFXX\0abc'))] }), 'JPEG with data after the end': jpeg({ tail: Buffer.from('<script>alert(1)</script>') }),
    'JPEG cut short': jpeg().subarray(0, 150), 'JPEG that is too wide': jpeg({ w: 5000 }),
    'PNG with a text chunk': png({ extra: [chunk('tEXt', Buffer.from('Comment\0GPS 35.9 -79.0'))] }), 'PNG with EXIF': png({ extra: [chunk('eXIf', Buffer.from('Exif secret'))] }), 'PNG with a time stamp': png({ extra: [chunk('tIME', Buffer.alloc(7))] }),
    'animated PNG': png({ extra: [chunk('acTL', Buffer.alloc(8))] }), 'PNG that is too tall': png({ h: 5000, w: 1 }), 'PNG cut short': png().subarray(0, 60),
    'SVG': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'.padEnd(80, ' ')), 'SVG in an XML file': Buffer.from('<?xml version="1.0"?><svg onload="alert(1)"/>'.padEnd(80, ' ')),
    'GIF': Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(80)]), 'WebP': Buffer.concat([Buffer.from('RIFF\x40\0\0\0WEBPVP8 '), Buffer.alloc(80)]), 'HTML': Buffer.from('<html><body>hi</body></html>'.padEnd(80, ' ')), 'nothing': Buffer.alloc(0), 'zeros': Buffer.alloc(200),
    'a picture over the size limit': jpeg({ extra: Array.from({ length: 16 }, () => seg(0xe2, Buffer.alloc(60000))) }),
  };
  for (const [name, buf] of Object.entries(refused)) it(`refuses ${name}`, () => assert.throws(() => imgfmt.inspect(buf), imgfmt.ImageError));
  it('refuses the same things over HTTP and writes nothing', async () => {
    mock.put('drafts', 'drafts/one.md', draftMd('one', 'x'));
    for (const [name, buf] of Object.entries(refused)) { const r = await upload('one', buf); assert.ok([400, 413].includes(r.status), `${name}: ${r.status}`); }
    assert.equal(imgWrites().length, 0); assert.deepEqual(keys('drafts', 'drafts/img'), []);
  });
});

describe('uploading', () => {
  beforeEach(() => mock.put('drafts', 'drafts/one.md', draftMd('one', 'x')));
  it('stores the picture byte for byte in the private repo only, under a random name', async () => {
    const buf = jpeg(); const r = await upload('one', buf); const d = await r.json();
    assert.equal(r.status, 200); assert.match(d.name, /^[a-f0-9]{16}\.jpg$/); assert.equal(d.path, `/notes/img/one/${d.name}`); assert.equal(d.width, 40);
    assert.ok(Buffer.compare(mock.files.drafts.get(`drafts/img/one/${d.name}`), buf) === 0);
    assert.deepEqual(keys('site', 'notes/img'), []); assert.ok(imgWrites().every((w) => w.repo === 'KayzR1/website-drafts'));
    assert.notEqual(d.name, await addImage('one'));
  });
  it('needs the note to exist first', async () => { assert.equal((await upload('nothing-here', png())).status, 404); assert.equal(imgWrites().length, 0); });
  it('works for a published note too, still going to the private repo first', async () => {
    mock.put('site', 'notes/pub.md', draftMd('pub', 'x')); const r = await upload('pub', png()); assert.equal(r.status, 200); assert.equal(keys('site', 'notes/img').length, 0); assert.equal(keys('drafts', 'drafts/img/pub').length, 1);
  });
  it('caps the pictures per note', async () => {
    for (let i = 0; i < imgfmt.MAX_PER_NOTE; i++) mock.put('drafts', `drafts/img/one/${NAME(i)}.png`, png());
    const r = await upload('one', png()); assert.equal(r.status, 400); assert.equal((await r.json()).error, 'too_many');
  });
  it('refuses bad slugs and writes nothing outside the two image folders', async () => {
    for (const slug of ['../x', 'A', 'a b', '', 'a/b', '-a', 'x'.repeat(61), '..%2F..%2Fnotes']) { const r = await upload(encodeURIComponent(slug), png()); assert.ok(r.status === 400 || r.status === 404, `${slug} ${r.status}`); }
    for (const w of mock.writes()) assert.match(w.path, /^(drafts|notes)\/img\/[a-z0-9-]+\/[a-f0-9]{16}\.(jpg|png)$/);
  });
  const forged = { 'no Origin': { origin: undefined }, 'wrong Origin': { origin: 'https://evil.example' }, 'cross-site': { 'sec-fetch-site': 'cross-site' }, 'no X-Admin': { 'x-admin': undefined }, 'image/jpeg content type': { 'content-type': 'image/jpeg' }, 'form content type': { 'content-type': 'multipart/form-data; boundary=x' } };
  for (const [name, h] of Object.entries(forged)) it(`refuses ${name}`, async () => {
    const headers = { cookie: jar.header(), origin: site.origin, 'content-type': 'application/octet-stream', 'x-admin': '1', ...h }; for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
    const r = await fetch(`${site.url}/api/images?slug=one`, { method: 'POST', headers, body: png() }); assert.ok([403, 415].includes(r.status), String(r.status)); assert.equal(imgWrites().length, 0);
  });
  it('needs a session, and refuses a body that is too big before reading it all', async () => {
    assert.equal((await fetch(`${site.url}/api/images?slug=one`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/octet-stream', 'x-admin': '1' }, body: png() })).status, 401);
    assert.equal((await upload('one', Buffer.alloc(imgfmt.MAX_BYTES + 5000))).status, 413); assert.equal(imgWrites().length, 0);
  });
});

describe('showing a picture in the editor', () => {
  it('serves a waiting picture, then a public one, only to the signed-in owner', async () => {
    mock.put('drafts', 'drafts/one.md', draftMd('one', 'x')); const name = await addImage('one', jpeg());
    const r = await fetch(`${site.url}/api/images?slug=one&name=${name}`, { headers: { cookie: jar.header() } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.ok(Buffer.compare(Buffer.from(await r.arrayBuffer()), jpeg()) === 0);
    assert.equal((await fetch(`${site.url}/api/images?slug=one&name=${name}`)).status, 401);
    mock.put('site', `notes/img/two/${NAME(9)}.png`, png());
    assert.equal((await fetch(`${site.url}/api/images?slug=two&name=${NAME(9)}.png`, { headers: { cookie: jar.header() } })).status, 200);
  });
  it('404s for a missing picture and 400s for bad names', async () => {
    assert.equal((await fetch(`${site.url}/api/images?slug=one&name=${NAME(1)}.png`, { headers: { cookie: jar.header() } })).status, 404);
    for (const n of ['../drafts/one.md', 'x.png', `${NAME(1)}.svg`, `${NAME(1)}.png/..`, '']) assert.equal((await fetch(`${site.url}/api/images?slug=one&name=${encodeURIComponent(n)}`, { headers: { cookie: jar.header() } })).status, 400);
    assert.equal((await fetch(`${site.url}/api/images?slug=one&name=${NAME(1)}.png`, { headers: { cookie: jar.header(), 'sec-fetch-site': 'cross-site' } })).status, 403);
  });
});

describe('publishing, editing, unpublishing and deleting', () => {
  it('draft pictures stay private until you publish; then only the ones the text uses go public', async () => {
    const d = await saveDraft('trip', 'Hello'); const a = await addImage('trip'), b = await addImage('trip', jpeg()), unused = await addImage('trip');
    const body = `Day one\n\n${ref('trip', a, 'the beach')}\n\n${ref('trip', b, 'the road')}`;
    await saveDraft('trip', body); // saving changes nothing about pictures
    assert.deepEqual(keys('site', 'notes/img'), []); assert.equal(keys('drafts', 'drafts/img/trip').length, 3);
    const r = await post({ action: 'publish', slug: 'trip', title: 'trip', date: '2026-01-05', body, from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=trip')).json()).note.sha });
    assert.equal(r.status, 200, JSON.stringify(await r.json().catch(() => ({}))));
    assert.deepEqual(keys('site', 'notes/img'), [`notes/img/trip/${a}`, `notes/img/trip/${b}`].sort()); assert.ok(!mock.files.site.has(`notes/img/trip/${unused}`));
    assert.deepEqual(keys('drafts', 'drafts/'), []); // draft and every waiting picture are gone
    assert.ok(Buffer.compare(mock.files.site.get(`notes/img/trip/${b}`), jpeg()) === 0);
    site.rebuildNow(); const html = fs.readFileSync(path.join(site.dir, 'notes/trip.html'), 'utf8');
    assert.ok(html.includes(`<img src="/notes/img/trip/${a}" alt="the beach" loading="lazy">`)); assert.ok(fs.existsSync(path.join(site.dir, 'notes/img/trip', a)));
    assert.equal(d.slug, 'trip');
  });
  it('the pictures go public before the text, so the page never points at a missing picture', async () => {
    await saveDraft('order', 'x'); const a = await addImage('order'); mock.log.length = 0;
    await post({ action: 'publish', slug: 'order', title: 'order', date: '2026-01-05', body: ref('order', a), from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=order')).json()).note.sha });
    const w = mock.writes().filter((x) => x.repo === 'KayzR1/website').map((x) => x.path); assert.deepEqual(w, [`notes/img/order/${a}`, 'notes/order.md']);
  });
  it('a missing picture stops the publish before anything goes public', async () => {
    await saveDraft('gone', 'x'); mock.log.length = 0;
    const r = await post({ action: 'publish', slug: 'gone', title: 'gone', date: '2026-01-05', body: ref('gone', NAME(5) + '.png'), from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=gone')).json()).note.sha });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, 'image_missing'); assert.equal(mock.writes().filter((w) => w.repo === 'KayzR1/website').length, 0); assert.ok(mock.files.drafts.has('drafts/gone.md'));
  });
  it('pictures written as code are only code, so they need no file', async () => {
    await saveDraft('code', 'x'); const body = `\`\`\`\n${ref('code', NAME(5) + '.png')}\n\`\`\`\n\n\`${ref('code', NAME(6) + '.png')}\`\n\n![x](https://evil.example/a.png)`;
    const r = await post({ action: 'publish', slug: 'code', title: 'code', date: '2026-01-05', body, from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=code')).json()).note.sha });
    assert.equal(r.status, 200);
  });
  it('a picture that belongs to another note cannot be published here', async () => {
    mock.put('site', `notes/img/other/${NAME(7)}.png`, png()); await saveDraft('mine', 'x'); mock.log.length = 0;
    const r = await post({ action: 'publish', slug: 'mine', title: 'mine', date: '2026-01-05', body: ref('other', NAME(7) + '.png'), from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=mine')).json()).note.sha });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, 'image_foreign'); assert.equal(mock.writes().length, 0);
  });
  it('editing a published note: new pictures go public, ones no longer used are removed', async () => {
    await saveDraft('ed', 'x'); const a = await addImage('ed');
    let sha = (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=ed')).json()).note.sha;
    await post({ action: 'publish', slug: 'ed', title: 'ed', date: '2026-01-05', body: ref('ed', a), from: 'draft', sha });
    const b = await addImage('ed'); assert.equal(keys('drafts', 'drafts/img/ed').length, 1);
    sha = (await (await api(site, jar, '/api/notes?op=get&kind=note&slug=ed')).json()).note.sha;
    const r = await post({ action: 'publish', slug: 'ed', title: 'ed', date: '2026-01-05', body: ref('ed', b), from: 'note', sha });
    assert.equal(r.status, 200); assert.deepEqual(keys('site', 'notes/img'), [`notes/img/ed/${b}`]); assert.deepEqual(keys('drafts', 'drafts/'), []);
  });
  it('unpublish moves the pictures back to the private repo with the note', async () => {
    await saveDraft('up', 'x'); const a = await addImage('up'); const body = ref('up', a);
    await post({ action: 'publish', slug: 'up', title: 'up', date: '2026-01-05', body, from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=up')).json()).note.sha });
    const sha = (await (await api(site, jar, '/api/notes?op=get&kind=note&slug=up')).json()).note.sha;
    const r = await post({ action: 'unpublish', slug: 'up', sha }); assert.equal(r.status, 200);
    assert.deepEqual(keys('site', 'notes/img'), []); assert.ok(!mock.files.site.has('notes/up.md'));
    assert.deepEqual(keys('drafts', 'drafts/'), ['drafts/img/up/' + a, 'drafts/up.md'].sort()); site.rebuildNow(); assert.ok(!fs.existsSync(path.join(site.dir, 'notes/img/up')));
    assert.equal((await fetch(`${site.url}/api/images?slug=up&name=${a}`, { headers: { cookie: jar.header() } })).status, 200); // still shows in the editor
  });
  it('unpublish copies the pictures first, so a failure cannot lose them', async () => {
    mock.put('site', 'notes/lose.md', draftMd('lose', ref('lose', NAME(1) + '.png'))); mock.put('site', `notes/img/lose/${NAME(1)}.png`, png());
    mock.beforeWrite = (key, p) => { if (key === 'drafts' && p === 'drafts/lose.md') throw new Error('boom'); };
    const sha = (await (await api(site, jar, '/api/notes?op=get&kind=note&slug=lose')).json()).note.sha;
    const r = await post({ action: 'unpublish', slug: 'lose', sha }); assert.notEqual(r.status, 200);
    assert.ok(mock.files.site.has('notes/lose.md')); assert.ok(mock.files.site.has(`notes/img/lose/${NAME(1)}.png`));
  });
  it('deleting a published note removes its pictures from both repositories; deleting a draft removes the waiting ones', async () => {
    mock.put('site', 'notes/del.md', draftMd('del', ref('del', NAME(1) + '.png'))); mock.put('site', `notes/img/del/${NAME(1)}.png`, png()); mock.put('drafts', `drafts/img/del/${NAME(2)}.png`, png());
    mock.put('site', `notes/img/keep/${NAME(3)}.png`, png());
    const sha = (await (await api(site, jar, '/api/notes?op=get&kind=note&slug=del')).json()).note.sha;
    assert.equal((await post({ action: 'delete', kind: 'note', slug: 'del', sha })).status, 200);
    assert.deepEqual(keys('site', 'notes/img/del'), []); assert.deepEqual(keys('drafts', 'drafts/img/del'), []); assert.equal(keys('site', 'notes/img/keep').length, 1); // another note's folder is untouched
    mock.put('drafts', 'drafts/dd.md', draftMd('dd', 'x')); mock.put('drafts', `drafts/img/dd/${NAME(4)}.png`, png());
    const s2 = (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=dd')).json()).note.sha;
    assert.equal((await post({ action: 'delete', kind: 'draft', slug: 'dd', sha: s2 })).status, 200); assert.deepEqual(keys('drafts', 'drafts/'), []);
  });
  it('every picture write and delete stays inside notes/img or drafts/img', async () => {
    await saveDraft('conf', 'x'); const a = await addImage('conf');
    await post({ action: 'publish', slug: 'conf', title: 'conf', date: '2026-01-05', body: ref('conf', a), from: 'draft', sha: (await (await api(site, jar, '/api/notes?op=get&kind=draft&slug=conf')).json()).note.sha });
    for (const w of imgWrites()) assert.match(w.path, /^(drafts|notes)\/img\/conf\/[a-f0-9]{16}\.(jpg|png)$/);
  });
});

describe('how notes render pictures', () => {
  it('draws only a note\'s own picture addresses, with the alt text escaped', () => {
    const ok = `/notes/img/my-note/${NAME(1)}.jpg`;
    assert.equal(render(`![a "quoted" <b>alt</b>](${ok})`)[0], `<p><img src="${ok}" alt="a &quot;quoted&quot; &lt;b&gt;alt&lt;/b&gt;" loading="lazy"></p>`);
    for (const bad of ['https://evil.example/x.png', '/notes/img/my-note/short.jpg', `/notes/img/My/${NAME(1)}.jpg`, `/notes/img/a/b/${NAME(1)}.jpg`, `/notes/img/x/${NAME(1)}.svg`, `/notes/img/x/${NAME(1)}.gif`, 'javascript:alert(1)', `/notes/img/../x/${NAME(1)}.png`, `//evil.example/notes/img/x/${NAME(1)}.png`, `/notes/img/x/${NAME(1)}.png?x=1`])
      assert.doesNotMatch(render(`![x](${bad})`).join(''), /<img/, bad);
  });
  it('alt text cannot break out of the attribute or smuggle markup', () => {
    const html = render(`![\`x" onerror="alert(1)\` y" onerror="alert(2)](/notes/img/n/${NAME(1)}.png)`).join('');
    assert.equal((html.match(/<img /g) || []).length, 1);
    assert.match(html, /^<p><img src="[^"]+" alt="[^"<>]*" loading="lazy"><\/p>$/); // one tag, exactly three attributes, the quotes in the alt are escaped
    assert.doesNotMatch(render(`![\u0000\u00000\u0000](/notes/img/n/${NAME(1)}.png)`).join(''), /\u0000/);
  });
  it('a picture inside code is just code', () => assert.doesNotMatch(render('`![x](/notes/img/n/' + NAME(1) + '.png)`\n\n```\n![x](/notes/img/n/' + NAME(1) + '.png)\n```').join(''), /<img/));
  it('the server and the renderer find the same pictures in a note', () => {
    const bodies = [`![a](/notes/img/n/${NAME(1)}.png)\n\n\`\`\`\n![b](/notes/img/n/${NAME(2)}.png)\n\`\`\`\n\n\`![c](/notes/img/n/${NAME(3)}.png)\` ![d](/notes/img/n/${NAME(4)}.jpg) ![e](/notes/img/m/${NAME(5)}.jpg)`,
      `~~~\n![x](/notes/img/n/${NAME(1)}.png)\n\`\`\`js\n![y](/notes/img/n/${NAME(2)}.png)\n\`\`\`\n![z](/notes/img/n/${NAME(3)}.png)`, `![a](/notes/img/n/${NAME(1)}.png) ![a](/notes/img/n/${NAME(1)}.png)`, 'no pictures', `\`\`\`\nunclosed ![x](/notes/img/n/${NAME(1)}.png)`];
    for (const b of bodies) assert.deepEqual(imgfmt.refs(b, 'n').sort(), [...new Set(imageRefs(b).filter((r) => r.note === 'n').map((r) => r.name))].sort(), b);
  });
  it('a note page and the notes list still build with pictures around, and a note that starts with a picture still gets a text preview', () => {
    const md = `---\ntitle: Pic\ndate: 2026-02-01\n---\n\n![x](/notes/img/pic/${NAME(1)}.png)\n\nThe real first words.\n`;
    mock.put('site', 'notes/pic.md', md); mock.put('site', `notes/img/pic/${NAME(1)}.png`, png()); site.rebuildNow();
    assert.match(fs.readFileSync(path.join(site.dir, 'notes.html'), 'utf8'), /The real first words\./); assert.match(fs.readFileSync(path.join(site.dir, 'notes/pic.html'), 'utf8'), /<img src="\/notes\/img\/pic\//);
    mock.files.site.delete('notes/pic.md'); mock.files.site.delete(`notes/img/pic/${NAME(1)}.png`); site.rebuildNow();
  });
});

describe('the browser-side scrubber (scripts/image-scrub.mjs)', () => {
  const dirty = {
    'a JPEG with EXIF, GPS, a comment, a thumbnail and junk at the end': jpeg({ extra: [exif, seg(0xfe, Buffer.from('hello')), seg(0xe0, Buffer.from('JFXX\0abc')), seg(0xed, Buffer.from('Photoshop 3.0\0'))], tail: Buffer.from('<script>alert(1)</script>') }),
    'a PNG with text, EXIF, a time stamp and animation chunks': png({ extra: [chunk('tEXt', Buffer.from('Comment\0GPS 35.9 -79.0')), chunk('eXIf', Buffer.from('Exif secret')), chunk('tIME', Buffer.alloc(7)), chunk('acTL', Buffer.alloc(8))] }),
  };
  for (const [name, buf] of Object.entries(dirty)) it(`turns ${name} into something the server accepts, without the secrets`, () => {
    assert.throws(() => imgfmt.inspect(buf), imgfmt.ImageError);
    const clean = Buffer.from(scrub(new Uint8Array(buf))); const info = imgfmt.inspect(clean);
    assert.ok(!clean.includes('GPSLatitude') && !clean.includes('camera-owner-secret') && !clean.includes('script') && !clean.includes('hello') && !clean.includes('Exif') && !clean.includes('GPS 35.9'));
    assert.ok(info.width > 0);
  });
  it('leaves an already clean picture exactly as it was', () => { for (const b of [jpeg(), png()]) assert.ok(Buffer.compare(Buffer.from(scrub(new Uint8Array(b))), b) === 0); });
  it('refuses what is not a picture', () => { assert.throws(() => scrub(new Uint8Array(Buffer.from('<svg></svg>'.padEnd(40)))), Error); assert.throws(() => scrub(new Uint8Array(jpeg().subarray(0, 100))), Error); });
});
