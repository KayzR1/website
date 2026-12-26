'use strict';
const hf = require('./_lib/home-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');

const SHA = /^[0-9a-f]{40}$/;
const SITE_FILE = 'home.json';
const sha = (v) => { if (typeof v !== 'string' || !SHA.test(v)) throw new ApiError(400, 'bad_request', 'Missing file version.'); return v; };
const guard = (fn) => { try { return fn(); } catch (e) { if (e instanceof hf.HomeError) throw new ApiError(400, 'invalid', e.message); throw e; } };

async function loadSite(c, token) {
  const f = await gh.getFile(c, token, c.site, SITE_FILE);
  if (!f) throw new ApiError(404, 'not_found', 'home.json was not found.');
  try { return { sha: f.sha, paragraphs: hf.parseHome(f.text).paragraphs }; } catch (e) { if (e instanceof hf.HomeError) throw new ApiError(422, 'unreadable', `${e.message} Fix it on GitHub.`); throw e; }
}
async function loadReadme(c, token) {
  const f = await gh.getFile(c, token, c.profile, c.profile.file);
  if (!f) throw new ApiError(404, 'not_found', `The README in ${c.profile.owner}/${c.profile.repo} could not be read. Is that repository added to the GitHub App's installation, with Contents read and write?`);
  const currently = hf.currentlyOf(f.text);
  if (currently === null) throw new ApiError(422, 'unreadable', 'The README has no single "**Currently:**" line to edit here.');
  return { sha: f.sha, currently, text: f.text };
}
// the profile repo may not be shared with the app yet: say so, and keep the homepage part usable
const readmeView = async (c, token) => {
  try { const { sha: s, currently } = await loadReadme(c, token); return { sha: s, currently }; } catch (e) { if (e instanceof ApiError) return { problem: e.message }; throw e; }
};

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);

    if (req.method === 'GET') return json(res, 200, { limits: hf.LIMITS, site: await loadSite(c, s.at), readme: await readmeView(c, s.at) });

    const b = await readJson(req);
    if (b.action === 'saveSite') {
      const paragraphs = guard(() => hf.paragraphs(b.paragraphs)); const expected = sha(b.sha);
      const cur = await loadSite(c, s.at);
      if (cur.sha !== expected) throw new ApiError(409, 'conflict', 'The home page text changed on GitHub since you opened it. Nothing was overwritten.');
      if (JSON.stringify(cur.paragraphs) === JSON.stringify(paragraphs)) return json(res, 200, { site: cur, changed: false });
      const newSha = await gh.putFile(c, s.at, c.site, SITE_FILE, hf.serializeHome(paragraphs), 'Edit home page text', expected); // GitHub checks the version again here
      return json(res, 200, { site: { sha: newSha, paragraphs }, changed: true });
    }
    if (b.action === 'saveReadme') {
      const currently = guard(() => hf.currently(b.currently)); const expected = sha(b.sha);
      const cur = await loadReadme(c, s.at);
      if (cur.sha !== expected) throw new ApiError(409, 'conflict', 'The README changed on GitHub since you opened it. Nothing was overwritten.');
      if (cur.currently === currently) return json(res, 200, { readme: { sha: cur.sha, currently }, changed: false });
      const newSha = await gh.putFile(c, s.at, c.profile, c.profile.file, guard(() => hf.withCurrently(cur.text, currently)), 'Edit Currently line', expected);
      return json(res, 200, { readme: { sha: newSha, currently }, changed: true });
    }
    throw new ApiError(400, 'bad_request', 'Unknown action.');
  } catch (e) { fail(res, e); }
};
