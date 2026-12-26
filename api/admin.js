'use strict';
const { cfg, missing } = require('./_lib/config');
const { ApiError, applySecurity } = require('./_lib/http');
const { checkSession } = require('./_lib/session');
const { messagePage, signInPage, shell } = require('./_lib/pages');

// GET /admin: the editor only for a genuine session of the allowed user; otherwise the sign-in page.
module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return messagePage(res, 405, 'Not allowed', 'Method not allowed.');
    const c = cfg();
    if (missing(c).length) return messagePage(res, 503, 'Not set up yet', 'The admin page is not configured. Add the environment variables in Vercel.');
    // No cross-site check here: right after GitHub redirects back, the browser marks this page request cross-site.
    // A page view leaks nothing (other sites cannot read it). The data API does refuse cross-site requests.
    try { checkSession(req, c); } catch (e) {
      if (e instanceof ApiError && e.status === 403) return messagePage(res, 403, 'Not allowed', 'This GitHub account is not allowed here.');
      return signInPage(res);
    }
    return shell(res);
  } catch (e) {
    console.error('admin page error:', e && e.name);
    return messagePage(res, e instanceof ApiError ? e.status : 500, 'Error', 'Something went wrong.');
  }
};
