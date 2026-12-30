'use strict';
// Web Push without a package: the VAPID login (RFC 8292) and the encrypted message (RFC 8291, aes128gcm), with Node's own crypto.
// The push service (Apple, Google, Mozilla) only ever sees the encrypted bytes; the phone's own key opens them.
const crypto = require('node:crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// a fresh key pair for the sender: { publicKey, privateKey } as base64url (65-byte public point, 32-byte private scalar)
function makeKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' }), prv = privateKey.export({ format: 'jwk' });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), privateKey: prv.d };
}

// the Authorization header that proves the message comes from the holder of the private key
function vapid(endpoint, { subject, publicKey, privateKey }, now = Date.now()) {
  const pub = unb64u(publicKey); if (pub.length !== 65 || pub[0] !== 4) throw new Error('The public push key is not valid.');
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })), body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
}

// the body of the request: the text, sealed so only the subscribed phone can read it
function encrypt(text, { p256dh, auth }) {
  const ua = unb64u(p256dh), secret = unb64u(auth); if (ua.length !== 65 || secret.length !== 16) throw new Error('The subscription keys are not valid.');
  const eph = crypto.createECDH('prime256v1'); eph.generateKeys(); const as = eph.getPublicKey();
  const shared = eph.computeSecret(ua), salt = crypto.randomBytes(16);
  const prk = hkdf(secret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
  const cek = hkdf(salt, prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const data = Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])]); if (data.length > 3800) throw new Error('The message is too long.');
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce), sealed = Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, sealed]);
}

// the other way, for the tests (and nothing else): what the phone does with a message
function decrypt(body, { privateKey, p256dh, auth }) {
  const salt = body.subarray(0, 16), idlen = body[20], as = body.subarray(21, 21 + idlen), sealed = body.subarray(21 + idlen);
  const ua = crypto.createECDH('prime256v1'); ua.setPrivateKey(unb64u(privateKey)); const shared = ua.computeSecret(as);
  const prk = hkdf(unb64u(auth), shared, Buffer.concat([Buffer.from('WebPush: info\0'), unb64u(p256dh), as]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(salt, prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, prk, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(sealed.subarray(sealed.length - 16)); const out = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
  return out.subarray(0, out.lastIndexOf(2)).toString('utf8');
}

// send one message. -> 'sent', 'gone' (the phone unsubscribed: forget it) or 'failed'
async function send(sub, text, vapidKeys, { fetchImpl = fetch, ttl = 86400 } = {}) {
  let r;
  try {
    r = await fetchImpl(sub.endpoint, { method: 'POST', headers: { authorization: vapid(sub.endpoint, vapidKeys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(ttl), urgency: 'normal' }, body: encrypt(text, sub.keys), signal: AbortSignal.timeout(10000) });
  } catch { return 'failed'; }
  return r.status >= 200 && r.status < 300 ? 'sent' : r.status === 404 || r.status === 410 ? 'gone' : 'failed';
}

module.exports = { makeKeys, vapid, encrypt, decrypt, send };
