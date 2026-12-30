'use strict';
// Project ideas you want to remember (memory/ideas.json in the private drafts repo): a title, a note, and where it stands.
const crypto = require('node:crypto');
const localday = require('./localday');
const { timezone } = require('../../scripts/config.json');

const STATUSES = ['idea', 'building', 'parked', 'done'];
const LIMITS = { items: 200, title: 100, note: 1000 };
const ID = /^idea-[0-9a-f]{8}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
class IdeaError extends Error {}
const bad = (m) => { throw new IdeaError(m); };
const text = (v, max, label, empty) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  const t = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!t && !empty) bad(`${label} cannot be empty.`);
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029<>]/.test(t)) bad(`${label} has characters that are not allowed.`);
  return t;
};

function cleanItem(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) bad('Not an idea.');
  const title = text(x.title, LIMITS.title, 'The title', false).replace(/\s+/g, ' ');
  if (!STATUSES.includes(x.status)) bad('Unknown status.');
  const id = x.id === undefined ? `idea-${crypto.randomBytes(4).toString('hex')}` : (typeof x.id === 'string' && ID.test(x.id) ? x.id : bad('Bad idea id.'));
  const added = x.added === undefined ? localday.dayIn(timezone) : (typeof x.added === 'string' && DATE.test(x.added) && !Number.isNaN(Date.parse(x.added)) ? x.added : bad('Bad date.'));
  return { id, title, note: text(x.note ?? '', LIMITS.note, 'The note', true), status: x.status, added };
}
function clean(list) {
  if (!Array.isArray(list) || list.length > LIMITS.items) bad(`Keep up to ${LIMITS.items} ideas.`);
  const items = list.map(cleanItem);
  if (new Set(items.map((i) => i.id)).size !== items.length) bad('The same idea is listed twice.');
  return items;
}
function parse(raw) { let d; try { d = JSON.parse(raw); } catch { bad('ideas.json is not valid JSON.'); } if (!d || typeof d !== 'object') bad('ideas.json has no ideas list.'); return clean(d.ideas); }
const serialize = (items) => `${JSON.stringify({ ideas: clean(items) }, null, 2)}\n`;

module.exports = { STATUSES, LIMITS, IdeaError, clean, parse, serialize };
