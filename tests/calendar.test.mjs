// Run: node --test tests/calendar.test.mjs   (mock GitHub, mock Google Sheets + Calendar, mock Gemini; no network, no secrets)
// The Google Calendar that follows the Pipeline sheet, and "Look up" (Gemini with Google Search filling in a row's blanks).
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startMock, startSite, startSheets, signIn, api } from './support.mjs';

const require = createRequire(import.meta.url);
const cal = require('../api/_lib/calendar.js');

const item = (o) => ({ group: 'jobs', status: 'Sent', name: 'Acme', due: '', contact: '', next: '', ...o });
describe('what goes on the calendar', () => {
  const today = '2026-12-30';
  it('makes a follow-up, an apply-by and one multi-day event per hackathon, and leaves out closed and long-past rows', () => {
    const d = cal.desired([
      item({ id: 'jobs-2', due: '2027-01-05', contact: 'Dana', next: 'Ping her' }),
      item({ id: 'jobs-3', name: 'Old', due: '2026-11-01' }), item({ id: 'jobs-4', name: 'Gone', status: 'Rejected', due: '2027-01-06' }),
      item({ id: 'hackathons-2', group: 'hackathons', name: 'AlphaHack', status: 'Not started', role: 'Alpha U, NC', starts: '2027-01-22', ends: '2027-01-24', due: '2027-01-03', link: 'https://a.example' }),
      item({ id: 'hackathons-3', group: 'hackathons', name: 'Applied', status: 'Sent', starts: '2027-03-01', ends: '2027-03-01', due: '2027-01-03' }), // applied already: no apply-by entry
    ], today);
    assert.deepEqual(d.map((x) => [x.key, x.summary, x.start, x.end]), [
      ['jobs-2:follow', 'Follow up: Acme', '2027-01-05', '2027-01-06'],
      ['hackathons-2:event', 'Hackathon: AlphaHack', '2027-01-22', '2027-01-25'], // Google's end date is the day after the last day
      ['hackathons-2:apply', 'Apply by: AlphaHack', '2027-01-03', '2027-01-04'],
      ['hackathons-3:event', 'Hackathon: Applied', '2027-03-01', '2027-03-02']]); // the event still counts after applying; its apply-by date does not
    assert.match(d[0].description, /Contact: Dana\nNext: Ping her/); assert.match(d[1].description, /Alpha U, NC\nhttps:\/\/a\.example/);
  });
});

describe('keeping the calendar in step', () => {
  let mock, site, sheets, jar;
  before(async () => { mock = await startMock(); sheets = await startSheets(); sheets.env(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); await sheets.close(); for (const k of ['ADMIN_GOOGLE_API', 'ADMIN_GOOGLE_TOKEN', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'PIPELINE_SHEET_ID', 'GOOGLE_CALENDAR_ID', 'ADMIN_CALENDAR_API']) delete process.env[k]; });
  beforeEach(async () => { require('../api/_lib/pipeline-sheet.js').forget(); sheets.reset(); sheets.env(); sheets.calEnv(); jar = (await signIn(site, mock)).jar; });
  const post = async (b) => { const r = await api(site, jar, '/api/projects', b); return { status: r.status, body: await r.json() }; };
  const mine = () => [...sheets.events.values()].filter((e) => e.status !== 'cancelled');

  it('puts every date on the calendar, and a second sync changes nothing', async () => {
    const r = await post({ action: 'calendar' }); assert.equal(r.status, 200); assert.ok(r.body.calendar.created >= 3 && r.body.calendar.updated === 0 && r.body.calendar.removed === 0);
    const e = mine().find((x) => /^Hackathon: AlphaHack/.test(x.summary)); assert.equal(e.start.date, '2027-01-22'); assert.equal(e.end.date, '2027-01-25'); assert.equal(e.extendedProperties.private.cortex, '1');
    sheets.calls.length = 0; const again = await post({ action: 'calendar' }); assert.deepEqual(again.body.calendar, { created: 0, updated: 0, removed: 0 }); assert.deepEqual(sheets.calls, ['GET']);
  });
  it('a change made in Cortex reaches the calendar, and closing a row takes its dates off', async () => {
    await post({ action: 'calendar' }); const n = mine().length;
    const g = (await (await api(site, jar, '/api/projects?pipeline=1')).json()).pipeline; const acme = g.items.find((i) => /Acme/.test(i.name)); assert.equal(g.calendar, true);
    let r = await post({ action: 'pipeline', op: 'update', id: acme.id, was: acme.name, fields: { next: 'Ask for a call' } }); assert.equal(r.status, 200); assert.ok(!r.body.pipeline.calendarFailed);
    assert.match(mine().find((x) => /Follow up: Acme/.test(x.summary)).description, /Next: Ask for a call/);
    r = await post({ action: 'pipeline', op: 'update', id: acme.id, was: acme.name, fields: { status: 'Rejected' } }); assert.equal(mine().length, n - 1); assert.ok(!mine().some((x) => /Acme/.test(x.summary)));
  });
  it('never touches an event it did not make', async () => {
    sheets.events.set('mine0', { id: 'mine0', summary: 'Dentist', start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }); sheets.calls.length = 0;
    await post({ action: 'calendar' }); await post({ action: 'pipeline', op: 'update', id: 'jobs-2', was: 'Acme Robotics (YC S25)', fields: { status: 'Withdrawn' } });
    assert.equal(sheets.events.get('mine0').summary, 'Dentist'); assert.notEqual(sheets.events.get('mine0').status, 'cancelled'); assert.ok(!sheets.calls.includes('DELETE mine0') && !sheets.calls.includes('PATCH mine0'));
  });
  it('brings back an event that was deleted from the calendar', async () => {
    await post({ action: 'calendar' }); const e = mine()[0]; sheets.events.set(e.id, { ...e, status: 'cancelled' });
    const r = await post({ action: 'calendar' }); assert.equal(r.body.calendar.updated, 1); assert.equal(sheets.events.get(e.id).status, 'confirmed');
  });
  it('without a calendar id it is off: no button, no calendar calls, edits still save', async () => {
    delete process.env.GOOGLE_CALENDAR_ID; sheets.calls.length = 0;
    assert.equal((await (await api(site, jar, '/api/projects?pipeline=1')).json()).pipeline.calendar, false); assert.equal((await post({ action: 'calendar' })).status, 400);
    const r = await post({ action: 'pipeline', op: 'update', id: 'jobs-2', was: 'Acme Robotics (YC S25)', fields: { next: 'x' } }); assert.equal(r.status, 200); assert.equal(sheets.calls.length, 0);
  });
  it('a calendar that cannot be reached says so, and never loses the edit made in the sheet', async () => {
    process.env.GOOGLE_CALENDAR_ID = 'somebody-else@example.com';
    const r = await post({ action: 'calendar' }); assert.equal(r.status, 502); assert.equal(r.body.error, 'calendar_missing');
    const e = await post({ action: 'pipeline', op: 'update', id: 'jobs-2', was: 'Acme Robotics (YC S25)', fields: { next: 'Saved anyway' } }); assert.equal(e.status, 200); assert.equal(e.body.pipeline.calendarFailed, true); assert.equal(e.body.pipeline.items.find((i) => i.id === 'jobs-2').next, 'Saved anyway');
    process.env.GOOGLE_CALENDAR_ID = 'bad id!'; assert.equal((await post({ action: 'calendar' })).status, 500);
  });
  it('is owner-only and needs a same-origin POST', async () => {
    assert.equal((await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'calendar' }) })).status >= 400, true);
    assert.equal(sheets.calls.length, 0);
  });
  it('the 15-minute job keeps it in step too, and a calendar problem is only a warning', async () => {
    const { calendar } = await import('../scripts/memory/notify.mjs'); await calendar(); assert.ok(mine().length >= 3);
    process.env.GOOGLE_CALENDAR_ID = 'somebody-else@example.com'; await calendar(); // logs a warning, does not throw
    delete process.env.GOOGLE_CALENDAR_ID; await calendar();
  });
});

describe('look up', () => {
  let mock, site, sheets, jar, gem, seen, reply;
  const text = (o, pages = [{ web: { uri: 'https://alpha.example/hack', title: 'AlphaHack' } }, { web: { uri: 'http://insecure.example', title: 'no' } }]) => ({ candidates: [{ content: { parts: [{ text: `Here you go:\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\`` }] }, groundingMetadata: { groundingChunks: pages } }] });
  before(async () => {
    mock = await startMock(); sheets = await startSheets(); sheets.env(); site = await startSite(mock, { buildDelayMs: 10 });
    gem = await new Promise((done) => { const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { seen.push({ key: q.headers['x-goog-api-key'], body: JSON.parse(b) }); const x = reply(); r.statusCode = x.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(x.body)); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
    process.env.GEMINI_API_BASE = `http://127.0.0.1:${gem.address().port}`; process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_SEARCH_TIMEOUT_MS = '1500';
  });
  after(async () => { await site.close(); await mock.close(); await sheets.close(); gem.closeAllConnections(); gem.close(); for (const k of ['GEMINI_API_BASE', 'GEMINI_API_KEY', 'GEMINI_SEARCH_TIMEOUT_MS', 'ADMIN_GOOGLE_API', 'ADMIN_GOOGLE_TOKEN', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'PIPELINE_SHEET_ID']) delete process.env[k]; });
  beforeEach(async () => { seen = []; reply = () => ({ status: 200, body: text({ about: 'A weekend hackathon at Alpha University.', link: 'https://alpha.example/hack', host: 'Alpha University, Raleigh, NC', starts: '2027-02-05', ends: '2027-02-07', apply_by: '2027-01-20' }) }); jar = (await signIn(site, mock)).jar; });
  const look = async (b) => { const r = await api(site, jar, '/api/projects', { action: 'lookup', ...b }); return { status: r.status, body: await r.json() }; };

  it('suggests the blanks with Google Search switched on, and sends only the name', async () => {
    const r = await look({ group: 'hackathons', name: 'AlphaHack', role: '' }); assert.equal(r.status, 200);
    assert.deepEqual(r.body.fields, { notes: 'A weekend hackathon at Alpha University.', link: 'https://alpha.example/hack', due: '2027-01-20', role: 'Alpha University, Raleigh, NC', starts: '2027-02-05', ends: '2027-02-07' });
    assert.deepEqual(r.body.pages, [{ title: 'AlphaHack', url: 'https://alpha.example/hack' }], 'only https pages are shown');
    assert.equal(seen.length, 1); assert.equal(seen[0].key, 'k'); assert.deepEqual(seen[0].body.tools, [{ google_search: {} }]); assert.match(seen[0].body.contents[0].parts[0].text, /"AlphaHack"/);
    assert.equal(sheets.writes.length, 0, 'nothing is written to the sheet by a look up');
  });
  it('for a company: what it does, never dates or a link it does not need, and what you typed as the role', async () => {
    reply = () => ({ status: 200, body: text({ about: 'Acme builds warehouse robots.', link: 'https://acme.example', apply_by: '' }) });
    const r = await look({ group: 'jobs', name: 'Acme', role: 'Summer intern' }); assert.deepEqual(r.body.fields, { notes: 'Acme builds warehouse robots.' }); assert.match(seen[0].body.contents[0].parts[0].text, /"Summer intern"/);
  });
  it('checks every field: bad dates, a backwards range, far-off years, non-https links and markup are dropped', async () => {
    reply = () => ({ status: 200, body: text({ about: 'Fine <script>x</script> text', link: 'http://nope.example', host: '', starts: '2027-03-09', ends: '2027-03-01', apply_by: '2031-01-01' }) });
    const r = await look({ group: 'hackathons', name: 'X Hack' }); assert.deepEqual(r.body.fields, { notes: 'Fine script x /script text' });
    reply = () => ({ status: 200, body: text({ about: '', link: '', starts: '2027-02-30', ends: '2027-02-31' }) }); const none = await look({ group: 'hackathons', name: 'X Hack' }); assert.equal(none.status, 502); assert.match(none.body.message, /reliable/);
  });
  it('a model outage, bad reply, rejected key or missing key gives a plain message', async () => {
    reply = () => ({ status: 503, body: {} }); let r = await look({ group: 'jobs', name: 'Acme' }); assert.equal(r.status, 502); assert.equal(r.body.error, 'gemini'); assert.equal(seen.length, 1, 'one try: a search is slow');
    reply = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'no json here' }] } }] } }); assert.equal((await look({ group: 'jobs', name: 'Acme' })).status, 502);
    reply = () => ({ status: 403, body: {} }); assert.equal((await look({ group: 'jobs', name: 'Acme' })).body.error, 'gemini_key');
    const key = process.env.GEMINI_API_KEY; delete process.env.GEMINI_API_KEY; seen.length = 0; r = await look({ group: 'jobs', name: 'Acme' }); assert.equal(r.status, 503); assert.equal(seen.length, 0); process.env.GEMINI_API_KEY = key;
  });
  it('refuses an unknown group, a missing or non-text name, and a signed-out caller', async () => {
    for (const b of [{ group: 'x', name: 'Acme' }, { group: 'jobs', name: '' }, { group: 'jobs', name: 7 }, { group: 'jobs' }]) assert.equal((await look(b)).status, 400, JSON.stringify(b));
    assert.equal(seen.length, 0); assert.equal((await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'lookup', group: 'jobs', name: 'Acme' }) })).status >= 400, true); assert.equal(seen.length, 0);
  });
});
