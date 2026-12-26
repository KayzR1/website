'use strict';
const mf = require('./_lib/memory-format');
const bf = require('./_lib/brief-format');
const marks = require('./_lib/marks-format');
const gh = require('./_lib/github');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead } = require('./_lib/http');
const { requireSession } = require('./_lib/session');

// The start-of-day brief (read only, owner only): built from the newest two months of the log.
module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method !== 'GET') throw new ApiError(405, 'method', 'Method not allowed.');
    checkRead(req);
    const s = await requireSession(req, res, c);
    const names = (await gh.listDir(c, s.at, c.drafts, 'memory', true)).map((f) => f.name.match(/^(\d{4}-\d{2})\.json$/)?.[1]).filter(Boolean).sort().reverse().slice(0, 2);
    const [files, mfiles] = await Promise.all([Promise.all(names.map((m) => gh.getFile(c, s.at, c.drafts, mf.fileOf(m)))), Promise.all(names.map((m) => gh.getFile(c, s.at, c.drafts, marks.fileOf(m))))]);
    const entries = [];
    files.forEach((f, i) => {
      if (!f) return; let items = null; try { if (mfiles[i]) items = marks.parseFile(mfiles[i].text); } catch (e) { if (!(e instanceof marks.MarksError)) throw e; /* a damaged marks file: the brief just has no to-dos for that month */ }
      try { entries.push(...marks.attach(mf.parseMonth(f.text), items).map((e) => ({ ...e, month: names[i], sha: mfiles[i] ? mfiles[i].sha : null }))); } catch (e) { if (!(e instanceof mf.MemoryError)) throw e; /* a broken month is skipped; the Log tab says which */ }
    });
    return json(res, 200, bf.build(entries, new Date().toISOString().slice(0, 10)));
  } catch (e) { fail(res, e); }
};
