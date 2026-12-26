'use strict';
// The memory: what you did, one entry each, kept per month in the private drafts repo (memory/YYYY-MM.json).
// Shared by the admin API, the daily capture script and the tests, so what one writes the others can read.
const TYPES = ['shipped', 'fixed', 'started', 'released', 'learned', 'competition', 'hackathon', 'event', 'win', 'daily', 'note', 'week'];
const LIMITS = { title: 140, fact: 300, facts: 8, detail: 4000, links: 5, link: 300 };
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ID = /^[a-z0-9][a-z0-9:#._/-]{2,120}$/i;
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;

class MemoryError extends Error {}
const bad = (m) => { throw new MemoryError(m); };

const text = (v, max, label, { multiline = false, empty = false } = {}) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  let t = v.normalize('NFC').replace(/\r\n?/g, '\n');
  if (CTRL.test(t)) bad(`${label} has characters that are not allowed.`);
  t = multiline ? t.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim() : t.replace(/\s+/g, ' ').trim();
  if (!t && !empty) bad(`${label} cannot be empty.`);
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  return t;
};
const link = (v) => {
  let u; try { u = new URL(v); } catch { bad('A link is not a web address.'); }
  if (u.protocol !== 'https:' || u.username || u.password || v.length > LIMITS.link) bad('Links must be https addresses without a login.');
  return u.href;
};

// An entry from untrusted input (the admin page) or from the capture script. Unknown fields are dropped.
function cleanEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) bad('Not an entry.');
  if (!TYPES.includes(e.type)) bad('Unknown type.');
  if (typeof e.date !== 'string' || !DATE.test(e.date)) bad('The date must look like 2026-12-31.');
  const facts = e.facts === undefined ? [] : e.facts;
  if (!Array.isArray(facts) || facts.length > LIMITS.facts) bad(`An entry can have up to ${LIMITS.facts} facts.`);
  const links = e.links === undefined ? [] : e.links;
  if (!Array.isArray(links) || links.length > LIMITS.links) bad(`An entry can have up to ${LIMITS.links} links.`);
  const out = {
    id: typeof e.id === 'string' && ID.test(e.id) ? e.id : bad('Bad id.'),
    date: e.date, type: e.type,
    title: text(e.title, LIMITS.title, 'The title'),
    facts: facts.map((f) => text(f, LIMITS.fact, 'A fact')),
    detail: e.detail === undefined ? '' : text(e.detail, LIMITS.detail, 'The details', { multiline: true, empty: true }),
    repo: e.repo == null ? null : /^[\w.-]+\/[\w.-]+$/.test(e.repo) ? e.repo : bad('Bad repository name.'),
    links: links.map((l) => link(l)),
    source: e.source === 'github' || e.source === 'auto' ? e.source : 'manual', // github: captured from GitHub; auto: a summary the memory wrote itself
    created: typeof e.created === 'string' && !Number.isNaN(Date.parse(e.created)) ? new Date(e.created).toISOString() : bad('Bad created time.'),
  };
  if (e.edited === true) out.edited = true;
  if (e.deleted === true) out.deleted = true;
  return out;
}

function parseMonth(raw) {
  let d; try { d = JSON.parse(raw); } catch { bad('The memory file is not valid JSON.'); }
  if (!d || !Array.isArray(d.entries)) bad('The memory file has no entries list.');
  return d.entries.map(cleanEntry);
}
const order = (a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1);
const serializeMonth = (entries) => `${JSON.stringify({ entries: [...entries].sort(order) }, null, 2)}\n`;
const monthOf = (date) => date.slice(0, 7);
const fileOf = (month) => `memory/${month}.json`;
const visible = (entries) => entries.filter((e) => !e.deleted);

// What the admin page may change on an existing entry. Everything else stays as it was.
function patchEntry(entry, p) {
  if (!p || typeof p !== 'object') bad('Nothing to change.');
  return cleanEntry({ ...entry, ...['title', 'facts', 'detail', 'type', 'date'].reduce((o, k) => (p[k] === undefined ? o : { ...o, [k]: p[k] }), {}), edited: true });
}
const newId = (now = Date.now()) => `manual-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

module.exports = { TYPES, LIMITS, MONTH, MemoryError, cleanEntry, parseMonth, serializeMonth, monthOf, fileOf, visible, patchEntry, newId };
