'use strict';
const sf = require('./_lib/search-format');
const engine = require('./_lib/search-engine');
const { parseSaved, withNew, embedQuestion } = require('./_lib/live-vectors');
const gh = require('./_lib/github');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const { allPieces } = require('./_lib/memory-pieces');

const KINDS = ['entry', 'note', 'project', 'pipeline'], DAYS = ['30', '90', '365'];
// only one kind of thing, and/or only what is dated within the last so many days (a project has no date, so a period leaves it out)
function narrow(pieces, kind, days) {
  const since = days ? new Date(Date.now() - Number(days) * 864e5).toISOString().slice(0, 10) : '';
  return pieces.filter((p) => (!kind || p.kind === kind) && (!since || (p.date && (p.date.length === 7 ? `${p.date}-01` : p.date.slice(0, 10)) >= since)));
}

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method !== 'GET') throw new ApiError(405, 'method', 'Method not allowed.');
    checkRead(req);
    const s = await requireSession(req, res, c);
    const params = new URL(req.url, 'http://x').searchParams, q = params.get('q'), kind = params.get('kind'), days = params.get('days');
    if (kind && !KINDS.includes(kind)) throw new ApiError(400, 'invalid', 'Unknown kind.');
    if (days && !DAYS.includes(days)) throw new ApiError(400, 'invalid', 'Unknown period.');
    let results;
    try {
      sf.words(q); // checks the question first, before anything is fetched
      const pieces = narrow(await allPieces(c, s.at), kind, days);
      const meaning = await Promise.race([ // the meaning part may take a moment on a cold start: past four seconds the words alone answer
        (async () => { const [raw, qv] = await Promise.all([gh.getFile(c, s.at, c.drafts, 'memory/vectors.json'), embedQuestion(q)]); return qv ? { qv, vectors: await withNew(pieces, parseSaved(raw)) } : null; })(),
        new Promise((done) => { setTimeout(() => done(null), 4000).unref(); })]);
      results = engine.find(pieces, q, meaning || {});
    } catch (e) { if (e instanceof sf.SearchError) throw new ApiError(400, 'invalid', e.message); throw e; }
    return json(res, 200, { q, results });
  } catch (e) { fail(res, e); }
};
