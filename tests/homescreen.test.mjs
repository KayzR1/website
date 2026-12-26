// Run: node --test tests/homescreen.test.mjs   (what makes /admin installable as a Home Screen app)
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMock, startSite, signIn, repoRoot } from './support.mjs';

const read = (p) => fs.readFileSync(path.join(repoRoot, p));
const manifest = JSON.parse(read('admin/manifest.webmanifest'));
const pngSize = (b) => { assert.equal(b.subarray(1, 4).toString(), 'PNG'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

describe('the web app manifest', () => {
  it('opens /admin full screen, within its scope, in the site colours', () => {
    assert.equal(manifest.display, 'standalone'); assert.equal(manifest.start_url, '/admin'); assert.ok(manifest.start_url.startsWith(manifest.scope));
    assert.equal(manifest.background_color, '#f4f1ea'); assert.equal(manifest.theme_color, '#f4f1ea'); assert.ok(manifest.name && manifest.short_name.length <= 12);
  });
  it('lists real icons of the sizes it claims, including a maskable one and the sizes phones ask for', () => {
    const sizes = new Set();
    for (const i of manifest.icons) { const [w, h] = pngSize(read(i.src.slice(1))); assert.equal(i.sizes, `${w}x${h}`); assert.equal(i.type, 'image/png'); sizes.add(w); }
    assert.ok(sizes.has(192) && sizes.has(512)); assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
    assert.deepEqual(pngSize(read('admin/apple-touch-icon.png')), [180, 180]);
  });
  it('is served beside the other admin files, so the same headers apply, and the icons need no sign-in', async () => {
    const mock = await startMock(); const site = await startSite(mock, {});
    try {
      for (const p of ['/admin/manifest.webmanifest', '/admin/icon-192.png', '/admin/icon-512.png', '/admin/icon-maskable-512.png', '/admin/apple-touch-icon.png']) {
        const r = await fetch(site.url + p); assert.equal(r.status, 200, p); assert.match(r.headers.get('x-robots-tag') || '', /noindex/, p);
      }
    } finally { await site.close(); await mock.close(); }
  });
});

describe('the admin pages', () => {
  it('link the manifest and the iPhone icon, on the sign-in page and the editor page', async () => {
    const mock = await startMock(); const site = await startSite(mock, {});
    try {
      const { jar } = await signIn(site, mock);
      for (const [name, headers] of [['sign-in page', {}], ['editor page', { cookie: jar.header() }]]) {
        const html = await (await fetch(site.url + '/admin', { headers })).text();
        assert.match(html, /<link rel="manifest" href="\/admin\/manifest\.webmanifest">/, name); assert.match(html, /<link rel="apple-touch-icon" href="\/admin\/apple-touch-icon\.png">/, name);
        assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/, name); assert.match(html, /viewport-fit=cover/, name);
        assert.equal(/id="app"/.test(html), name === 'editor page', name);
      }
    } finally { await site.close(); await mock.close(); }
  });
  it('allow the browser to read the manifest under the strict CSP, and nothing else loosened', () => {
    const { CSP } = (() => { const src = read('api/_lib/http.js').toString(); return { CSP: /const CSP = "([^"]+)"/.exec(src)[1] }; })();
    assert.match(CSP, /manifest-src 'self'/); assert.match(CSP, /default-src 'none'/); assert.match(CSP, /script-src 'self';/); assert.doesNotMatch(CSP, /unsafe|\*/);
    const vercel = JSON.parse(read('vercel.json')); const values = vercel.headers.flatMap((h) => h.headers).filter((h) => h.key === 'Content-Security-Policy').map((h) => h.value);
    assert.ok(values.length >= 1); for (const v of values) assert.equal(v, CSP);
  });
  it('the public site does not link to the admin, the manifest or the icons', () => {
    for (const f of fs.readdirSync(repoRoot).filter((f) => f.endsWith('.html')).concat(['style.css', 'drones.js'])) assert.doesNotMatch(read(f).toString(), /manifest|apple-touch|\/admin/i, f);
  });
});
