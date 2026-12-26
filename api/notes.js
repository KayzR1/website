'use strict';
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const { forSpace } = require('./_lib/spaces');
const core = require('./_lib/notes-core');

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);
    if (req.method === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams; const op = q.get('op') || 'list';
      if (op === 'me') return json(res, 200, { user: { login: s.login, id: s.uid }, sessionEndsAt: s.sexp });
      const cs = forSpace(c, q.get('space') || 'notes');
      if (op === 'get') return json(res, 200, await core.readOne(cs, s.at, q));
      if (op === 'list') { const [notes, drafts] = [await core.entries(cs, s.at, cs.site), await core.entries(cs, s.at, cs.drafts)]; return json(res, 200, { notes, drafts }); }
      throw new ApiError(400, 'bad_request', 'Unknown operation.');
    }
    const b = await readJson(req);
    return json(res, 200, await core.write(forSpace(c, b.space || 'notes'), s.at, b));
  } catch (e) { fail(res, e); }
};
