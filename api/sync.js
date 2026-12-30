'use strict';
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const wfs = require('./_lib/workflows');

const KINDS = ['sync', 'readme', 'memory', 'find'];
const BUSY = { sync: 'A sync', memory: 'A capture', find: 'A search' };
const ID = /^\d{1,15}$/;

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);

    if (req.method === 'GET') { // the first run that began after `after`
      const url = new URL(req.url, 'http://x');
      const kind = url.searchParams.get('w'), after = url.searchParams.get('after');
      if (!KINDS.includes(kind) || !ID.test(after || '')) throw new ApiError(400, 'bad_request', 'Bad request.');
      const wf = c.workflows[kind];
      const run = (await gh.listRuns(c, s.at, wf, 10)).filter((r) => r.id > Number(after)).pop(); // newest first, so the last is the oldest
      return json(res, 200, { run: run ? wfs.view(c, wf, run) : null });
    }

    const b = await readJson(req);
    if (!KINDS.includes(b.action)) throw new ApiError(400, 'bad_request', 'Unknown action.');
    const wf = c.workflows[b.action];
    if (b.action !== 'readme') { // one at a time; the README job queues itself, which is what we want after a save
      const [latest] = await gh.listRuns(c, s.at, wf, 1);
      if (latest && latest.status !== 'completed') throw new ApiError(409, 'already_running', `${BUSY[b.action]} is already running.`, { after: latest.id - 1, run: wfs.view(c, wf, latest) });
    }
    return json(res, 200, await wfs.start(c, s.at, wf));
  } catch (e) { fail(res, e); }
};
