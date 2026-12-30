'use strict';
// Keeps one Google Calendar in step with the Pipeline: a follow-up date, an apply-by date and each hackathon become all-day events.
// The sheet stays the master. Cortex only ever touches events it made itself (each carries a private marker), under the permission you gave
// the robot login on that one calendar, so nothing else on it is read, changed or deleted. No packages.
const crypto = require('node:crypto');
const { ApiError } = require('./http');
const { token } = require('./google-auth');
const pf = require('./pipeline-format');

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const ID = /^[\w.@%+-]{3,200}$/;
const MARK = 'cortex';
const setup = (c) => [!c.sheetKey && 'GOOGLE_SERVICE_ACCOUNT_JSON', !c.calendarId && 'GOOGLE_CALENDAR_ID'].filter(Boolean);
const down = (m, code = 'calendar_error') => new ApiError(502, code, m);

// -> [{ key, summary, start, end (exclusive, as Google wants it), description }] for everything open and not long past
function desired(items, today) {
  const out = [], from = pf.addDays(today, -7), note = (i, more) => [i.contact && `Contact: ${i.contact}`, i.next && `Next: ${i.next}`, more].filter(Boolean).join('\n');
  for (const i of items.filter((x) => !pf.CLOSED.includes(x.status))) {
    if (i.group === 'hackathons') {
      if (i.starts && i.ends && i.ends >= from) out.push({ key: `${i.id}:event`, summary: `Hackathon: ${i.name}`, start: i.starts, end: pf.addDays(i.ends, 1), description: note(i, [i.role, i.link].filter(Boolean).join('\n')) });
      if (i.due && i.due >= from && pf.APPLYING.includes(i.status)) out.push({ key: `${i.id}:apply`, summary: `Apply by: ${i.name}`, start: i.due, end: pf.addDays(i.due, 1), description: note(i, i.link) });
    } else if (i.due && i.due >= from) out.push({ key: `${i.id}:follow`, summary: `Follow up: ${i.name}`, start: i.due, end: pf.addDays(i.due, 1), description: note(i) });
  }
  return out;
}
// Google event ids: lower-case letters a-v and digits. The same key always gives the same id, so a second run finds what the first made.
const idOf = (c, key) => crypto.createHash('sha1').update(`${c.sheetId}:${key}`).digest('hex');
const body = (c, d) => ({ summary: d.summary.slice(0, 200), description: `${d.description ? `${d.description}\n\n` : ''}Kept by Cortex from your Pipeline sheet. Change it in the sheet.`.slice(0, 1000), start: { date: d.start }, end: { date: d.end }, extendedProperties: { private: { [MARK]: '1', key: d.key } }, status: 'confirmed' });

async function call(c, method, path, payload) {
  if (!ID.test(c.calendarId)) throw new ApiError(500, 'misconfigured', 'GOOGLE_CALENDAR_ID is not a calendar id.');
  const t = await token(c, SCOPE); let r;
  try { r = await fetch(`${c.calendarApi}/calendars/${encodeURIComponent(c.calendarId)}/events${path}`, { method, headers: { authorization: `Bearer ${t}`, ...(payload ? { 'content-type': 'application/json' } : {}) }, body: payload ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(20000) }); } catch { throw down('Could not reach Google Calendar.', 'calendar_down'); }
  if (r.ok) return r.status === 204 ? {} : r.json();
  if (r.status === 409 && method === 'POST') return null; // it already exists (or was deleted earlier): the caller patches it instead
  if (r.status === 401 || r.status === 403) throw down('Google refused access to the calendar. Turn on the Google Calendar API and share that calendar with the service account (Make changes to events).', 'calendar_denied');
  if (r.status === 404 && method === 'DELETE') return {};
  if (r.status === 404) throw down('That calendar was not found. Check GOOGLE_CALENDAR_ID.', 'calendar_missing');
  throw down('Google Calendar had a problem. Try again.');
}

// items: the Pipeline rows (pipeline-sheet read). -> { created, updated, removed }
async function sync(c, items, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10), want = new Map(desired(items, today).map((d) => [idOf(c, d.key), d]));
  const have = new Map(); let page = '';
  do {
    const q = new URLSearchParams({ privateExtendedProperty: `${MARK}=1`, timeMin: `${pf.addDays(today, -7)}T00:00:00Z`, maxResults: '250', singleEvents: 'true' }); if (page) q.set('pageToken', page);
    const j = await call(c, 'GET', `?${q}`);
    for (const e of j.items || []) have.set(e.id, e); page = j.nextPageToken || '';
  } while (page);
  const out = { created: 0, updated: 0, removed: 0 };
  for (const [id, d] of want) {
    const e = have.get(id), same = e && e.summary === d.summary.slice(0, 200) && e.start && e.start.date === d.start && e.end && e.end.date === d.end && (e.description || '') === body(c, d).description;
    if (same) continue;
    if (e) { await call(c, 'PATCH', `/${id}`, body(c, d)); out.updated++; continue; }
    if (await call(c, 'POST', '', { id, ...body(c, d) }) === null) { await call(c, 'PATCH', `/${id}`, body(c, d)); out.updated++; } else out.created++;
  }
  for (const id of have.keys()) if (!want.has(id)) { await call(c, 'DELETE', `/${id}`); out.removed++; }
  return out;
}

module.exports = { setup, desired, sync, SCOPE };
