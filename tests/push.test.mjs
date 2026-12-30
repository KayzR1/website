// Run: node --test tests/push.test.mjs   (mock GitHub and a stubbed push service; no network, no real keys)
// Web Push (the login and the sealed message), the list of phones, the push list behind /api/projects, and the hourly notify script.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api } from './support.mjs';

const require = createRequire(import.meta.url);
const wp = require('../api/_lib/webpush.js'), pf = require('../api/_lib/push-format.js');

// a phone: its own key pair and secret, as the browser makes them
const phone = (endpoint = 'https://web.push.apple.com/abc123') => {
  const e = crypto.createECDH('prime256v1'); e.generateKeys(); const auth = crypto.randomBytes(16);
  return { sub: { endpoint, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }, privateKey: e.getPrivateKey().toString('base64url') };
};
const vapidKeys = () => ({ ...wp.makeKeys(), subject: 'https://kartavyahirani.com' });

describe('webpush', () => {
  it('seals a message that only the phone can open, and a different message each time', () => {
    const p = phone(), a = wp.encrypt('Follow up with Acme (due today)', p.sub.keys), b = wp.encrypt('Follow up with Acme (due today)', p.sub.keys);
    assert.notDeepEqual(a, b); assert.ok(!a.toString('utf8').includes('Acme'));
    assert.equal(wp.decrypt(a, { privateKey: p.privateKey, ...p.sub.keys }), 'Follow up with Acme (due today)');
    const other = phone(); assert.throws(() => wp.decrypt(a, { privateKey: other.privateKey, ...other.sub.keys }));
    assert.throws(() => wp.encrypt('x'.repeat(4000), p.sub.keys), /too long/); assert.throws(() => wp.encrypt('x', { p256dh: 'AAAA', auth: 'AAAA' }), /not valid/);
  });
  it('signs the login with the private key, for the push service that will receive it', () => {
    const k = vapidKeys(), h = wp.vapid('https://web.push.apple.com/abc123', k), [, t, kk] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
    assert.equal(kk, k.publicKey); const [hd, bd, sg] = t.split('.'); const body = JSON.parse(Buffer.from(bd, 'base64url'));
    assert.equal(body.aud, 'https://web.push.apple.com'); assert.equal(body.sub, 'https://kartavyahirani.com'); assert.ok(body.exp > Date.now() / 1000 && body.exp <= Date.now() / 1000 + 13 * 3600);
    const pub = Buffer.from(k.publicKey, 'base64url'), key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(crypto.verify('sha256', Buffer.from(`${hd}.${bd}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sg, 'base64url')));
  });
  it('sends, and tells apart a delivered message, a phone that has gone, and a failure', async () => {
    const k = vapidKeys(), p = phone(), seen = [];
    const via = (status) => async (url, o) => { seen.push({ url, o }); return { status }; };
    assert.equal(await wp.send(p.sub, '{"body":"hi"}', k, { fetchImpl: via(201) }), 'sent');
    const { o } = seen[0]; assert.equal(o.method, 'POST'); assert.equal(o.headers['content-encoding'], 'aes128gcm'); assert.match(o.headers.authorization, /^vapid t=/); assert.equal(wp.decrypt(o.body, { privateKey: p.privateKey, ...p.sub.keys }), '{"body":"hi"}');
    assert.equal(await wp.send(p.sub, 'x', k, { fetchImpl: via(410) }), 'gone'); assert.equal(await wp.send(p.sub, 'x', k, { fetchImpl: via(404) }), 'gone');
    assert.equal(await wp.send(p.sub, 'x', k, { fetchImpl: via(500) }), 'failed'); assert.equal(await wp.send(p.sub, 'x', k, { fetchImpl: async () => { throw new Error('down'); } }), 'failed');
  });
});

describe('push-format', () => {
  it('accepts a real push service address and keys, and nothing else', () => {
    const p = phone().sub; assert.deepEqual(pf.clean(p), p); assert.ok(pf.clean(phone('https://fcm.googleapis.com/fcm/send/x').sub)); assert.ok(pf.clean(phone('https://abc.notify.windows.com/w/x').sub));
    for (const bad of [null, [], {}, { ...p, endpoint: 'http://web.push.apple.com/x' }, { ...p, endpoint: 'https://evil.example/x' }, { ...p, endpoint: 'https://user:pw@web.push.apple.com/x' }, { ...p, endpoint: 'https://web.push.apple.com:8443/x' },
      { ...p, endpoint: 'https://web.push.apple.com/' + 'x'.repeat(700) }, { ...p, endpoint: 'https://127.0.0.1/x' }, { endpoint: p.endpoint }, { ...p, keys: { ...p.keys, auth: 'short' } }, { ...p, keys: { ...p.keys, p256dh: 'AAAA' } }]) assert.throws(() => pf.clean(bad), pf.PushError);
  });
  it('keeps up to five phones, replaces the same one, and round-trips', () => {
    let list = []; for (let i = 0; i < 5; i++) list = pf.add(list, phone(`https://web.push.apple.com/d${i}`).sub);
    assert.throws(() => pf.add(list, phone('https://web.push.apple.com/d9').sub), /Up to 5/); assert.equal(pf.add(list, phone('https://web.push.apple.com/d2').sub).length, 5);
    assert.deepEqual(pf.parse(pf.serialize(list)), list); assert.deepEqual(pf.parse(null), []); assert.throws(() => pf.parse('{'), pf.PushError); assert.throws(() => pf.parse('{"x":1}'), pf.PushError);
    assert.equal(pf.remove(list, list[0].endpoint).length, 4);
  });
});

describe('the push list (behind /api/projects)', () => {
  let mock, site, jar; const FILE = 'memory/push.json'; const pub = wp.makeKeys().publicKey;
  const get = async () => { const r = await api(site, jar, '/api/projects?push=1'); return { status: r.status, body: await r.json() }; };
  const post = async (b, extra) => { const r = await api(site, jar, '/api/projects', { action: 'push', ...b }, extra); return { status: r.status, body: await r.json() }; };
  const stored = () => (mock.files.drafts.has(FILE) ? pf.parse(mock.files.drafts.get(FILE)) : []);
  before(async () => { process.env.PUSH_PUBLIC_KEY = pub; mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); delete process.env.PUSH_PUBLIC_KEY; delete process.env.ADMIN_PUSH_HOSTS; });
  beforeEach(async () => { mock.files.drafts.delete(FILE); mock.dispatches.length = 0; mock.runs.length = 0; process.env.PUSH_PUBLIC_KEY = pub; jar = (await signIn(site, mock)).jar; });

  it('gives the page the public key and which phones are on, as short ids, never the addresses', async () => {
    const g = await get(); assert.equal(g.status, 200); assert.equal(g.body.push.key, pub); assert.deepEqual(g.body.push.devices, []);
    const p = phone(); assert.equal((await post({ op: 'subscribe', subscription: p.sub })).status, 200);
    const g2 = await get(); assert.deepEqual(g2.body.push.devices, [pf.idOf(p.sub.endpoint)]); assert.ok(!JSON.stringify(g2.body).includes('apple.com'));
  });
  it('saves a phone in the private repo, once, and forgets it when asked', async () => {
    const p = phone(); await post({ op: 'subscribe', subscription: p.sub }); await post({ op: 'subscribe', subscription: p.sub });
    assert.deepEqual(stored(), [p.sub]); const r = await post({ op: 'unsubscribe', endpoint: p.sub.endpoint }); assert.equal(r.status, 200); assert.deepEqual(r.body.push.devices, []); assert.deepEqual(stored(), []);
  });
  it('refuses odd subscriptions, an unknown action and a missing key, and saves nothing', async () => {
    for (const sub of [{ endpoint: 'https://evil.example/x', keys: phone().sub.keys }, { endpoint: 'http://web.push.apple.com/x', keys: phone().sub.keys }, 'x', null]) assert.equal((await post({ op: 'subscribe', subscription: sub })).status, 400);
    assert.equal((await post({ op: 'nope' })).status, 400); assert.equal((await post({ op: 'unsubscribe', endpoint: 5 })).status, 400); assert.equal(mock.files.drafts.has(FILE), false);
    delete process.env.PUSH_PUBLIC_KEY; const g = await get(); assert.equal(g.body.push.key, null); const r = await post({ op: 'subscribe', subscription: phone().sub }); assert.equal(r.status, 400); assert.equal(r.body.error, 'not_set_up');
  });
  it('reports a damaged file instead of overwriting it', async () => {
    mock.put('drafts', FILE, '{ nope'); assert.equal((await get()).status, 422); assert.equal((await post({ op: 'subscribe', subscription: phone().sub })).status, 422); assert.equal(mock.files.drafts.get(FILE), '{ nope');
  });
  it('is for the owner only, and a write needs the right Origin', async () => {
    assert.equal((await fetch(`${site.url}/api/projects?push=1`)).status, 401);
    assert.equal((await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' })).status, 401);
    assert.equal((await post({ op: 'subscribe', subscription: phone().sub }, { origin: 'https://evil.example' })).status, 403); assert.equal(mock.files.drafts.has(FILE), false);
  });
});

describe('the notify script', () => {
  const ns = import('../scripts/memory/notify.mjs');
  const E = (o) => require('../api/_lib/memory-format.js').cleanEntry({ id: 'x:1', date: '2026-12-08', type: 'daily', title: 't', created: '2026-12-09T00:00:00Z', source: 'manual', ...o });
  const item = (o) => ({ id: 'jobs-2', group: 'jobs', name: 'Acme', status: 'Sent', sent: '2026-12-01', due: '2026-12-15', ...o });

  it('picks follow-ups, deadlines and starts that are due, a missed log in a logging streak, and a story waiting for an answer', async () => {
    const { due } = await ns; const today = '2026-12-15';
    const m = await due({ today, hour: 10, items: [item(), item({ id: 'jobs-3', name: 'Old', due: '2026-12-01' }), item({ id: 'jobs-4', name: 'Later', due: '2026-12-20' }), item({ id: 'jobs-5', name: 'Shut', status: 'Rejected', due: '2026-12-15' }),
      { id: 'hackathons-2', group: 'hackathons', name: 'AlphaHack', status: 'Not started', starts: '2026-12-16', ends: '2026-12-17', due: '2026-12-16' },
      { id: 'hackathons-3', group: 'hackathons', name: 'AppliedHack', status: 'Sent', starts: '2027-02-01', ends: '2027-02-01', due: '2026-12-16', sent: '2026-12-01' }], // applied already: no apply-by alert
      entries: [E({ id: 'd:1', date: '2026-12-13' })], candidates: [{ id: 'cand-1', status: 'new', title: 'Skylane at 300 drones' }, { id: 'cand-2', status: 'drafted', title: 'x' }] });
    const body = (k) => m.filter((x) => x.key.startsWith(k)).map((x) => x.body);
    assert.deepEqual(body('followup'), ['Follow up with Acme (due today)']); assert.deepEqual(body('deadline'), ['AlphaHack: apply by tomorrow']); assert.deepEqual(body('hackathon'), ['AlphaHack starts tomorrow']);
    assert.deepEqual(Object.fromEntries(m.map((x) => [x.key.split(':')[0], x.go])), { followup: 'pipeline:jobs', deadline: 'pipeline:hackathons', hackathon: 'pipeline:hackathons', log: 'capture', draft: 'posts' }, 'each message knows where to take you');
    assert.deepEqual([...new Set(m.map((x) => x.title))].sort(), ['Daily log', 'Deadline', 'Follow up', 'Hackathon', 'Post story'], 'the title says what kind: the phone adds "from Cortex" itself');
    assert.deepEqual(body('log'), ["You didn't write yesterday's log."]); assert.deepEqual(body('draft'), ['Waiting for your answer: Skylane at 300 drones']);
    assert.equal((await due({ today, hour: 8, items: [], entries: [E({ date: '2026-12-13' })], candidates: [] })).filter((x) => x.key.startsWith('log')).length, 0, 'not before nine');
    assert.equal((await due({ today, hour: 10, items: [], entries: [E({ date: '2026-12-14' })], candidates: [] })).length, 0, 'yesterday is written');
    assert.equal((await due({ today, hour: 10, items: [], entries: [E({ date: '2026-11-20' })], candidates: [] })).length, 0, 'no nagging once the habit has stopped');
  });

  describe('a run', () => {
    let tmp, calls, status; const keys = wp.makeKeys(), p = phone();
    const env = (o = {}) => { for (const k of ['TEST', 'NOW']) delete process.env[k]; Object.assign(process.env, { MEMORY_DIR: path.join(tmp, 'memory'), PLAN_FILE: path.join(tmp, 'plan.json'), PUSH_PUBLIC_KEY: keys.publicKey, PUSH_PRIVATE_KEY: keys.privateKey, NOW: '2026-12-15T15:00:00Z' }, o); };
    const read = (f) => JSON.parse(fs.readFileSync(path.join(tmp, f), 'utf8'));
    beforeEach(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ntf-')); fs.mkdirSync(path.join(tmp, 'memory')); calls = []; status = 201;
      fs.writeFileSync(path.join(tmp, 'memory', 'push.json'), pf.serialize([p.sub]));
      fs.writeFileSync(path.join(tmp, 'memory', 'candidates.json'), require('../api/_lib/candidates-format.js').serializeCandidates([require('../api/_lib/candidates-format.js').cleanCandidate({ id: 'cand-2026-12-10-ab12', status: 'new', created: '2026-12-10T00:00:00Z', updated: '2026-12-10T00:00:00Z', title: 'Skylane at 300 drones', why: ['A number'], question: 'What broke?', answer: '', score: 8, entries: [{ id: 'pr:a/b#1', date: '2026-12-08', type: 'shipped', repo: null, title: 'Grid', facts: [], links: [] }] })]));
      globalThis.fetch = async (url, o) => { calls.push({ url, o }); return { status }; };
    });
    const real = globalThis.fetch; after(() => { globalThis.fetch = real; });
    it('plans once, records it, sends it sealed, and plans nothing the second time', async () => {
      const { plan, send } = await ns; env(); await plan(); const msgs = read('plan.json'); assert.deepEqual(msgs.map((m) => m.key), ['draft:cand-2026-12-10-ab12']);
      assert.deepEqual(Object.keys(read('memory/notified.json')), ['draft:cand-2026-12-10-ab12']);
      await send(); assert.equal(calls.length, 1); assert.equal(calls[0].url, p.sub.endpoint);
      const got = JSON.parse(wp.decrypt(calls[0].o.body, { privateKey: p.privateKey, ...p.sub.keys })); assert.deepEqual(got, { title: 'Post story', body: 'Waiting for your answer: Skylane at 300 drones', tag: 'draft:cand-2026-12-10-ab12', go: 'posts' });
      await plan(); assert.deepEqual(read('plan.json'), []); calls.length = 0; await send(); assert.equal(calls.length, 0);
    });
    it('waits while you are asleep and plans nothing', async () => {
      const { plan } = await ns; env({ NOW: '2026-12-15T07:00:00Z' }); await plan(); assert.deepEqual(read('plan.json'), []); assert.equal(fs.existsSync(path.join(tmp, 'memory', 'notified.json')), false);
    });
    it('does nothing when no phone is on, and forgets a phone that has unsubscribed', async () => {
      const { plan, send } = await ns; fs.writeFileSync(path.join(tmp, 'memory', 'push.json'), pf.serialize([])); env(); await plan(); assert.deepEqual(read('plan.json'), []);
      fs.writeFileSync(path.join(tmp, 'memory', 'push.json'), pf.serialize([p.sub])); status = 410; await plan(); await send(); assert.deepEqual(read('memory/push.json'), { devices: [] });
    });
    it('stops with a clear error when the keys are missing', async () => {
      const { plan, send } = await ns; env(); await plan(); delete process.env.PUSH_PRIVATE_KEY; await assert.rejects(send(), /not set as secrets/);
    });
  });
});
