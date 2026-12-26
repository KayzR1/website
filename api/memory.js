'use strict';
const mf = require('./_lib/memory-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');

const SHA = /^[0-9a-f]{40}$/;
const sha = (v) => { if (v !== null && (typeof v !== 'string' || !SHA.test(v))) throw new ApiError(400, 'bad_request', 'Missing file version.'); return v; };
const month = (v) => { if (typeof v !== 'string' || !mf.MONTH.test(v)) throw new ApiError(400, 'bad_request', 'Bad month.'); return v; };
const guard = (fn) => { try { return fn(); } catch (e) { if (e instanceof mf.MemoryError) throw new ApiError(400, 'invalid', e.message); throw e; } };
const today = () => new Date().toISOString().slice(0, 10);

async function load(c, token, m) { // { sha, entries } of one month; a month with no file yet is empty
  const f = await gh.getFile(c, token, c.drafts, mf.fileOf(m));
  if (!f) return { sha: null, entries: [] };
  try { return { sha: f.sha, entries: mf.parseMonth(f.text) }; } catch (e) { if (e instanceof mf.MemoryError) throw new ApiError(422, 'unreadable', `${e.message} Fix memory/${m}.json on GitHub.`); throw e; }
}
async function months(c, token) {
  const files = await gh.listDir(c, token, c.drafts, 'memory', true);
  return files.map((f) => f.name.match(/^(\d{4}-\d{2})\.json$/)?.[1]).filter(Boolean).sort().reverse();
}
const view = (e) => ({ id: e.id, date: e.date, type: e.type, title: e.title, facts: e.facts, detail: e.detail, repo: e.repo, links: e.links, source: e.source, edited: e.edited === true });
const newestFirst = (entries) => mf.visible(entries).sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1)).map(view);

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
      const all = await months(c, s.at); const q = new URL(req.url, 'http://x').searchParams.get('month');
      const m = q === null ? (all[0] || today().slice(0, 7)) : month(q);
      const cur = await load(c, s.at, m);
      return json(res, 200, { types: mf.TYPES, limits: mf.LIMITS, today: today(), months: all.includes(m) ? all : [m, ...all].sort().reverse(), month: m, sha: cur.sha, entries: newestFirst(cur.entries) });
    }

    const b = await readJson(req);
    if (b.action === 'add') {
      const i = b.entry && typeof b.entry === 'object' ? b.entry : {};
      const entry = guard(() => mf.cleanEntry({
        id: mf.newId(), source: 'manual', created: new Date().toISOString(), repo: null, links: [],
        type: i.type, date: i.date, title: i.title === undefined && i.type === 'daily' ? 'Daily log' : i.title, facts: i.facts, detail: i.detail,
      }));
      const m = mf.monthOf(entry.date); const cur = await load(c, s.at, m);
      const newSha = await gh.putFile(c, s.at, c.drafts, mf.fileOf(m), mf.serializeMonth([...cur.entries, entry]), 'Add memory entry', cur.sha || undefined);
      return json(res, 200, { month: m, sha: newSha, entry: view(entry) });
    }
    if (b.action === 'edit' || b.action === 'delete') {
      const m = month(b.month), expected = sha(b.sha);
      if (typeof b.id !== 'string') throw new ApiError(400, 'bad_request', 'Missing id.');
      const cur = await load(c, s.at, m);
      if (cur.sha !== expected) throw new ApiError(409, 'conflict', 'The memory changed on GitHub since you opened it. Nothing was overwritten.');
      const at = cur.entries.findIndex((e) => e.id === b.id && !e.deleted);
      if (at < 0) throw new ApiError(404, 'not_found', 'That entry no longer exists.');
      const next = [...cur.entries];
      if (b.action === 'delete') next[at] = { ...next[at], deleted: true };
      else {
        const edited = guard(() => mf.patchEntry(next[at], b.patch));
        if (mf.monthOf(edited.date) !== m) throw new ApiError(400, 'invalid', 'To move an entry to another month, delete it and add it again.');
        next[at] = edited;
      }
      const newSha = await gh.putFile(c, s.at, c.drafts, mf.fileOf(m), mf.serializeMonth(next), b.action === 'delete' ? 'Delete memory entry' : 'Edit memory entry', cur.sha);
      return json(res, 200, { month: m, sha: newSha, entries: newestFirst(next) });
    }
    throw new ApiError(400, 'bad_request', 'Unknown action.');
  } catch (e) { fail(res, e); }
};
