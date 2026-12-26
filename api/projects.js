'use strict';
const pf = require('./_lib/projects-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const wfs = require('./_lib/workflows');

const FILE = 'projects.json';
const SHA = /^[0-9a-f]{40}$/;

async function load(c, token) {
  const file = await gh.getFile(c, token, c.site, FILE);
  if (!file) throw new ApiError(404, 'not_found', 'projects.json was not found.');
  try { return { sha: file.sha, data: JSON.parse(file.text) }; } catch { throw new ApiError(422, 'unreadable', 'projects.json is not valid JSON. Fix it on GitHub.'); }
}
const reply = (c, sha, data) => ({ sha, origin: c.origin, projects: data.projects.map(pf.view) });

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);
    if (req.method === 'GET') { const { sha, data } = await load(c, s.at); return json(res, 200, reply(c, sha, data)); }

    const b = await readJson(req);
    if (b.action !== 'save') throw new ApiError(400, 'bad_request', 'Unknown action.');
    if (typeof b.sha !== 'string' || !SHA.test(b.sha)) throw new ApiError(400, 'bad_request', 'Missing file version.');
    const { sha, data } = await load(c, s.at);
    if (sha !== b.sha) throw new ApiError(409, 'conflict', 'projects.json changed on GitHub since you opened it. Nothing was overwritten.');
    let next;
    try { next = pf.applyEdit(data, b.projects); } catch (e) { if (e instanceof pf.ProjectError) throw new ApiError(400, 'invalid', e.message); throw e; }
    if (JSON.stringify(next) === JSON.stringify(data)) return json(res, 200, { ...reply(c, sha, data), changed: false });
    const newSha = await gh.putFile(c, s.at, c.site, FILE, pf.serialize(next), 'Edit projects', sha); // GitHub checks the version again here
    // The README in KayzR1/KayzR1 follows projects.json. A refusal here (say, Actions not allowed yet) never undoes the save.
    let readme;
    try { readme = await wfs.start(c, s.at, c.workflows.readme); } catch (e) { readme = { problem: e instanceof ApiError ? e.message : 'The README update could not be started.' }; }
    return json(res, 200, { ...reply(c, newSha, next), changed: true, readme });
  } catch (e) { fail(res, e); }
};
