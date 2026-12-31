'use strict';
// Your pipeline (applications, funding, hackathons) lives in a Google Sheet; this file knows its layout, turns rows into items and
// items back into cells, checks what you type, and works out the calendar. No network here.
const GROUPS = ['jobs', 'funding', 'hackathons'];
const CLOSED = ['Rejected', 'Withdrawn'];
// A hackathon's apply-by date only matters until you have applied: after that it is no deadline, so no alert, no calendar entry, no red text.
const TALKING = ['Interview', 'Offer', 'In talks']; // same as ACTIVE in admin/pipeline-groups.mjs
const APPLYING = ['Not started', 'Not confirmed'];
const LIMITS = { name: 100, role: 140, via: 60, contact: 100, next: 80, notes: 600, check: 200, travel: 300, team: 300, link: 300 };
const FIRST_ROW = 2, LAST_ROW = 200; // the rows the workbook is set up for
const LISTS_TAB = 'Lists';
const LIST_HEADS = { status: 'Status', type: 'Type', via: 'Applied via', next: 'Next step' };
// Column headers (lower case) -> field. The first column of every tab is the name. Columns are found by header, so moving them is fine.
const JOB_HEADS = { 'role / program': 'role', type: 'type', 'applied via': 'via', status: 'status', 'date sent': 'sent', 'follow up by': 'due', contact: 'contact', 'next step': 'next', notes: 'notes', 'check this': 'check' };
const TABS = {
  jobs: { tab: 'Internships and jobs', heads: JOB_HEADS },
  funding: { tab: 'Frank and funding', heads: JOB_HEADS },
  hackathons: { tab: 'Hackathons', heads: { 'host and location': 'role', starts: 'starts', ends: 'ends', status: 'status', 'date applied': 'sent', 'apply by': 'due', contact: 'contact', 'next step': 'next', notes: 'notes', 'travel money': 'travel', team: 'team', 'check this': 'check', link: 'link' } },
};
const DATES = ['sent', 'due', 'starts', 'ends'];
const FORMULA_FIELDS = { jobs: ['due'], funding: ['due'], hackathons: [] }; // the sheet works these out itself; Cortex never writes them
class Invalid extends Error {}
const bad = (m) => { throw new Invalid(m); };

const serialOf = (iso) => (iso ? Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000) + 25569 : '');
const isoOf = (n) => new Date((n - 25569) * 86400000).toISOString().slice(0, 10);
const letter = (i) => String.fromCharCode(65 + i);
const find = (head, name) => head.findIndex((v) => typeof v === 'string' && v.trim().toLowerCase() === name);

// head: the tab's first row. -> { field: column index }, or null when the tab does not look right.
function layoutOf(group, head) {
  if (!Array.isArray(head)) return null;
  const out = { name: 0 };
  for (const [h, f] of Object.entries(TABS[group].heads)) { const i = find(head, h); if (i > 0) out[f] = i; }
  return out.status && out.role ? out : null;
}
function cellText(v) { return v === undefined || v === null ? '' : String(v).replace(/\r\n?/g, '\n').trim(); }
const linkOf = (v) => { const m = /^=HYPERLINK\(\s*"([^"]+)"/i.exec(cellText(v)); const u = m ? m[1] : cellText(v); return /^https:\/\/\S+$/.test(u) ? u : ''; };

// rows: the tab's values from row 1 down. links: the same range as formulas (hackathons only). -> items, and the free rows
function fromRows(group, rows, layout, links) {
  const items = [], free = [];
  for (let r = FIRST_ROW; r <= LAST_ROW; r++) {
    const row = rows[r - 1] || [];
    if (!cellText(row[0])) { free.push(r); continue; }
    const it = { id: `${group}-${r}`, group, row: r, name: cellText(row[0]) };
    for (const [f, i] of Object.entries(layout)) {
      if (f === 'name') continue;
      const v = row[i];
      it[f] = DATES.includes(f) ? (typeof v === 'number' ? isoOf(v) : /^\d{4}-\d{2}-\d{2}$/.test(cellText(v)) ? cellText(v) : '') : f === 'link' ? linkOf(links && links[r - 1] ? links[r - 1][i] : v) : cellText(v);
    }
    for (const f of Object.values(TABS[group].heads)) if (it[f] === undefined) it[f] = '';
    items.push(it);
  }
  return { items, free };
}
// The Lists tab: each column, headed Status, Type, Applied via or Next step, is a set of options.
function listsFrom(rows) {
  const head = rows[0] || [], out = {};
  for (const [k, name] of Object.entries(LIST_HEADS)) { const i = find(head, name.toLowerCase()); out[k] = i < 0 ? [] : rows.slice(1).map((r) => cellText(r[i])).filter(Boolean); }
  return out;
}

const text = (v, max, label) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  const t = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/.test(t)) bad(`${label} has characters that are not allowed.`);
  return t;
};
const date = (v, label) => {
  if (v === '') return '';
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) bad(`${label} is not a date.`);
  return v;
};
const LABEL = { name: 'The name', role: 'The role', via: 'Applied via', contact: 'The contact', next: 'The next step', notes: 'The notes', check: 'The check', travel: 'The travel note', team: 'The team note', link: 'The link' };

// What you can change on a row: the fields the tab has, except the ones the sheet works out. item: { field: value }; lists: the options.
const writable = (group, layout) => Object.keys(layout).filter((f) => !FORMULA_FIELDS[group].includes(f));
function check(group, layout, item, lists) {
  const out = {};
  for (const f of writable(group, layout)) {
    const v = item[f] === undefined ? '' : item[f];
    if (f === 'status' || f === 'type') { if (!lists[f].includes(v)) bad(f === 'status' ? 'Pick a status from the list.' : 'Pick a type from the list.'); out[f] = v; }
    else if (DATES.includes(f)) out[f] = date(v, `The ${f === 'sent' ? 'sent' : f === 'due' ? 'apply-by' : f} date`);
    else if (f === 'link') { const t = text(v, LIMITS.link, LABEL.link); if (t && !/^https:\/\/[^\s]+$/.test(t)) bad('The link must start with https://.'); out[f] = t; }
    else out[f] = text(v, LIMITS[f], LABEL[f]);
  }
  if (!out.name) bad('Give it a name.');
  if (group === 'hackathons') { if (!out.starts || !out.ends) bad('A hackathon needs start and end dates.'); if (out.ends < out.starts) bad('The hackathon ends before it starts.'); }
  return out;
}
// The cells to write for these fields on this row.
const cellsFor = (group, layout, row, fields) => Object.entries(fields).map(([f, v]) => ({ range: `'${TABS[group].tab}'!${letter(layout[f])}${row}`, value: DATES.includes(f) ? serialOf(v) : v }));

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// The calendar, oldest first: each day of a hackathon you are not out of, its apply-by date, and the follow-up date of anything open.
function events(items) {
  const out = [];
  for (const i of items.filter((x) => !CLOSED.includes(x.status))) {
    const base = { id: i.id, name: i.name, contact: i.contact || null };
    if (i.group === 'hackathons') {
      if (i.starts && i.ends) { const n = Math.round((Date.parse(i.ends) - Date.parse(i.starts)) / 86400000) + 1; for (let k = 0; k < n && k < 14; k++) out.push({ ...base, date: addDays(i.starts, k), kind: 'hackathon', day: k + 1, of: n }); }
      if (i.due && APPLYING.includes(i.status)) out.push({ ...base, date: i.due, kind: 'deadline' });
    } else if (i.due) out.push({ ...base, date: i.due, kind: 'followup' });
  }
  const order = { followup: 0, deadline: 1, hackathon: 2 };
  return out.sort((a, b) => (a.date === b.date ? order[a.kind] - order[b.kind] || (a.name < b.name ? -1 : 1) : a.date < b.date ? -1 : 1));
}
// A row as a piece of memory, for Search, Ask and the map (see memory-pieces.js): everything on the row, as plain sentences.
const GROUP_NAME = { jobs: 'Application', funding: 'Funding application', hackathons: 'Hackathon' };
function piece(i) {
  const bits = [GROUP_NAME[i.group], i.role, i.type, i.via && `applied via ${i.via}`, `status ${i.status}`, i.sent && `${i.group === 'hackathons' ? 'applied' : 'sent'} ${i.sent}`,
    i.starts && `runs ${i.starts} to ${i.ends}`, i.due && `${i.group === 'hackathons' ? 'apply by' : 'follow up by'} ${i.due}`, i.contact && `contact ${i.contact}`, i.next && `next step: ${i.next}`, i.notes, i.travel && `travel: ${i.travel}`, i.team && `team: ${i.team}`, i.check && `to check: ${i.check}`];
  return { kind: 'pipeline', id: i.id, title: i.name, text: bits.filter(Boolean).join('. '), date: i.sent || i.starts || null, type: i.group, repo: null };
}
// What a Today row may do in one tap, and what to put back if you undo it: a hackathon's apply-by can be marked applied (the status and today's date,
// the same two cells as the Pipeline tab's button); a follow-up is marked followed up (kept outside the sheet, see followups.js).
function doneBy(item, e, lists) {
  if (!item) return {};
  if (e.kind === 'deadline') { const to = lists && ['Applied', 'Sent'].find((w) => lists.status.includes(w)); return to && APPLYING.includes(item.status) ? { act: 'applied', to, was: item.name, prev: { status: item.status, sent: item.sent || '' } } : {}; }
  if (e.kind === 'followup') return { act: 'followup', was: item.name };
  return {};
}
// For the start-of-day brief: what is overdue (up to two weeks back) or due in the next week, and hackathons starting then.
function coming(items, today, lists = null) {
  const from = addDays(today, -14), to = addDays(today, 7);
  const group = new Map(items.map((i) => [i.id, i.group])), byId = new Map(items.map((i) => [i.id, i])); // so a row on Today opens the right Pipeline tab
  const dated = events(items).filter((e) => e.date >= from && e.date <= to && (e.kind !== 'hackathon' || e.day === 1) && !(e.kind === 'followup' && e.date > today && byId.get(e.id) && byId.get(e.id).followedUp)).slice(0, 12).map((e) => ({ date: e.date, kind: e.kind, name: e.name, contact: e.contact, id: e.id, group: group.get(e.id) || null, overdue: e.date < today, ...doneBy(byId.get(e.id), e, lists) }));
  return dated;
}
// The conversations that are going on (an interview, an offer, in talks): your move, with no date of their own. Kept apart from `coming` so a page
// that was opened before this existed (an installed app is not reloaded by a deploy) never reads one as a dated row.
function talking(items, coming) {
  const have = new Set(coming.map((e) => e.id)), talks = items.filter((i) => TALKING.includes(i.status) && !have.has(i.id) && i.group !== 'hackathons').slice(0, 6)
    .map((i) => ({ date: null, kind: 'talks', name: i.name, contact: i.contact || null, id: i.id, group: i.group, status: i.status, overdue: false }));
  return talks;
}

module.exports = { GROUPS, CLOSED, APPLYING, LIMITS, FIRST_ROW, LAST_ROW, LISTS_TAB, TABS, Invalid, layoutOf, fromRows, listsFrom, writable, check, cellsFor, events, coming, talking, piece, serialOf, isoOf, addDays };
