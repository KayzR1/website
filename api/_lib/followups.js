'use strict';
// "I followed up": the sheet's follow-up date is a formula Cortex never writes, so a follow-up done is kept here instead, in memory/followups.json in
// the private drafts repo: { rows: { "<tab>:<name>": { done: date, next: date } } }. Everything that reads the Pipeline (the Pipeline tab, Today, the
// calendar, the phone notifications) puts these on top of the sheet's rows with overlay(), so a followed-up row is not due again until `next`.
// The key is the tab and the name, not the row number: rows move. A date the sheet's own formula gives that is later than `next` wins, so a new
// "sent" date in the sheet still moves the follow-up on.
const gh = require('./github');
const localday = require('./localday');
const { ApiError } = require('./http');
const cfg = require('../../scripts/config.json');

const FILE = 'memory/followups.json';
const MAX = 400;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
class FollowError extends Error {}
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const keyOf = (i) => `${i.group}:${String(i.name || '').trim().toLowerCase()}`;
const real = (d) => typeof d === 'string' && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && addDays(d, 0) === d;

function parse(text) {
  if (text === null || text === undefined || String(text).trim() === '') return {};
  let d; try { d = JSON.parse(text); } catch { throw new FollowError(`${FILE} is not valid JSON.`); }
  if (!d || typeof d !== 'object' || Array.isArray(d) || !d.rows || typeof d.rows !== 'object' || Array.isArray(d.rows)) throw new FollowError(`${FILE} is not in the expected shape.`);
  const rows = {};
  for (const [k, v] of Object.entries(d.rows)) if (/^(jobs|funding|hackathons):.{1,200}$/.test(k) && v && real(v.done) && real(v.next)) rows[k] = { done: v.done, next: v.next };
  return rows;
}
const serialize = (rows) => `${JSON.stringify({ rows }, null, 1)}\n`;

// the rows with a follow-up that was done put on top of the sheet's own date (jobs and funding only, and only while the row is open)
function overlay(items, rows, closed = []) {
  if (!rows || !Object.keys(rows).length) return items;
  return items.map((i) => {
    const r = i.group === 'hackathons' || closed.includes(i.status) ? null : rows[keyOf(i)];
    return r && (!i.due || r.next > i.due) ? { ...i, due: r.next, followedUp: r.done } : i;
  });
}
// -> { rows, prev } with prev what this row held before (null if nothing), so Undo can put back exactly that
function done(rows, key, today, days) {
  const next = { ...rows }, prev = rows[key] || null; next[key] = { done: today, next: addDays(today, days) };
  const keys = Object.keys(next); if (keys.length > MAX) for (const k of keys.sort((a, b) => next[a].done.localeCompare(next[b].done)).slice(0, keys.length - MAX)) delete next[k];
  return { rows: next, prev };
}
function restore(rows, key, prev) { const next = { ...rows }; if (prev) next[key] = { done: prev.done, next: prev.next }; else delete next[key]; return next; }

async function load(c, token) {
  const f = await gh.getFile(c, token, c.drafts, FILE);
  try { return { sha: f ? f.sha : null, rows: parse(f ? f.text : null) }; } catch (e) { if (e instanceof FollowError) throw new ApiError(422, 'unreadable', `${e.message} Fix ${FILE} on GitHub.`); throw e; }
}
// A sheet read with these put on top. Never an error: no file, or no answer from GitHub, leaves the sheet's own dates.
async function overlaid(c, token, r, closed) { try { return { ...r, items: overlay(r.items, (await load(c, token)).rows, closed) }; } catch { return r; } }

// Followed up / Undo, always on top of the newest copy of the file (the weekly jobs never write it, but two taps can race)
async function change(c, token, b, find) {
  const day = localday.dayIn(cfg.timezone);
  for (let tries = 0; ; tries++) {
    const cur = await load(c, token); let key, rows, prev;
    if (b.op === 'done') {
      const item = await find(b.id, b.was); key = keyOf(item); ({ rows, prev } = done(cur.rows, key, day, cfg.followUpDays));
    } else if (b.op === 'undo') {
      key = typeof b.key === 'string' ? b.key : ''; if (!/^(jobs|funding):.{1,200}$/.test(key)) throw new ApiError(400, 'invalid', 'Bad row.');
      const p = b.prev === null ? null : b.prev && real(b.prev.done) && real(b.prev.next) ? b.prev : undefined; if (p === undefined) throw new ApiError(400, 'invalid', 'Bad undo.');
      rows = restore(cur.rows, key, p); prev = p;
    } else throw new ApiError(400, 'bad_request', 'Unknown change.');
    try { await gh.putFile(c, token, c.drafts, FILE, serialize(rows), b.op === 'done' ? 'Followed up' : 'Undo follow-up', cur.sha); return { key, prev, next: rows[key] ? rows[key].next : null }; }
    catch (e) { if (tries >= 2 || !(e instanceof ApiError) || e.status !== 409) throw e; }
  }
}

module.exports = { FILE, FollowError, keyOf, parse, serialize, overlay, done, restore, load, overlaid, change };
