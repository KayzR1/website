'use strict';
// The robot login (a Google service account) that the Pipeline sheet and the calendar both use: a token signed with Node's own crypto, one per
// permission it is asked for. It only ever sees what you shared with it. No packages.
const crypto = require('node:crypto');
const { ApiError } = require('./http');
const down = (m, code) => new ApiError(502, code, m);

const cached = new Map(), pending = new Map(); // by scope: the sheet and the calendar each have their own token
function token(c, scope) { // parallel calls share one login
  if (!pending.has(scope)) pending.set(scope, login(c, scope).finally(() => pending.delete(scope)));
  return pending.get(scope);
}
async function login(c, scope) {
  let key; try { key = JSON.parse(c.sheetKey); if (typeof key.client_email !== 'string' || typeof key.private_key !== 'string') throw new Error(); } catch { throw new ApiError(500, 'misconfigured', 'GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key.'); }
  const had = cached.get(scope); if (had && had.email === key.client_email && had.until > Date.now() + 60000) return had.token;
  const now = Math.floor(Date.now() / 1000), enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: key.client_email, scope, aud: c.googleToken, iat: now, exp: now + 3600 })}`;
  let sig; try { sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url'); } catch { throw new ApiError(500, 'misconfigured', 'The private key in GOOGLE_SERVICE_ACCOUNT_JSON could not be used.'); }
  let r; try { r = await fetch(c.googleToken, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }), signal: AbortSignal.timeout(15000) }); } catch { throw down('Could not reach Google.', 'sheet_down'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok || typeof d.access_token !== 'string') throw down('Google did not accept the service account key.', 'sheet_denied');
  cached.set(scope, { email: key.client_email, token: d.access_token, until: Date.now() + (Number(d.expires_in) || 3000) * 1000 });
  return d.access_token;
}

module.exports = { token };
