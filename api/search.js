'use strict';
const sf = require('./_lib/search-format');
const mf = require('./_lib/memory-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');

const MAX_MONTHS = 60;
async function pieces(c, token) {
  const [files, notes, proj] = await Promise.all([gh.listDir(c, token, c.drafts, 'memory', true), gh.listDir(c, token, c.site, c.site.dir, true), gh.getFile(c, token, c.site, 'projects.json')]);
  const months = files.map((f) => f.name).filter((n) => /^\d{4}-\d{2}\.json$/.test(n)).sort().reverse().slice(0, MAX_MONTHS);
  const slugs = notes.map((f) => f.name.replace(/\.md$/, '')).filter((n, i) => notes[i].name.endsWith('.md')).slice(0, sf.LIMITS.notes);
  const [mm, nn] = await Promise.all([
    Promise.all(months.map((n) => gh.getFile(c, token, c.drafts, `memory/${n}`))),
    Promise.all(slugs.map((s) => gh.getFile(c, token, c.site, `${c.site.dir}/${s}.md`))),
  ]);
  const out = [];
  mm.forEach((f, i) => { if (!f) return; try { out.push(...mf.visible(mf.parseMonth(f.text)).map(sf.fromEntry)); } catch (e) { if (!(e instanceof mf.MemoryError)) throw e; /* a broken month is skipped, the Log tab says which */ } });
  nn.forEach((f, i) => { if (f) out.push(sf.fromNote(slugs[i], f.text)); });
  try { if (proj) out.push(...(JSON.parse(proj.text).projects || []).filter((p) => !p.hidden).map(sf.fromProject)); } catch { /* unreadable projects.json: skip it */ }
  return out;
}

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method !== 'GET') throw new ApiError(405, 'method', 'Method not allowed.');
    checkRead(req);
    const s = await requireSession(req, res, c);
    const q = new URL(req.url, 'http://x').searchParams.get('q');
    let results; try { sf.words(q); results = sf.find(await pieces(c, s.at), q); } catch (e) { if (e instanceof sf.SearchError) throw new ApiError(400, 'invalid', e.message); throw e; }
    return json(res, 200, { q, results });
  } catch (e) { fail(res, e); }
};
