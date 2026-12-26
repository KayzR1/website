'use strict';
const { cfg } = require('./config');
const { seal, open } = require('./crypto');
const { ApiError, addCookie, cookie, parseCookies } = require('./http');

const SESSION = '__Host-admin_session', OAUTH = '__Host-admin_oauth';

async function tokenRequest(c, params) {
  let r;
  try {
    r = await fetch(`${c.ghWeb}/login/oauth/access_token`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: c.clientId, client_secret: c.clientSecret, ...params }), signal: AbortSignal.timeout(15000),
    });
  } catch { throw new ApiError(502, 'github_unreachable', 'Could not reach GitHub.'); }
  let d = {}; try { d = await r.json(); } catch { /* handled below */ }
  return d;
}
const toSession = (c, d, prev) => {
  const now = Date.now();
  return { ...prev, at: d.access_token, rt: d.refresh_token, ate: now + (d.expires_in || 28800) * 1000, rte: now + (d.refresh_token_expires_in || 15897600) * 1000 };
};

function readSession(req, c) {
  const raw = parseCookies(req.headers.cookie)[SESSION];
  const s = raw && open(raw, c.sessionSecret, 'session');
  if (!s || typeof s !== 'object') return null;
  return s;
}
// Page load: cookie must be genuine, belong to the allowed user and be inside the 24h window.
function checkSession(req, c) {
  const s = readSession(req, c);
  if (!s) throw new ApiError(401, 'no_session', 'Not signed in.');
  if (String(s.uid) !== c.allowedId) throw new ApiError(403, 'forbidden', 'This account is not allowed.');
  if (Date.now() >= s.sexp) throw new ApiError(401, 'session_expired', 'Your session ended.');
  return s;
}
// API: same checks, and a fresh access token. A failed refresh never clears the cookie, because a
// parallel request may have just rotated it (refresh tokens are single use).
async function requireSession(req, res, c) {
  const s = checkSession(req, c);
  if (s.ate - Date.now() > 60000) return s;
  if (Date.now() >= s.rte) throw new ApiError(401, 'session_expired', 'Your session ended.');
  const d = await tokenRequest(c, { grant_type: 'refresh_token', refresh_token: s.rt });
  if (!d.access_token || !d.refresh_token) throw new ApiError(401, 'refresh_failed', 'Could not refresh the session.');
  const next = toSession(c, d, s);
  setSession(res, c, next);
  return next;
}
function setSession(res, c, s) {
  const maxAge = Math.max(1, Math.floor((s.sexp - Date.now()) / 1000));
  addCookie(res, cookie(SESSION, seal(s, c.sessionSecret, 'session'), maxAge));
}
const clearSession = (res) => addCookie(res, cookie(SESSION, '', 0));

async function revokeGrant(c, accessToken) {
  try {
    const r = await fetch(`${c.ghApi}/applications/${encodeURIComponent(c.clientId)}/grant`, {
      method: 'DELETE', signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Basic ' + Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken }),
    });
    return r.status === 204;
  } catch { return false; }
}
module.exports = { SESSION, OAUTH, tokenRequest, toSession, readSession, checkSession, requireSession, setSession, clearSession, revokeGrant };
