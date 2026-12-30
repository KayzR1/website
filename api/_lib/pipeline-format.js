'use strict';
// Your pipeline: applications, funding and hackathons (memory/pipeline.json in the private drafts repo), and the calendar made from them.
const crypto = require('node:crypto');

const GROUPS = ['jobs', 'funding', 'hackathons'];
const STATUSES = ['Not started', 'Not confirmed', 'Sent', 'In talks', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn'];
const CLOSED = ['Rejected', 'Withdrawn'];
const TYPES = ['Internship', 'Job', 'Research', 'Fellowship', 'Funding', 'Other'];
const FOLLOW_UP_DAYS = 14; // how long after sending you follow up, unless you say otherwise
const LIMITS = { items: 300, name: 100, role: 140, via: 60, contact: 100, next: 80, notes: 600, check: 200, travel: 300, team: 300, link: 300 };
const ID = /^pipe-[0-9a-f]{8}$/;
const SHARED = ['name', 'role', 'status', 'sent', 'due', 'contact', 'next', 'notes', 'check'];
const FIELDS = { jobs: [...SHARED, 'type', 'via'], funding: [...SHARED, 'type', 'via'], hackathons: [...SHARED, 'starts', 'ends', 'travel', 'team', 'link'] };
const DATES = ['sent', 'due', 'starts', 'ends'];
const REQUIRED = ['name', 'starts', 'ends'];
class Invalid extends Error {}
const bad = (m) => { throw new Invalid(m); };
const LABEL = { name: 'The name', role: 'The role', via: 'Applied via', contact: 'The contact', next: 'The next step', notes: 'The notes', check: 'The check', travel: 'The travel note', team: 'The team note', link: 'The link' };

const text = (v, max, label) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  const t = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029<>]/.test(t)) bad(`${label} has characters that are not allowed.`);
  return t;
};
const day = (v, label) => {
  if (v === '') return '';
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) bad(`${label} is not a date.`);
  return v;
};
const url = (v) => {
  const t = text(v, LIMITS.link, LABEL.link); if (!t) return '';
  let u; try { u = new URL(t); } catch { bad('The link is not a web address.'); }
  if (u.protocol !== 'https:' || /\s/.test(t)) bad('The link must start with https://.');
  return t;
};

function cleanItem(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) bad('Not an application.');
  if (!GROUPS.includes(x.group)) bad('Unknown group.');
  const id = x.id === undefined ? `pipe-${crypto.randomBytes(4).toString('hex')}` : (typeof x.id === 'string' && ID.test(x.id) ? x.id : bad('Bad id.'));
  const out = { id, group: x.group };
  for (const f of FIELDS[x.group]) {
    const v = x[f] === undefined ? '' : x[f];
    out[f] = f === 'status' ? (STATUSES.includes(v) ? v : bad('Unknown status.')) : f === 'type' ? (TYPES.includes(v) ? v : bad('Unknown type.')) : DATES.includes(f) ? day(v, `The ${f} date`) : f === 'link' ? url(v) : text(v, LIMITS[f], LABEL[f]);
    if (REQUIRED.includes(f) && !out[f]) bad(f === 'name' ? 'Give it a name.' : 'A hackathon needs start and end dates.');
  }
  if (out.group === 'hackathons' && out.ends < out.starts) bad('The hackathon ends before it starts.');
  return out;
}
function clean(list) {
  if (!Array.isArray(list) || list.length > LIMITS.items) bad(`Keep up to ${LIMITS.items} items.`);
  const items = list.map(cleanItem);
  if (new Set(items.map((i) => i.id)).size !== items.length) bad('The same item is listed twice.');
  return items;
}
function parse(raw) { let d; try { d = JSON.parse(raw); } catch { bad('pipeline.json is not valid JSON.'); } if (!d || typeof d !== 'object') bad('pipeline.json has no list.'); return clean(d.items); }
const serialize = (items) => `${JSON.stringify({ items: clean(items) }, null, 2)}\n`;

const addDays = (d, n) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

// What goes on the calendar, oldest first: each day of a hackathon you have not been turned down for, its apply-by date, and the
// follow-up date of anything still open. Rejected and withdrawn items are left out.
function events(items) {
  const out = [];
  for (const i of items.filter((x) => !CLOSED.includes(x.status))) {
    const base = { id: i.id, name: i.name, contact: i.contact || null };
    if (i.group === 'hackathons') {
      const n = Math.round((Date.parse(i.ends) - Date.parse(i.starts)) / 86400000) + 1;
      for (let k = 0; k < n; k++) out.push({ ...base, date: addDays(i.starts, k), kind: 'hackathon', day: k + 1, of: n });
      if (i.due) out.push({ ...base, date: i.due, kind: 'deadline' });
    } else if (i.due) out.push({ ...base, date: i.due, kind: 'followup' });
  }
  const order = { followup: 0, deadline: 1, hackathon: 2 };
  return out.sort((a, b) => (a.date === b.date ? order[a.kind] - order[b.kind] || (a.name < b.name ? -1 : 1) : a.date < b.date ? -1 : 1));
}

module.exports = { GROUPS, STATUSES, CLOSED, TYPES, LIMITS, FOLLOW_UP_DAYS, Invalid, clean, parse, serialize, events, addDays };
