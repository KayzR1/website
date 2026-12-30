'use strict';
// Everything you have written down, as searchable pieces: log entries (all months), notes, public project descriptions.
const sf = require('./search-format');
const mf = require('./memory-format');
const gh = require('./github');
const pipeline = require('./pipeline-sheet');
const marks = require('./marks-format');

const MAX_MONTHS = 60;
async function allPieces(c, token) {
  const [files, notes, proj, apps] = await Promise.all([gh.listDir(c, token, c.drafts, 'memory', true), gh.listDir(c, token, c.site, c.site.dir, true), gh.getFile(c, token, c.site, 'projects.json'), pipeline.pieces(c)]);
  const months = files.map((f) => f.name).filter((n) => /^\d{4}-\d{2}\.json$/.test(n)).sort().reverse().slice(0, MAX_MONTHS);
  const slugs = notes.map((f) => f.name.replace(/\.md$/, '')).filter((n, i) => notes[i].name.endsWith('.md')).slice(0, sf.LIMITS.notes);
  const [mm, kk, nn] = await Promise.all([
    Promise.all(months.map((n) => gh.getFile(c, token, c.drafts, `memory/${n}`))),
    Promise.all(months.map((n) => gh.getFile(c, token, c.drafts, marks.fileOf(n.slice(0, 7))))), // decisions, blockers, lessons and to-dos read from recaps
    Promise.all(slugs.map((s) => gh.getFile(c, token, c.site, `${c.site.dir}/${s}.md`))),
  ]);
  const out = [];
  mm.forEach((f, i) => {
    if (!f) return; let items = null; try { if (kk[i]) items = marks.parseFile(kk[i].text); } catch (e) { if (!(e instanceof marks.MarksError)) throw e; }
    try { out.push(...marks.attach(mf.visible(mf.parseMonth(f.text)), items).map(sf.fromEntry)); } catch (e) { if (!(e instanceof mf.MemoryError)) throw e; /* a broken month is skipped, the Log tab says which */ } });
  nn.forEach((f, i) => { if (f) out.push(sf.fromNote(slugs[i], f.text)); });
  try { if (proj) out.push(...(JSON.parse(proj.text).projects || []).filter((p) => !p.hidden).map(sf.fromProject)); } catch { /* unreadable projects.json: skip it */ }
  return [...out, ...apps];
}

module.exports = { allPieces };
