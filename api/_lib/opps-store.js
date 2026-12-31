'use strict';
// Where the Opportunity finder keeps what it found: memory/opportunities.json in the private drafts repo. No network here.
//   items:  what is on the list now (each still new, or just added or dismissed and not yet swept away by the next run)
//   record: a small permanent record of every id ever listed: seen, added (with its sheet row) or dismissed. A listing in the record is never suggested again.
//   run:    how the last run went (when, scheduled or by hand, how many were new, and one plain line if it failed)
//   notify: set by a scheduled run that found something; notify.mjs sends it once and never after "Find now"
// The weekly job and the page both change this file, so a change is always made on top of the newest copy (see merge, mark).
const of = require('./opps-format');

const FILE = 'memory/opportunities.json';
const LIMITS = { items: 60, record: 6000, name: 100, role: 140, place: 120, reason: 140, project: 60, link: 300, problem: 160, keepDays: 60 };
const ID = /^opp-[0-9a-f]{8}$/;
const ROW = /^(jobs|hackathons)-\d{1,3}$/;
const STATES = ['seen', 'added', 'dismissed'];
const LABEL = /^open to \d{4} grads$/;

class OppsError extends Error {}
const bad = (m) => { throw new OppsError(m); };
const day = (v) => (of.realDate(v) ? v : '');
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const empty = () => ({ items: [], record: {}, run: null, notify: null });

// one item, from a file or a run: every field trimmed and checked, or a throw
function cleanItem(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) bad('An item is damaged.');
  const kind = x.kind, link = typeof x.link === 'string' ? x.link : '';
  if (!ID.test(x.id) || !['internship', 'hackathon'].includes(kind)) bad('An item is damaged.');
  if (!/^https:\/\/[^\s<>"]+$/.test(link) || link.length > LIMITS.link) bad('An item has no usable link.');
  const it = {
    id: x.id, kind, name: of.plain(x.name, LIMITS.name), role: kind === 'internship' ? of.plain(x.role, LIMITS.role) : '', place: of.plain(x.place, LIMITS.place),
    starts: day(x.starts), ends: day(x.ends), posted: day(x.posted), link, reason: of.plain(x.reason, LIMITS.reason), project: of.plain(x.project, LIMITS.project),
    deadline: x.deadline === 'rolling' ? 'rolling' : day(x.deadline), standing: LABEL.test(x.standing) || ['other class years', 'not stated'].includes(x.standing) ? x.standing : '', listed: day(x.listed),
    ...(x.unranked === true || /Picked by keywords/.test(x.reason) ? { unranked: true } : {}), // picked by words because Gemini could not rank; the next run tries again
  };
  if (!it.name || !it.reason) bad('An item has no name or reason.');
  if (kind === 'hackathon' && (!it.starts || !it.ends)) bad('A hackathon has no dates.');
  return it;
}
function cleanRecord(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) bad('The record is damaged.');
  const out = {};
  for (const [id, v] of Object.entries(r)) {
    if (!ID.test(id) || !v || !STATES.includes(v.s) || !day(v.d)) bad('The record is damaged.');
    out[id] = { s: v.s, d: v.d, ...(v.s === 'added' && ROW.test(v.row) ? { row: v.row } : {}) };
  }
  return out;
}
function cleanRun(r) {
  if (r === null || r === undefined) return null;
  if (typeof r !== 'object' || typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) bad('The last run is damaged.');
  return { at: r.at, kind: r.kind === 'scheduled' ? 'scheduled' : 'manual', added: Number.isInteger(r.added) && r.added >= 0 ? r.added : 0, problem: of.plain(r.problem, LIMITS.problem) };
}
function cleanNotify(n) {
  if (n === null || n === undefined) return null;
  if (typeof n !== 'object' || typeof n.key !== 'string' || !/^opps:\d{4}-\d{2}-\d{2}$/.test(n.key) || !day(n.date) || !Number.isInteger(n.count) || n.count < 1) bad('The notification is damaged.');
  return { key: n.key, date: n.date, count: n.count };
}

// the file's text (or null: no file yet) -> state
function parse(text) {
  if (text === null || text === undefined) return empty();
  let d; try { d = JSON.parse(text); } catch { bad('The opportunities file is not valid JSON.'); }
  if (!d || typeof d !== 'object' || !Array.isArray(d.items)) bad('The opportunities file has no items.');
  const items = d.items.map(cleanItem), record = cleanRecord(d.record === undefined ? {} : d.record);
  return { items, record, run: cleanRun(d.run), notify: cleanNotify(d.notify) };
}
function serialize(s) {
  const record = Object.fromEntries(Object.entries(s.record).sort(([a], [b]) => (a < b ? -1 : 1)));
  return `${JSON.stringify({ run: s.run, notify: s.notify, items: s.items, record }, null, 2)}\n`;
}

// still new and never ranked: the next run may rank these, so they do not count as suggested before
const waitingForRank = (s) => new Set(undecided(s).filter((i) => i.unranked).map((i) => i.id));
const undecided = (s) => s.items.filter((i) => (s.record[i.id] || {}).s === 'seen');

// A pick from a run -> an item. A fact the page did not confirm stays blank.
function toItem(p, today) {
  const x = p.item, hack = x.kind === 'hackathon', f = p.facts || {};
  return cleanItem({
    id: p.id || of.idOf(x), kind: x.kind, name: x.name, role: hack ? '' : x.role, link: x.link, reason: p.reason, project: p.project || '', listed: today, unranked: p.unranked,
    place: hack ? (x.mode === 'Digital Only' ? 'Online' : x.place) : x.places.join(' / '),
    starts: hack ? x.starts : '', ends: hack ? x.ends : '', posted: hack ? '' : new Date(x.posted * 1000).toISOString().slice(0, 10),
    deadline: hack ? '' : f.deadline, standing: hack ? '' : f.standing,
  });
}

// What a run found, put on top of the file as it is NOW. A failed run (result.problem) changes nothing but the "last run" line, so the old list stays.
// Anything already in the record is skipped, so a listing dismissed while the run was going stays dismissed. The one exception: a listing still new that
// was never ranked takes its ranked version, in its place, and does not count as new. -> the new state
function merge(cur, result, today) {
  const run = { at: result.at, kind: result.kind === 'scheduled' ? 'scheduled' : 'manual', added: 0, problem: of.plain(result.problem || '', LIMITS.problem) };
  if (run.problem) return { ...cur, run };
  const record = { ...cur.record }, fresh = [], waiting = waitingForRank(cur), ranked = new Map(result.items.filter((i) => waiting.has(i.id) && !i.unranked).map((i) => [i.id, i]));
  for (const it of result.items) if (!record[it.id] && !fresh.some((f) => f.id === it.id)) fresh.push(it);
  for (const it of fresh) record[it.id] = { s: 'seen', d: today };
  const cutoff = addDays(today, -LIMITS.keepDays);
  const keep = cur.items.map((i) => (ranked.has(i.id) ? { ...ranked.get(i.id), listed: i.listed } : i)).filter((i) => (record[i.id] || {}).s === 'seen' && (i.kind === 'hackathon' ? i.ends >= today : !i.posted || i.posted >= cutoff)); // what was acted on, or has passed, leaves
  const entries = Object.entries(record);
  if (entries.length > LIMITS.record) for (const [id] of entries.filter(([, v]) => v.s === 'seen').sort(([, a], [, b]) => (a.d < b.d ? -1 : 1)).slice(0, entries.length - LIMITS.record)) delete record[id];
  run.added = fresh.length;
  return { items: [...fresh, ...keep].slice(0, LIMITS.items), record, run,
    notify: run.kind === 'scheduled' ? (fresh.length ? { key: `opps:${today}`, date: today, count: fresh.length } : null) : cur.notify }; // a run by hand never notifies, and never takes back a notification still waiting
}

// Your choice about one item, on top of the file as it is now. to: 'added' (with the sheet row), 'dismissed' or 'seen' (an undo).
function mark(cur, id, to, today, row) {
  const item = cur.items.find((i) => i.id === id), was = cur.record[id];
  if (!item || !was) return null; // not on the list any more
  return { ...cur, record: { ...cur.record, [id]: { s: to, d: today, ...(to === 'added' && row ? { row } : {}) } } };
}

// What the page may see: the items still new, the way they are shown. Only fixed, checked words reach the page.
function view(s) {
  const items = undecided(s).map((i) => ({ id: i.id, kind: i.kind, name: i.name, role: i.role, place: i.place, starts: i.starts, ends: i.ends, posted: i.posted, link: i.link, reason: i.reason, unranked: !!i.unranked,
    deadline: i.kind === 'internship' ? i.deadline || 'check' : null, standing: LABEL.test(i.standing) || i.standing === 'other class years' ? i.standing : null }));
  return { count: items.length, items, run: s.run ? { at: s.run.at, kind: s.run.kind, problem: s.run.problem } : null };
}

// An item -> the fields of a new Pipeline row (the sheet's own check() still has the last word). lists: the sheet's options; layout: the tab's columns.
function rowFor(item, lists, layout) {
  const hack = item.kind === 'hackathon', link = layout.link ? '' : `Link: ${item.link}`;
  if (hack) return { group: 'hackathons', fields: { name: item.name, role: item.place, starts: item.starts, ends: item.ends, status: 'Not started', next: 'Decide whether to go ahead', link: item.link, notes: [item.reason, link].filter(Boolean).join('\n').slice(0, 600) } };
  const type = (lists.type || []).find((t) => /^internship$/i.test(t));
  if (!type) bad('The Type list in the sheet has no "Internship".');
  const tail = [item.deadline && `Apply by: ${item.deadline}`, `Link: ${item.link}`].filter(Boolean).join('\n');
  return { group: 'jobs', fields: { name: item.name, role: item.role, type, status: 'Not started', next: 'Decide whether to go ahead', notes: `${item.reason.slice(0, 600 - tail.length - 1)}\n${tail}` } };
}
// the row of the sheet that is already this company or this hackathon, if any
const inSheet = (item, sheetItems) => sheetItems.find((i) => (item.kind === 'hackathon'
  ? i.group === 'hackathons' && of.hackKey(i.name, i.starts) === of.hackKey(item.name, item.starts)
  : i.group !== 'hackathons' && of.nameKey(i.name) === of.nameKey(item.name)));

module.exports = { FILE, LIMITS, ID, OppsError, parse, serialize, empty, toItem, merge, mark, view, rowFor, inSheet, undecided, waitingForRank, cleanItem };
