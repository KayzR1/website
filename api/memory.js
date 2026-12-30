'use strict';
const mf = require('./_lib/memory-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const marks = require('./_lib/marks-format');
const brief = require('./_lib/brief-load');
const { askJson, GeminiFail } = require('./_lib/gemini');
const { geminiModels, timezone } = require('../scripts/config.json');
const localday = require('./_lib/localday');
const rel = require('./_lib/related');
const { allPieces } = require('./_lib/memory-pieces');
const { parseSaved, withNew } = require('./_lib/live-vectors');

const SHA = /^[0-9a-f]{40}$/;
const sha = (v) => { if (v !== null && (typeof v !== 'string' || !SHA.test(v))) throw new ApiError(400, 'bad_request', 'Missing file version.'); return v; };
const month = (v) => { if (typeof v !== 'string' || !mf.MONTH.test(v)) throw new ApiError(400, 'bad_request', 'Bad month.'); return v; };
const guard = (fn) => { try { return fn(); } catch (e) { if (e instanceof mf.MemoryError) throw new ApiError(400, 'invalid', e.message); throw e; } };
const today = () => localday.dayIn(timezone);

async function load(c, token, m) { // { sha, entries } of one month; a month with no file yet is empty
  const f = await gh.getFile(c, token, c.drafts, mf.fileOf(m));
  if (!f) return { sha: null, entries: [] };
  try { return { sha: f.sha, entries: mf.parseMonth(f.text) }; } catch (e) { if (e instanceof mf.MemoryError) throw new ApiError(422, 'unreadable', `${e.message} Fix memory/${m}.json on GitHub.`); throw e; }
}
async function months(c, token) {
  const files = await gh.listDir(c, token, c.drafts, 'memory', true);
  return files.map((f) => f.name.match(/^(\d{4}-\d{2})\.json$/)?.[1]).filter(Boolean).sort().reverse();
}
const view = (e) => ({ id: e.id, date: e.date, type: e.type, title: e.title, facts: e.facts, detail: e.detail, repo: e.repo, links: e.links, source: e.source, edited: e.edited === true, marks: e.marks || null });
const newestFirst = (entries, items) => marks.attach(mf.visible(entries), items).sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1)).map(view);

// The marks of one month (memory/marks/YYYY-MM.json): { sha, items: Map }. A missing file is empty; a damaged one is reported so it is never overwritten.
async function loadMarks(c, token, m) {
  const f = await gh.getFile(c, token, c.drafts, marks.fileOf(m));
  if (!f) return { sha: null, items: new Map(), damaged: false };
  try { return { sha: f.sha, items: marks.parseFile(f.text), damaged: false }; } catch (e) { if (e instanceof marks.MarksError) return { sha: f.sha, items: new Map(), damaged: true }; throw e; }
}
// Your recap is copied word for word into memory/raw/YYYY-MM.md, which only ever grows. One retry if two saves collide.
async function appendRaw(c, token, entry, text) {
  const m = mf.monthOf(entry.date), file = marks.rawFileOf(m);
  for (let tries = 0; ; tries++) {
    const cur = await gh.getFile(c, token, c.drafts, file);
    try { await gh.putFile(c, token, c.drafts, file, `${cur ? cur.text : ''}${marks.rawBlock(entry, text, new Date().toISOString())}`, 'Save daily log as written', cur ? cur.sha : undefined); return; }
    catch (e) { if (tries || !(e instanceof ApiError) || e.status !== 409) throw e; }
  }
}
// A saved daily recap: pull out its decisions, blockers, lessons and to-dos into the marks file. Best effort: if Gemini is slow or down,
// or the marks file cannot be written, the recap is still saved and the daily run (scripts/memory/marks.mjs) tries again.
async function saveMarks(c, token, entry) {
  if (entry.type !== 'daily' || entry.detail.length < marks.MIN_TEXT || !process.env.GEMINI_API_KEY) return null;
  try {
    const found = await askJson({ models: geminiModels, prompt: marks.prompt(entry.detail), schema: marks.SCHEMA, parse: (o) => { try { return marks.fromModel(o, entry.detail); } catch (e) { if (e instanceof marks.MarksError) throw new GeminiFail(e.message); throw e; } } });
    const m = mf.monthOf(entry.date), cur = await loadMarks(c, token, m); if (cur.damaged) return null;
    const items = new Map(cur.items); items.set(entry.id, { h: marks.hashOf(entry.detail), marks: found });
    await gh.putFile(c, token, c.drafts, marks.fileOf(m), marks.serializeFile(items), 'Read daily log', cur.sha || undefined);
    return found;
  } catch (e) { if (!(e instanceof GeminiFail || e instanceof ApiError)) throw e; return null; }
}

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
      if (new URL(req.url, 'http://x').searchParams.get('brief') === '1') return json(res, 200, await brief.load(c, s.at, new URL(req.url, 'http://x').searchParams.get('today'))); // the start-of-day brief
      const of = new URL(req.url, 'http://x').searchParams.get('related');
      if (of !== null) { // what the entry just saved has to do with something older (api/_lib/related.js); an empty list most of the time
        const [pieces, raw] = await Promise.all([allPieces(c, s.at), gh.getFile(c, s.at, c.drafts, 'memory/vectors.json')]);
        const me = pieces.find((p) => p.kind === 'entry' && p.id === of);
        return json(res, 200, { related: me && rel.namesIn(me, pieces).length ? rel.related(of, pieces, await withNew(pieces.filter(rel.compared), parseSaved(raw))) : [] }); // names nothing: the model is not asked
      }
      const all = await months(c, s.at); const q = new URL(req.url, 'http://x').searchParams.get('month');
      const m = q === null ? (all[0] || today().slice(0, 7)) : month(q);
      const [cur, mk] = await Promise.all([load(c, s.at, m), loadMarks(c, s.at, m)]);
      return json(res, 200, { types: mf.TYPES, limits: mf.LIMITS, today: today(), months: all.includes(m) ? all : [m, ...all].sort().reverse(), month: m, sha: cur.sha, entries: newestFirst(cur.entries, mk.items) });
    }

    const b = await readJson(req);
    if (b.action === 'add') {
      const i = b.entry && typeof b.entry === 'object' ? b.entry : {};
      const entry = guard(() => mf.cleanEntry({
        id: mf.newId(), source: 'manual', created: new Date().toISOString(), repo: null, links: [],
        type: i.type, date: i.date, title: i.title === undefined && i.type === 'daily' ? 'Daily log' : i.title, facts: i.facts, detail: i.detail,
      }));
      const raw = entry.type === 'daily' && typeof i.detail === 'string' ? i.detail.replace(/\r\n?/g, '\n') : null;
      if (raw && raw.trim()) await appendRaw(c, s.at, entry, raw); // first: your own words are safe before anything else happens
      const m = mf.monthOf(entry.date); const cur = await load(c, s.at, m);
      const newSha = await gh.putFile(c, s.at, c.drafts, mf.fileOf(m), mf.serializeMonth([...cur.entries, entry]), 'Add memory entry', cur.sha || undefined);
      const found = await saveMarks(c, s.at, entry);
      return json(res, 200, { month: m, sha: newSha, entry: view(found ? { ...entry, marks: found } : entry) });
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
      const mk = await loadMarks(c, s.at, m);
      return json(res, 200, { month: m, sha: newSha, entries: newestFirst(next, mk.items) });
    }
    if (b.action === 'mark') { // tick a to-do off (or back on): { month, sha of the marks file, id, index, done }
      const m = month(b.month), expected = sha(b.sha), cur = await loadMarks(c, s.at, m);
      if (cur.damaged) throw new ApiError(422, 'unreadable', `Fix ${marks.fileOf(m)} on GitHub.`);
      if (cur.sha !== expected) throw new ApiError(409, 'conflict', 'The to-dos changed on GitHub since you opened them. Nothing was overwritten.');
      const item = typeof b.id === 'string' ? cur.items.get(b.id) : null;
      if (!item || !Number.isInteger(b.index) || !item.marks.todos[b.index] || typeof b.done !== 'boolean') throw new ApiError(404, 'not_found', 'That to-do no longer exists.');
      const items = new Map(cur.items); items.set(b.id, { h: item.h, marks: { ...item.marks, todos: item.marks.todos.map((t, i) => (i === b.index ? { ...t, done: b.done } : t)) } });
      const newSha = await gh.putFile(c, s.at, c.drafts, marks.fileOf(m), marks.serializeFile(items), 'Update to-do', cur.sha);
      return json(res, 200, { month: m, sha: newSha });
    }
    throw new ApiError(400, 'bad_request', 'Unknown action.');
  } catch (e) { fail(res, e); }
};
