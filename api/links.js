'use strict';
const lf = require('./_lib/links-format');
const { parseSaved, withNew } = require('./_lib/live-vectors');
const gh = require('./_lib/github');
const { allPieces } = require('./_lib/memory-pieces');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead } = require('./_lib/http');
const { requireSession } = require('./_lib/session');

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method !== 'GET') throw new ApiError(405, 'method', 'Method not allowed.');
    checkRead(req);
    const s = await requireSession(req, res, c);
    const [pieces, raw] = await Promise.all([allPieces(c, s.at), gh.getFile(c, s.at, c.drafts, 'memory/vectors.json')]);
    const vectors = await withNew(pieces, parseSaved(raw));
    return json(res, 200, lf.build(pieces, vectors));
  } catch (e) { fail(res, e); }
};
