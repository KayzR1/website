'use strict';
// What the New screen asks for, behind /api/projects (the 12-function limit leaves no room for a file of its own): the list the finder found, and
// Add, Dismiss and Undo. The list lives in memory/opportunities.json in the private drafts repo (see opps-store.js).
// Add sends only the item's id: the row is built here from the saved item, checked by the sheet's own check(), written, and only then marked added.
const store = require('./opps-store');
const sheet = require('./pipeline-sheet');
const calendar = require('./calendar');
const followups = require('./followups');
const pf = require('./pipeline-format');
const localday = require('./localday');
const gh = require('./github');
const { ApiError } = require('./http');
const { timezone } = require('../../scripts/config.json');

async function load(c, token) {
  const f = await gh.getFile(c, token, c.drafts, store.FILE);
  try { return { sha: f ? f.sha : null, state: store.parse(f ? f.text : null) }; } catch (e) { if (e instanceof store.OppsError) throw new ApiError(422, 'unreadable', `${e.message} Fix ${store.FILE} on GitHub.`); throw e; }
}
const count = (s) => ({ count: store.undecided(s).length });
const read = async (c, token) => ({ opps: store.view((await load(c, token)).state) });

// One change to the record, on top of the newest copy of the file. A collision with the weekly job or another tap is read again, up to three times.
async function mark(c, token, id, to, row) {
  for (let tries = 0; ; tries++) {
    const cur = await load(c, token), next = store.mark(cur.state, id, to, localday.dayIn(timezone), row);
    if (!next) throw new ApiError(404, 'not_found', 'That one is not on the list any more. Refresh.');
    if (store.serialize(next) === store.serialize(cur.state)) return next;
    try { await gh.putFile(c, token, c.drafts, store.FILE, store.serialize(next), `Opportunity ${to === 'seen' ? 'back on the list' : to}`, cur.sha); return next; }
    catch (e) { if (tries >= 2 || !(e instanceof ApiError) || e.status !== 409) throw e; }
  }
}
// the calendar follows the sheet; if it cannot, the change still stands
const follow = async (c, token, items) => { if (!calendar.setup(c).length) { try { await calendar.sync(c, (await followups.overlaid(c, token, { items }, pf.CLOSED)).items); } catch { /* the Pipeline tab's Sync calendar does it later */ } } };
const needSheet = (c) => { if (sheet.setup(c).length) throw new ApiError(400, 'not_set_up', 'The sheet is not connected yet.'); };

async function add(c, token, id) {
  const { state } = await load(c, token), item = state.items.find((i) => i.id === id), was = state.record[id];
  if (!item || !was) throw new ApiError(404, 'not_found', 'That one is not on the list any more. Refresh.');
  if (was.s === 'added') return count(state);
  if (was.s === 'dismissed') throw new ApiError(409, 'conflict', 'You dismissed that one. Undo that first.');
  needSheet(c);
  const now = await sheet.read(c); let row = store.inSheet(item, now.items); // already in the Pipeline (say, the tap came twice): no second row
  if (!row) {
    let built; try { built = store.rowFor(item, now.lists, now.layouts[item.kind === 'hackathon' ? 'hackathons' : 'jobs']); } catch (e) { if (e instanceof store.OppsError) throw new ApiError(400, 'invalid', e.message); throw e; }
    const after = await sheet.change(c, { op: 'add', group: built.group, fields: built.fields }), had = new Set(now.items.map((i) => i.id));
    row = after.items.find((i) => !had.has(i.id) && i.group === built.group && i.name === built.fields.name);
    await follow(c, token, after.items);
  }
  return count(await mark(c, token, id, 'added', row && row.id));
}
async function undo(c, token, id) {
  const { state } = await load(c, token), item = state.items.find((i) => i.id === id), was = state.record[id];
  if (!item || !was) throw new ApiError(404, 'not_found', 'That one is not on the list any more. Refresh.');
  if (was.s === 'added' && was.row) { // take the row back out, but only if it is still the one that was added and you have not touched it
    needSheet(c);
    const row = (await sheet.read(c)).items.find((i) => i.id === was.row);
    if (row && row.name === item.name) {
      if (row.status !== 'Not started') throw new ApiError(409, 'conflict', 'That row has changed in the Pipeline since. Remove it there if you want it gone.');
      await follow(c, token, (await sheet.change(c, { op: 'delete', id: row.id, was: row.name })).items);
    }
  }
  return count(await mark(c, token, id, 'seen'));
}
async function dismiss(c, token, id) {
  const { state } = await load(c, token), was = state.record[id];
  if (was && was.s === 'added') throw new ApiError(409, 'conflict', 'You already added that one.');
  return count(await mark(c, token, id, 'dismissed'));
}

// b: { op: 'add' | 'dismiss' | 'undo', id }
async function change(c, token, b) {
  if (typeof b.id !== 'string' || !store.ID.test(b.id)) throw new ApiError(400, 'bad_request', 'Which one?');
  if (b.op === 'add') return add(c, token, b.id);
  if (b.op === 'dismiss') return dismiss(c, token, b.id);
  if (b.op === 'undo') return undo(c, token, b.id);
  throw new ApiError(400, 'bad_request', 'Unknown action.');
}

module.exports = { read, change };
