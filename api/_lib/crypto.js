'use strict';
const crypto = require('node:crypto');

const key = (secret) => { const k = Buffer.from(secret, 'base64'); if (k.length !== 32) throw new Error('bad SESSION_SECRET'); return k; };

// AES-256-GCM. `purpose` is authenticated, so an OAuth-state cookie can never pass as a session.
function seal(obj, secret, purpose) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(secret), iv);
  c.setAAD(Buffer.from(purpose));
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return 'v1.' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
function open(str, secret, purpose) {
  try {
    if (typeof str !== 'string' || !str.startsWith('v1.') || str.length > 3800) return null;
    const b = Buffer.from(str.slice(3), 'base64url');
    if (b.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key(secret), b.subarray(0, 12));
    d.setAAD(Buffer.from(purpose));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; }
}
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
const challenge = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
module.exports = { seal, open, rand, challenge, same };
