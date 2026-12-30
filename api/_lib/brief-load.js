'use strict';
const mf = require('./memory-format');
const bf = require('./brief-format');
const marks = require('./marks-format');
const gh = require('./github');
const sheet = require('./pipeline-sheet');
const pipeline = require('./pipeline-format');
const opps = require('./opps-store');
const followups = require('./followups');
const cf = require('./candidates-format');

// The start-of-day brief (served by api/memory.js as GET ?brief=1; read only, owner only): built from the newest two months of the log.
// (It is not its own function because the Hobby plan allows at most 12 on Vercel.)
// `today` is the date where you are (the page sends it); it is only used when it is within a day of the server's date.
function dayOf(today) {
  const utc = require('./localday').dayIn(require('../../scripts/config.json').timezone); // used when the page sends no date
  return typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) && Math.abs(Date.parse(today) - Date.parse(utc)) <= 86400000 ? today : utc;
}
// Follow-ups and deadlines from your pipeline sheet. The sheet being unset or unreachable only leaves this block out.
async function soon(c, day, token) {
  if (sheet.setup(c).length) return { coming: [], talking: [] };
  try { const r = await followups.overlaid(c, token, await sheet.read(c), pipeline.CLOSED), coming = pipeline.coming(r.items, day, r.lists); return { coming, talking: pipeline.talking(r.items, coming) }; } catch { return { coming: [], talking: [] }; }
}
// What the finder found that is still new: how many, and the first. The file missing, damaged or unreachable only leaves this block out.
async function fresh(c, token) {
  try {
    const f = await gh.getFile(c, token, c.drafts, opps.FILE); if (!f) return null;
    const v = opps.view(opps.parse(f.text)); if (!v.count) return null;
    const { name, role, place, kind } = v.items[0]; return { count: v.count, first: { name, role, place, kind } };
  } catch { return null; }
}
// Writing that is waiting for you: post stories (new = waiting for your answer, drafted = a draft is ready) and notes you have not published.
// Anything missing, damaged or unreachable only leaves this block out.
async function writing(c, token) {
  try {
    const [f, notes] = await Promise.all([gh.getFile(c, token, c.drafts, 'memory/candidates.json'), gh.listDir(c, token, c.drafts, c.drafts.dir, true).catch(() => [])]);
    const list = f ? cf.parseCandidates(f.text) : [], waiting = list.filter((x) => x.status === 'new').length, ready = list.filter((x) => x.status === 'drafted').length;
    const unfinished = notes.filter((n) => n.name.endsWith('.md')).map((n) => n.name.slice(0, -3)).slice(0, 3);
    return waiting || ready || unfinished.length ? { waiting, ready, notes: unfinished } : null;
  } catch { return null; }
}
async function load(c, token, today) {
  const day = dayOf(today), pipe = soon(c, day, token), found = fresh(c, token), wrote = writing(c, token);
  const names = (await gh.listDir(c, token, c.drafts, 'memory', true)).map((f) => f.name.match(/^(\d{4}-\d{2})\.json$/)?.[1]).filter(Boolean).sort().reverse().slice(0, 2);
  const [files, mfiles] = await Promise.all([Promise.all(names.map((m) => gh.getFile(c, token, c.drafts, mf.fileOf(m)))), Promise.all(names.map((m) => gh.getFile(c, token, c.drafts, marks.fileOf(m))))]);
  const entries = [];
  files.forEach((f, i) => {
    if (!f) return; let items = null; try { if (mfiles[i]) items = marks.parseFile(mfiles[i].text); } catch (e) { if (!(e instanceof marks.MarksError)) throw e; /* a damaged marks file: the brief just has no to-dos for that month */ }
    try { entries.push(...marks.attach(mf.parseMonth(f.text), items).map((e) => ({ ...e, month: names[i], sha: mfiles[i] ? mfiles[i].sha : null }))); } catch (e) { if (!(e instanceof mf.MemoryError)) throw e; /* a broken month is skipped; the Log tab says which */ }
  });
  return { ...bf.build(entries, day), ...(await pipe), fresh: await found, writing: await wrote, limits: { detail: mf.LIMITS.detail } };
}
module.exports = { load, dayOf };
