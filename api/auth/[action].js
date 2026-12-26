'use strict';
const { cfg, missing } = require('../_lib/config');
const { ApiError, applySecurity, addCookie, cookie, parseCookies, json, fail, checkWrite } = require('../_lib/http');
const { seal, open, rand, challenge, same } = require('../_lib/crypto');
const S = require('../_lib/session');
const { messagePage } = require('../_lib/pages');

const redirect = (res, to) => { applySecurity(res); res.statusCode = 302; res.setHeader('Location', to); res.end(); };

function login(req, res, c) {
  const state = rand(), verifier = rand();
  addCookie(res, cookie(S.OAUTH, seal({ state, verifier, exp: Date.now() + 600000 }, c.sessionSecret, 'oauth'), 600));
  const q = new URLSearchParams({
    client_id: c.clientId, redirect_uri: `${c.origin}/api/auth/callback`, state,
    code_challenge: challenge(verifier), code_challenge_method: 'S256', allow_signup: 'false',
  });
  redirect(res, `${c.ghWeb}/login/oauth/authorize?${q}`);
}

async function callback(req, res, c) {
  const q = new URL(req.url, 'http://x').searchParams;
  const o = open(parseCookies(req.headers.cookie)[S.OAUTH], c.sessionSecret, 'oauth');
  addCookie(res, cookie(S.OAUTH, '', 0)); // single use, whatever happens next
  const retry = { href: '/api/auth/login', label: 'Try again' };
  if (q.get('error')) return messagePage(res, 400, 'Sign-in cancelled', 'GitHub did not complete the sign-in.', retry);
  if (!o || Date.now() > o.exp || !q.get('state') || !same(q.get('state'), o.state) || !q.get('code')) {
    return messagePage(res, 400, 'Sign-in failed', 'The sign-in link was invalid or expired.', retry);
  }
  const d = await S.tokenRequest(c, { code: q.get('code'), redirect_uri: `${c.origin}/api/auth/callback`, code_verifier: o.verifier });
  if (!d.access_token) return messagePage(res, 400, 'Sign-in failed', 'GitHub rejected the sign-in.', retry);
  let user;
  try {
    const r = await fetch(`${c.ghApi}/user`, { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${d.access_token}` }, signal: AbortSignal.timeout(15000) });
    user = r.ok ? await r.json() : null;
  } catch { user = null; }
  if (!user || !Number.isInteger(user.id)) return messagePage(res, 502, 'Sign-in failed', 'Could not read your GitHub account.', retry);
  if (String(user.id) !== c.allowedId) {
    await S.revokeGrant(c, d.access_token); // the wrong account keeps nothing
    return messagePage(res, 403, 'Not allowed', 'This GitHub account is not allowed here.');
  }
  S.setSession(res, c, S.toSession(c, d, { uid: user.id, login: String(user.login || '').slice(0, 40), sexp: Date.now() + c.sessionMs }));
  redirect(res, '/admin');
}

async function logout(req, res, c) {
  checkWrite(req);
  let s = S.readSession(req, c), revoked = false;
  if (s && String(s.uid) === c.allowedId) {
    try {
      if (s.ate - Date.now() < 60000 && Date.now() < s.rte) { const d = await S.tokenRequest(c, { grant_type: 'refresh_token', refresh_token: s.rt }); if (d.access_token) s = S.toSession(c, d, s); }
      revoked = await S.revokeGrant(c, s.at);
    } catch { revoked = false; }
  }
  S.clearSession(res);
  json(res, 200, { ok: true, revoked });
}

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) return messagePage(res, 503, 'Not set up yet', 'The admin page is not configured.');
    const action = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean).pop();
    if (action === 'login' && req.method === 'GET') return login(req, res, c);
    if (action === 'callback' && req.method === 'GET') return await callback(req, res, c);
    if (action === 'logout' && req.method === 'POST') return await logout(req, res, c);
    throw new ApiError(404, 'not_found', 'Not found.');
  } catch (e) { fail(res, e); }
};
