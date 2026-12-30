// Run: node --test tests/pipeline.test.mjs   (mock GitHub and a mock Google; no network, no secrets)
// The pipeline is your Google Sheet: the format (layout, checks, calendar) and the endpoint that reads it live and writes edits into its cells.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock, startSite, startSheets, signIn, api, serial } from './support.mjs';

const require = createRequire(import.meta.url);
const pf = require('../api/_lib/pipeline-format.js');
import { groupOf, groupItems, nextDateOf, isOverdue, APPLYING as UI_APPLYING, CLOSED as UI_CLOSED } from '../admin/pipeline-groups.mjs';

describe('pipeline-format', () => {
  const head = [3, 'Role / program', 'Type', 'Applied via', 'Status', 'Date sent', 'Days since sent', 'Follow up by', 'Contact'];
  it('finds columns by their headers, so moving them is fine, and refuses a tab without Status', () => {
    assert.equal(pf.layoutOf('jobs', head).status, 4); assert.equal(pf.layoutOf('jobs', head).due, 7);
    const moved = [3, 'Status', 'Role / program', 'Date sent']; assert.deepEqual(pf.layoutOf('jobs', moved), { name: 0, status: 1, role: 2, sent: 3 });
    assert.equal(pf.layoutOf('jobs', [3, 'Role / program']), null); assert.equal(pf.layoutOf('jobs', undefined), null);
  });
  it('turns rows into items: dates from sheet numbers, blank rows free, ids by row', () => {
    const lay = pf.layoutOf('jobs', head);
    const r = pf.fromRows('jobs', [head, ['Acme', 'Intern', 'Internship', 'Email', 'Sent', serial0('2026-12-22'), 7, serial0('2027-01-05'), 'Dana'], [], ['Beta', '', 'Job', '', 'Sent']], lay);
    assert.equal(r.items.length, 2); assert.equal(r.items[0].id, 'jobs-2'); assert.equal(r.items[0].sent, '2026-12-22'); assert.equal(r.items[0].due, '2027-01-05'); assert.equal(r.items[1].id, 'jobs-4'); assert.equal(r.items[1].sent, '');
    assert.equal(r.free[0], 3); assert.ok(!r.free.includes(2));
  });
  it('reads a link from =HYPERLINK(...) or a plain address, and nothing else', () => {
    const hh = ['H', 'Host and location', 'Starts', 'Ends', 'Status', 'Link'], lay = pf.layoutOf('hackathons', hh);
    const vals = [hh, ['A', 'x', 1, 1, 'Sent', 'Portal'], ['B', 'x', 1, 1, 'Sent', 'Portal'], ['C', 'x', 1, 1, 'Sent', 'Portal']];
    const forms = [hh, ['', '', '', '', '', '=HYPERLINK("https://a.example/x","Portal")'], ['', '', '', '', '', 'https://b.example'], ['', '', '', '', '', '=HYPERLINK("javascript:alert(1)","x")']];
    assert.deepEqual(pf.fromRows('hackathons', vals, lay, forms).items.map((i) => i.link), ['https://a.example/x', 'https://b.example', '']);
  });
  it('checks what you type against the sheet\'s own lists, and never lets you write the formula columns', () => {
    const lay = pf.layoutOf('jobs', head), lists = { status: ['Sent', 'Rejected'], type: ['Job', 'Internship'], via: [], next: [] };
    const ok = pf.check('jobs', lay, { name: ' Acme ', status: 'Sent', type: 'Job', sent: '2026-12-22', due: '2030-01-01', contact: '=1+1' }, lists);
    assert.equal(ok.name, 'Acme'); assert.equal(ok.contact, '=1+1'); assert.ok(!('due' in ok), 'Follow up by is the sheet\'s formula');
    for (const bad of [{ name: '', status: 'Sent', type: 'Job' }, { name: 'x', status: 'Maybe', type: 'Job' }, { name: 'x', status: 'Sent', type: 'Cat' }, { name: 'x', status: 'Sent', type: 'Job', sent: '2026-13-40' }, { name: 'x'.repeat(101), status: 'Sent', type: 'Job' }, { name: 'x', status: 'Sent', type: 'Job', contact: 5 }, { name: 'x\u0000', status: 'Sent', type: 'Job' }]) assert.throws(() => pf.check('jobs', lay, bad, lists), pf.Invalid);
    const hl = pf.layoutOf('hackathons', ['H', 'Host and location', 'Starts', 'Ends', 'Status', 'Link']), hb = { name: 'H', status: 'Sent', starts: '2027-01-02', ends: '2027-01-03' };
    assert.equal(pf.check('hackathons', hl, hb, lists).link, '');
    for (const bad of [{ ...hb, starts: '' }, { ...hb, ends: '2027-01-01' }, { ...hb, link: 'http://x.example' }, { ...hb, link: 'javascript:alert(1)' }, { ...hb, link: 'https://a b' }]) assert.throws(() => pf.check('hackathons', hl, bad, lists), pf.Invalid);
  });
  it('lists every day of a hackathon you are not out of, apply-by dates and open follow-ups; closed ones are left out', () => {
    const items = [
      { id: 'h1', group: 'hackathons', name: 'A', status: 'Not started', starts: '2027-01-22', ends: '2027-01-24', due: '2027-01-03', contact: '' },
      { id: 'h2', group: 'hackathons', name: 'B', status: 'Sent', starts: '2027-01-22', ends: '2027-01-23', due: '', contact: '' },
      { id: 'h4', group: 'hackathons', name: 'Applied', status: 'Sent', starts: '2027-03-01', ends: '2027-03-01', due: '2027-01-03', contact: '' }, // already applied: the apply-by date is no deadline any more
      { id: 'h3', group: 'hackathons', name: 'C', status: 'Rejected', starts: '2027-01-22', ends: '2027-01-22', due: '', contact: '' },
      { id: 'j1', group: 'jobs', name: 'D', status: 'Sent', due: '2027-01-06', contact: 'Dana' }, { id: 'j2', group: 'jobs', name: 'E', status: 'Withdrawn', due: '2027-01-06', contact: '' }, { id: 'j3', group: 'jobs', name: 'F', status: 'Sent', due: '', contact: '' },
    ];
    const ev = pf.events(items); assert.deepEqual(ev.map((e) => `${e.date} ${e.kind} ${e.name}`), ['2027-01-03 deadline A', '2027-01-06 followup D', '2027-01-22 hackathon A', '2027-01-22 hackathon B', '2027-01-23 hackathon A', '2027-01-23 hackathon B', '2027-01-24 hackathon A', '2027-03-01 hackathon Applied']);
    assert.equal(ev[2].day, 1); assert.equal(ev[2].of, 3);
    assert.deepEqual(pf.coming(items, '2027-01-02').map((e) => `${e.kind} ${e.name}`), ['deadline A', 'followup D']);
    assert.deepEqual(pf.coming(items, '2027-01-02').map((e) => `${e.id} ${e.group}`), ['h1 hackathons', 'j1 jobs'], 'Today opens the right Pipeline tab from these');
    assert.deepEqual(pf.coming(items, '2027-01-20').map((e) => `${e.date} ${e.name}${e.overdue ? ' overdue' : ''}`), ['2027-01-06 D overdue', '2027-01-22 A', '2027-01-22 B']);
  });
});
function serial0(iso) { return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000) + 25569; }

describe('pipeline rows as pieces of memory', () => {
  const pf = require('../api/_lib/pipeline-format.js');
  it('turns a row into plain sentences with its id, name and date', () => {
    const p = pf.piece({ id: 'jobs-3', group: 'jobs', name: 'Birch Labs', role: 'Research', type: 'Research', via: 'Email', status: 'In talks', sent: '2026-12-18', due: '', contact: 'Prof. Lee', next: 'Wait', notes: 'Email linked Skylane', check: '' });
    assert.equal(p.kind, 'pipeline'); assert.equal(p.id, 'jobs-3'); assert.equal(p.title, 'Birch Labs'); assert.equal(p.date, '2026-12-18');
    assert.match(p.text, /Application\. Research\. Research\. applied via Email\. status In talks\. sent 2026-12-18\. contact Prof\. Lee\. next step: Wait\. Email linked Skylane/); assert.doesNotMatch(p.text, /undefined|null/);
  });
});

describe('the pipeline endpoint', () => {
  let mock, site, sheets, jar;
  const get = async () => { const r = await api(site, jar, '/api/projects?pipeline=1'); return { status: r.status, body: await r.json() }; };
  const change = async (body, extra) => { const r = await api(site, jar, '/api/projects', { action: 'pipeline', ...body }, extra); return { status: r.status, body: await r.json() }; };
  const cell = (tab, col, row) => sheets.grids.get(tab)[row - 1][col];
  before(async () => { mock = await startMock(); sheets = await startSheets(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); await sheets.close(); for (const k of ['ADMIN_GOOGLE_API', 'ADMIN_GOOGLE_TOKEN', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'PIPELINE_SHEET_ID']) delete process.env[k]; });
  beforeEach(async () => { require('../api/_lib/pipeline-sheet.js').forget(); sheets.reset(); sheets.env(); jar = (await signIn(site, mock)).jar; });

  it('says what is missing when the sheet is not connected, and changes nothing', async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; delete process.env.PIPELINE_SHEET_ID;
    const g = await get(); assert.equal(g.status, 200); assert.deepEqual(g.body.pipeline.setup, ['GOOGLE_SERVICE_ACCOUNT_JSON', 'PIPELINE_SHEET_ID']);
    assert.equal((await change({ op: 'delete', id: 'jobs-2', was: 'x' })).status, 400); assert.equal(sheets.writes.length, 0); assert.equal(sheets.tokens, 0);
  });
  it('reads the sheet live: every tab, the sheet\'s own follow-up dates, links, the lists and the calendar; the login is checked once and reused', async () => {
    const g = await get(); assert.equal(g.status, 200); const p = g.body.pipeline;
    assert.deepEqual(p.items.map((i) => i.name), ['Acme Robotics (YC S25)', 'Birch Labs', 'Cedar AI (YC W24)', 'Fund One', 'AlphaHack', 'BetaHack', 'GammaHack']);
    const acme = p.items[0]; assert.equal(acme.id, 'jobs-2'); assert.equal(acme.status, 'Sent'); assert.equal(acme.sent, '2026-12-22'); assert.equal(acme.due, '2027-01-05'); assert.equal(acme.contact, 'Dana');
    const a = p.items.find((i) => i.name === 'AlphaHack'); assert.equal(a.link, 'https://apply.alpha.example'); assert.equal(a.starts, '2027-01-22'); assert.equal(a.due, '2027-01-03'); assert.equal(p.items.find((i) => i.name === 'BetaHack').link, 'https://beta.example/'); assert.equal(p.items.find((i) => i.name === 'GammaHack').link, '');
    assert.deepEqual(p.lists.status.slice(0, 3), ['Not started', 'Not confirmed', 'Sent']); assert.ok(p.lists.via.includes('Email')); assert.ok(p.lists.type.includes('Research'));
    assert.deepEqual(p.events.filter((e) => e.date <= '2027-01-05').map((e) => `${e.date} ${e.kind} ${e.name}`), ['2027-01-05 followup Acme Robotics (YC S25)']);
    assert.equal(p.events.filter((e) => e.date === '2027-01-22' && e.kind === 'hackathon').length, 2, 'two hackathons on one day');
    assert.ok(!p.events.some((e) => e.name === 'GammaHack' || e.name === 'Cedar AI (YC W24)'), 'rejected and withdrawn are left out');
    await get(); assert.ok(sheets.tokens <= 1, 'one login, reused'); assert.ok(!JSON.stringify(g.body).includes('PRIVATE KEY'));
  });
  it('shows what changed in the sheet the next time you look, with nothing stored here', async () => {
    sheets.grids.get('Internships and jobs')[2][4] = 'Interview';
    assert.equal((await get()).body.pipeline.items.find((i) => i.name === 'Birch Labs').status, 'Interview');
    assert.equal([...mock.files.drafts.keys()].some((k) => /pipeline/.test(k)), false);
  });
  it('writes only the cells that changed, as plain values, and the sheet\'s formula fills in the follow-up date', async () => {
    const r = await change({ op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { status: 'Sent', notes: '=HYPERLINK("https://evil.example")' } }); assert.equal(r.status, 200);
    assert.deepEqual(sheets.writes.map((w) => w.range).sort(), ["'Internships and jobs'!E3", "'Internships and jobs'!K3"]);
    assert.equal(cell('Internships and jobs', 10, 3), '=HYPERLINK("https://evil.example")', 'typed text is kept as text, never run as a formula');
    const b = r.body.pipeline.items.find((i) => i.name === 'Birch Labs'); assert.equal(b.status, 'Sent'); assert.equal(b.due, '2027-01-01');
    const r2 = await change({ op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { sent: '2026-12-30' } }); assert.equal(r2.body.pipeline.items.find((i) => i.name === 'Birch Labs').due, '2027-01-13'); assert.equal(cell('Internships and jobs', 5, 3), serial('2026-12-30'));
    sheets.writes = []; const same = await change({ op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { sent: '2026-12-30' } }); assert.equal(same.status, 200); assert.equal(sheets.writes.length, 0, 'nothing to write when nothing changed');
  });
  it('adds a row in the first free row of its tab and clears a deleted row\'s cells but not the sheet\'s formulas', async () => {
    const r = await change({ op: 'add', group: 'hackathons', fields: { name: 'DeltaHack', role: 'Delta U', starts: '2027-04-02', ends: '2027-04-03', status: 'Not started', link: 'https://delta.example' } }); assert.equal(r.status, 200);
    const d = r.body.pipeline.items.find((i) => i.name === 'DeltaHack'); assert.equal(d.id, 'hackathons-5'); assert.equal(d.link, 'https://delta.example'); assert.equal(d.starts, '2027-04-02');
    assert.equal(cell('Hackathons', 0, 5), 'DeltaHack'); assert.equal(cell('Hackathons', 2, 5), serial('2027-04-02'));
    const del = await change({ op: 'delete', id: 'jobs-4', was: 'Cedar AI (YC W24)' }); assert.equal(del.status, 200); assert.ok(!del.body.pipeline.items.some((i) => i.name === 'Cedar AI (YC W24)'));
    assert.equal(sheets.writes.some((w) => /!(G|H)4$/.test(w.range)), false, 'Days since sent and Follow up by are never written');
    const again = await change({ op: 'add', group: 'jobs', fields: { name: 'New Co', type: 'Job', status: 'Not started' } }); assert.equal(again.body.pipeline.items.find((i) => i.name === 'New Co').id, 'jobs-4', 'the freed row is reused');
  });
  it('refuses when the row is not the one you were looking at, and refuses bad input, writing nothing', async () => {
    sheets.grids.get('Internships and jobs')[1][0] = 'Someone else'; sheets.writes = [];
    assert.equal((await change({ op: 'update', id: 'jobs-2', was: 'Acme Robotics (YC S25)', fields: { status: 'Offer' } })).status, 409); assert.equal((await change({ op: 'delete', id: 'jobs-2', was: 'Acme Robotics (YC S25)' })).status, 409);
    assert.equal((await change({ op: 'delete', id: 'jobs-99', was: 'x' })).status, 409);
    for (const body of [{ op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { status: 'Maybe' } }, { op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { sent: 'tomorrow' } }, { op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { notes: 'x'.repeat(601) } }, { op: 'update', id: 'jobs-3', was: 'Birch Labs' }, { op: 'update', id: '../x', was: 'x', fields: {} }, { op: 'update', id: 'jobs-1', was: '3', fields: {} }, { op: 'add', group: 'nope', fields: {} }, { op: 'add', group: 'jobs', fields: { name: 'x', status: 'Sent', type: 'Job', sent: '2026-02-30' } }, { op: 'add', group: 'hackathons', fields: { name: 'x', status: 'Sent' } }, { op: 'wipe' }]) { const r = await change(body); assert.ok([400, 409].includes(r.status), JSON.stringify(body)); }
    assert.equal(sheets.writes.length, 0);
  });
  it('says so when the tab is full, when a column is missing, and when Google refuses', async () => {
    const g = sheets.grids.get('Frank and funding'); for (let r = 1; r < 200; r++) g[r] = g[r][0] ? g[r] : ['Filler', '', 'Funding', '', 'Sent'];
    assert.equal((await change({ op: 'add', group: 'funding', fields: { name: 'x', type: 'Funding', status: 'Sent' } })).status, 409);
    sheets.grids.get('Hackathons')[0][4] = 'Outcome'; const bad = await get(); assert.equal(bad.status, 422); assert.match(bad.body.message, /Hackathons/);
    sheets.reset(); sheets.deny = true; const denied = await get(); assert.equal(denied.status, 502); assert.match(denied.body.message, /Share the sheet/);
    sheets.reset(); process.env.PIPELINE_SHEET_ID = 'other'; assert.match((await get()).body.message, /PIPELINE_SHEET_ID/);
    sheets.reset(); sheets.env(); sheets.grids.delete('Lists'); assert.match((await get()).body.message, /renamed/);
  });
  it('needs a signed-in owner and a same-site request', async () => {
    const body = JSON.stringify({ action: 'pipeline', op: 'delete', id: 'jobs-2', was: 'Acme Robotics (YC S25)' });
    assert.equal((await fetch(`${site.url}/api/projects?pipeline=1`)).status, 401);
    assert.equal((await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body })).status, 401);
    assert.equal((await change({ op: 'delete', id: 'jobs-2', was: 'Acme Robotics (YC S25)' }, { origin: 'https://evil.example' })).status, 403); assert.equal(sheets.writes.length, 0);
  });
  it('puts the rows in Search, Ask and the map; without the sheet, or when Google fails, they are simply absent', async () => {
    const find = async (q) => (await (await api(site, jar, `/api/search?q=${encodeURIComponent(q)}`)).json()).results;
    const hit = (await find('drones')).find((r) => r.kind === 'pipeline'); assert.ok(hit, 'found by what the row says'); assert.equal(hit.id, 'jobs-3'); assert.equal(hit.title, 'Birch Labs');
    assert.ok((await find('alphahack')).some((r) => r.kind === 'pipeline' && r.id === 'hackathons-2'), 'a hackathon row');
    const g = await (await api(site, jar, '/api/links')).json(); const node = g.nodes.find((n) => n.kind === 'pipeline' && n.id === 'jobs-3');
    assert.ok(node, 'a node on the map'); assert.equal(node.label, 'Birch Labs');
    require('../api/_lib/pipeline-sheet.js').forget(); sheets.deny = true; assert.equal((await find('drones')).filter((r) => r.kind === 'pipeline').length, 0); assert.equal((await api(site, jar, '/api/links')).status, 200);
    sheets.deny = false; delete process.env.PIPELINE_SHEET_ID; assert.equal((await find('drones')).filter((r) => r.kind === 'pipeline').length, 0);
  });
  it('remembers the rows for Search for half a minute, and a change made in Cortex or an outage never serves stale or broken ones', async () => {
    const find = async (q) => (await (await api(site, jar, `/api/search?q=${encodeURIComponent(q)}`)).json()).results.filter((r) => r.kind === 'pipeline');
    await find('drones'); const reads = sheets.tokens; sheets.grids.get('Internships and jobs')[2][1] = 'Undergrad research, lasers'; await find('drones'); await find('drones');
    assert.equal(sheets.tokens, reads, 'no second look at Google within half a minute'); assert.equal((await find('lasers')).length, 0, 'the remembered rows');
    assert.equal((await change({ op: 'update', id: 'jobs-3', was: 'Birch Labs', fields: { next: 'Call back' } })).status, 200); assert.equal((await find('lasers')).length, 1, 'a change made here forgets them');
  });
});

// The Pipeline screen's groups (admin/pipeline-groups.mjs, a pure module the browser also loads). Fictional companies only.
describe('pipeline groups', () => {
  const T = '2027-01-10', plus = (n) => new Date(Date.parse(`${T}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const job = (o) => ({ id: 'jobs-2', group: 'jobs', name: 'Fernhill Labs', status: 'Sent', due: '', sent: '', ...o });
  const hack = (o) => ({ id: 'hackathons-2', group: 'hackathons', name: 'MapleHack', status: 'Not started', starts: plus(30), ends: plus(31), due: '', sent: '', ...o });
  const g = (it) => groupOf(it, T);
  it('keeps the browser copy of the rules the same as the server\'s', () => { assert.deepEqual(UI_APPLYING, pf.APPLYING); assert.deepEqual(UI_CLOSED, pf.CLOSED); });
  it('follow-up dates: overdue, today and 7 days need you; 8 days and no date wait', () => {
    assert.equal(g(job({ due: plus(-30) })), 'needs'); assert.equal(g(job({ due: plus(-1) })), 'needs'); assert.equal(g(job({ due: T })), 'needs');
    assert.equal(g(job({ due: plus(7) })), 'needs'); assert.equal(g(job({ due: plus(8) })), 'waiting'); assert.equal(g(job({ due: '' })), 'waiting');
  });
  it('each status', () => {
    for (const s of ['Interview', 'Offer', 'In talks']) assert.equal(g(job({ status: s })), 'needs', s);
    for (const s of ['Sent', 'Not confirmed']) assert.equal(g(job({ status: s })), 'waiting', s);
    for (const s of ['Rejected', 'Withdrawn']) { assert.equal(g(job({ status: s })), 'closed', s); assert.equal(g(job({ status: s, due: plus(-3) })), 'closed', `${s} with a late date`); }
  });
  it('Not started needs you only with a due date', () => { assert.equal(g(job({ status: 'Not started' })), 'waiting'); assert.equal(g(job({ status: 'Not started', due: plus(60) })), 'needs'); });
  it('overdue is only for dates in the past, never for due soon, today or closed rows', () => {
    assert.equal(isOverdue(job({ due: plus(-1) }), T), true); assert.equal(isOverdue(job({ due: T }), T), false); assert.equal(isOverdue(job({ due: plus(3) }), T), false);
    assert.equal(isOverdue(job({ status: 'Rejected', due: plus(-9) }), T), false);
  });
  it('a hackathon apply-by date only counts until you have applied', () => {
    assert.equal(g(hack({ due: plus(2) })), 'needs'); assert.equal(g(hack({ due: plus(20) })), 'needs'); // Not started with an apply-by date
    assert.equal(g(hack({ status: 'Not confirmed', due: plus(5) })), 'needs'); assert.equal(g(hack({ status: 'Not confirmed', due: plus(20) })), 'waiting');
    for (const s of ['Applied', 'Accepted']) { const it = hack({ status: s, due: plus(-4) }); assert.equal(g(it), 'waiting', s); assert.equal(isOverdue(it, T), false, `${s} is not overdue`); assert.equal(nextDateOf(it), it.starts); }
    assert.equal(isOverdue(hack({ due: plus(-4) }), T), true);
  });
  it('a hackathon you have not dropped needs you when it starts within 7 days', () => {
    assert.equal(g(hack({ status: 'Applied', starts: T, ends: plus(1) })), 'needs'); assert.equal(g(hack({ status: 'Applied', starts: plus(7), ends: plus(8) })), 'needs');
    assert.equal(g(hack({ status: 'Applied', starts: plus(8), ends: plus(9) })), 'waiting'); assert.equal(g(hack({ status: 'Applied', starts: plus(-1), ends: plus(1) })), 'waiting');
    assert.equal(g(hack({ status: 'Withdrawn', starts: plus(2), ends: plus(3) })), 'closed'); assert.equal(g(hack({ status: 'Rejected', starts: plus(2), ends: plus(3) })), 'closed');
  });
  it('sorts each group by next date, undated last, then by name', () => {
    const r = groupItems([job({ name: 'B', due: plus(5) }), job({ name: 'A', status: 'In talks' }), job({ name: 'C', due: plus(-2) }), job({ name: 'D', due: plus(1) }), job({ name: 'E', due: plus(40) }), job({ name: 'F', status: 'Rejected' }), job({ name: 'G', due: plus(20) })], T);
    assert.deepEqual(r.needs.map((i) => i.name), ['C', 'D', 'B', 'A']); assert.deepEqual(r.waiting.map((i) => i.name), ['G', 'E']); assert.deepEqual(r.closed.map((i) => i.name), ['F']);
  });
  it('uses the closed statuses the server sends', () => { assert.equal(groupOf(job({ status: 'Declined' }), T, ['Declined']), 'closed'); assert.equal(groupOf(job({ status: 'Rejected' }), T, ['Declined']), 'waiting'); });
});
