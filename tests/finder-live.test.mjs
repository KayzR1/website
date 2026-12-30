// Run: node --test --test-timeout=90000 tests/finder-live.test.mjs   (mock GitHub, mock Google, local git repositories; no network, no secrets)
// The Opportunity finder going live: the saved file (storage, merge and race), the weekly run (cap, "not seen before", failures), the notification,
// and what the New screen's server side does: the list, Add (builds the row itself from the saved item), Dismiss, Undo, and Find now.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, startSheets, signIn, api, repoRoot } from './support.mjs';

const require = createRequire(import.meta.url);
const of = require('../api/_lib/opps-format.js'), store = require('../api/_lib/opps-store.js'), pf = require('../api/_lib/push-format.js');
const finder = await import('../scripts/memory/find.mjs');
const notifier = await import('../scripts/memory/notify.mjs');

// made-up companies and years throughout: the real values are private settings of the workflow
const NOW = '2026-12-30T15:00:00Z', nowSec = Date.parse(NOW) / 1000, TODAY = '2026-12-30';
const idOf = (n) => `opp-${n.toString(16).padStart(8, '0')}`;
const item = (n, o = {}) => store.cleanItem({ id: idOf(n), kind: 'internship', name: `Quill Labs ${n}`, role: 'Simulation Intern', place: 'Remote in the US', posted: '2026-12-28', link: `https://jobs.quill${n}.example/apply`, reason: 'Builds simulators.', project: '', deadline: '2027-02-15', standing: 'open to 2031 grads', listed: TODAY, ...o });
const hackItem = (n, o = {}) => item(n, { kind: 'hackathon', name: `Harbor Hacks ${n}`, role: '', place: 'Raleigh, NC', starts: '2027-01-16', ends: '2027-01-17', posted: '', deadline: '', standing: '', reason: 'Next up on MLH, Raleigh, NC.', ...o });
const stateOf = (items, record, extra = {}) => ({ items, record: Object.fromEntries(items.map((i) => [i.id, { s: 'seen', d: TODAY }])), run: null, notify: null, ...extra, ...(record ? { record } : {}) });
const sim = (o = {}) => ({ source: 'Simplify', category: 'Software', company_name: 'Meridian Aero', id: 'x', title: 'Software Intern', active: true, terms: ['Summer 2027'], date_posted: nowSec - 2 * 86400, url: 'https://jobs.meridian.example/1', locations: ['Remote in USA'], degrees: ["Bachelor's"], is_visible: true, ...o });
const mlhEvent = (name, s, e, link) => `<a class="${'c '.repeat(200)}" itemScope="" itemType="https://schema.org/Event"><meta itemProp="url" content="${link}"/><meta itemProp="startDate" content="${s}T00:00:00Z"/><meta itemProp="endDate" content="${e}T00:00:00Z"/><meta itemProp="addressCountry" content="US"/><meta itemProp="eventAttendanceMode" content="https://schema.org/OfflineEventAttendanceMode"/><meta itemProp="addressLocality" content="Raleigh"/><meta itemProp="addressRegion" content="NC"/><h4>${name}</h4></a>`;
const mlhPage = (events) => `<html><body>${events.map((e) => mlhEvent(...e)).join('')}</body></html>`;

describe('storage: the saved file', () => {
  it('round-trips, and a missing file is an empty list', () => {
    assert.deepEqual(store.parse(null), store.empty());
    const s = stateOf([item(1), hackItem(2)], null, { run: { at: NOW, kind: 'scheduled', added: 2, problem: '' }, notify: { key: 'opps:2026-12-30', date: TODAY, count: 2 } });
    assert.deepEqual(store.parse(store.serialize(s)), s);
  });
  it('refuses a damaged file instead of guessing (so nothing is overwritten)', () => {
    for (const bad of ['{', '[]', '{"items":{}}', JSON.stringify({ items: [{ id: 'nope' }], record: {} }), JSON.stringify({ items: [{ ...item(1), link: 'http://insecure.example/x' }], record: {} }), JSON.stringify({ items: [], record: { [idOf(1)]: { s: 'maybe', d: TODAY } } }),
      JSON.stringify({ items: [{ ...item(1), kind: 'hackathon', starts: '' }], record: {} }), JSON.stringify({ items: [], record: {}, notify: { key: 'x', date: TODAY, count: 1 } })]) assert.throws(() => store.parse(bad), store.OppsError);
  });
  it('cleans what it stores: markup, controls and long text never reach the page', () => {
    const it = store.cleanItem({ ...item(1), name: 'A<script>x</script>\u0007B', reason: 'r'.repeat(500), deadline: 'soon', standing: 'open to everyone <b>' });
    assert.doesNotMatch(it.name, /[<>\u0007]/); assert.equal(it.reason.length, 140); assert.equal(it.deadline, ''); assert.equal(it.standing, '');
  });
});

describe('storage: merging a run into the file as it is now', () => {
  const run = (items, o = {}) => ({ at: NOW, kind: 'scheduled', problem: '', items, ...o });
  it('records every new listing as seen and puts it first; a scheduled run that found something sets the notification', () => {
    const cur = stateOf([item(1)]), next = store.merge(cur, run([item(2), hackItem(3)]), TODAY);
    assert.deepEqual(next.items.map((i) => i.id), [idOf(2), idOf(3), idOf(1)]); assert.deepEqual(next.record[idOf(2)], { s: 'seen', d: TODAY });
    assert.deepEqual(next.notify, { key: 'opps:2026-12-30', date: TODAY, count: 2 }); assert.equal(next.run.added, 2);
  });
  it('"not seen before": a listing that is waiting, added or dismissed is never listed again', () => {
    const cur = stateOf([item(1), item(2), item(3)], { [idOf(1)]: { s: 'seen', d: TODAY }, [idOf(2)]: { s: 'added', d: TODAY, row: 'jobs-5' }, [idOf(3)]: { s: 'dismissed', d: TODAY }, [idOf(9)]: { s: 'dismissed', d: '2026-01-01' } });
    const next = store.merge(cur, run([item(1), item(2), item(3), item(9), item(4)]), TODAY);
    assert.equal(next.run.added, 1); assert.deepEqual(store.undecided(next).map((i) => i.id), [idOf(4), idOf(1)]); assert.equal(next.record[idOf(9)].s, 'dismissed', 'the record is permanent');
    assert.deepEqual(next.items.map((i) => i.id), [idOf(4), idOf(1)], 'what you acted on leaves the list at the next run, but stays in the record');
  });
  it('the race: a dismissal made while the run was going is kept, and the dismissed listing is not counted as new', () => {
    const before = stateOf([item(1), item(2)]), result = run([item(5), item(6)]);
    const meanwhile = store.mark(before, idOf(2), 'dismissed', TODAY), next = store.merge(meanwhile, result, TODAY);
    assert.equal(next.record[idOf(2)].s, 'dismissed'); assert.deepEqual(store.undecided(next).map((i) => i.id), [idOf(5), idOf(6), idOf(1)]);
    const same = store.merge(store.mark(stateOf([item(1)]), idOf(1), 'dismissed', TODAY), run([item(1), item(7)]), TODAY); assert.equal(same.run.added, 1, 'the one you dismissed during the run is not new');
  });
  it('a failed run keeps the old list and only writes one line about it; the waiting notification stays', () => {
    const cur = stateOf([item(1)], null, { notify: { key: 'opps:2026-12-28', date: '2026-12-28', count: 3 } });
    const next = store.merge(cur, run([], { kind: 'manual', problem: 'MLH could not be read.' }), TODAY);
    assert.deepEqual(next.items, cur.items); assert.deepEqual(next.record, cur.record); assert.deepEqual(next.notify, cur.notify); assert.equal(next.run.problem, 'MLH could not be read.'); assert.equal(next.run.kind, 'manual');
  });
  it('a run by hand never notifies and never takes back a waiting notification; a scheduled run with nothing new clears it', () => {
    const waiting = { key: 'opps:2026-12-28', date: '2026-12-28', count: 3 }, cur = stateOf([item(1)], null, { notify: waiting });
    assert.deepEqual(store.merge(cur, run([item(2)], { kind: 'manual' }), TODAY).notify, waiting);
    assert.equal(store.merge(stateOf([]), run([item(2)], { kind: 'manual' }), TODAY).notify, null);
    assert.equal(store.merge(cur, run([item(1)]), TODAY).notify, null);
  });
  it('hackathons that are over and old internships leave the list; the file stays bounded', () => {
    const cur = stateOf([hackItem(1, { ends: '2026-12-29', starts: '2026-12-28' }), hackItem(2), item(3, { posted: '2026-10-01' }), item(4)]);
    assert.deepEqual(store.merge(cur, run([]), TODAY).items.map((i) => i.id), [idOf(2), idOf(4)]);
    const many = Array.from({ length: 70 }, (_, i) => item(i + 10)); assert.equal(store.merge(stateOf([]), run(many), TODAY).items.length, store.LIMITS.items);
  });
  it('Dismiss, Add and Undo change only the record, and only for an item that is on the list', () => {
    const cur = stateOf([item(1)]);
    assert.equal(store.mark(cur, idOf(8), 'dismissed', TODAY), null); assert.equal(store.mark(cur, idOf(1), 'dismissed', TODAY).record[idOf(1)].s, 'dismissed');
    const added = store.mark(cur, idOf(1), 'added', TODAY, 'jobs-7'); assert.deepEqual(added.record[idOf(1)], { s: 'added', d: TODAY, row: 'jobs-7' }); assert.equal(store.mark(added, idOf(1), 'seen', TODAY).record[idOf(1)].row, undefined);
    assert.deepEqual(store.view(store.mark(cur, idOf(1), 'dismissed', TODAY)).items, []);
  });
  it('the page sees only fixed fields and checked words', () => {
    const v = store.view(stateOf([item(1), item(2, { deadline: '', standing: 'not stated' }), hackItem(3)]));
    assert.equal(v.count, 3); assert.ok(v.items.every((i) => !('listed' in i) && !('project' in i)));
    assert.deepEqual(v.items.map((i) => [i.deadline, i.standing]), [['2027-02-15', 'open to 2031 grads'], ['check', null], [null, null]]);
  });
});

describe('the Add row', () => {
  const lists = { status: ['Not started'], type: ['Job', 'Internship'], via: [], next: [] };
  it('an internship becomes a Not started row on the jobs tab with the reason, deadline and link in Notes', () => {
    const r = store.rowFor(item(1), lists, { name: 0, role: 1, status: 2 });
    assert.equal(r.group, 'jobs'); assert.deepEqual({ ...r.fields, notes: undefined }, { name: 'Quill Labs 1', role: 'Simulation Intern', type: 'Internship', status: 'Not started', next: 'Decide whether to go ahead', notes: undefined });
    assert.equal(r.fields.notes, 'Builds simulators.\nApply by: 2027-02-15\nLink: https://jobs.quill1.example/apply');
    assert.doesNotMatch(store.rowFor(item(1, { deadline: '' }), lists, {}).fields.notes, /Apply by/);
    assert.ok(store.rowFor(item(1, { link: `https://jobs.example/${'x'.repeat(270)}` }), lists, {}).fields.notes.length <= 600);
  });
  it('a hackathon becomes a row on the hackathons tab with its dates and link; without a Link column the link goes in Notes', () => {
    const r = store.rowFor(hackItem(2), lists, { link: 14 });
    assert.equal(r.group, 'hackathons'); assert.deepEqual(r.fields, { name: 'Harbor Hacks 2', role: 'Raleigh, NC', starts: '2027-01-16', ends: '2027-01-17', status: 'Not started', next: 'Decide whether to go ahead', link: 'https://jobs.quill2.example/apply', notes: 'Next up on MLH, Raleigh, NC.' });
    assert.match(store.rowFor(hackItem(2), lists, {}).fields.notes, /\nLink: https:\/\/jobs\.quill2\.example\/apply$/);
  });
  it('says so when the sheet has no Internship type', () => { assert.throws(() => store.rowFor(item(1), { ...lists, type: ['Job'] }, {}), /no "Internship"/); });
  it('finds the same company or hackathon already in the sheet, however it is spelled', () => {
    const rows = [{ id: 'jobs-2', group: 'jobs', name: 'Quill Labs 1 (YC S25)' }, { id: 'hackathons-2', group: 'hackathons', name: 'Harbor Hacks 2 2027', starts: '2027-01-16' }];
    assert.equal(store.inSheet(item(1), rows).id, 'jobs-2'); assert.equal(store.inSheet(hackItem(2), rows).id, 'hackathons-2'); assert.equal(store.inSheet(item(3), rows), undefined); assert.equal(store.inSheet(hackItem(2, { starts: '2028-01-16', ends: '2028-01-17' }), rows), undefined);
  });
});

describe('the weekly run', () => {
  let mem; const saved = {};
  const env = (o) => { for (const [k, v] of Object.entries(o)) { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  beforeEach(() => { mem = fs.mkdtempSync(path.join(os.tmpdir(), 'find-')); env({ MEMORY_DIR: mem, FINDER_GRAD_YEAR: '2031', FINDER_PAUSE_MS: '0', NOW, FINDER_SCHEDULED: 'true', RESULT_FILE: path.join(mem, '..', `result-${path.basename(mem)}.json`), FINDER_INTERESTS: 'a made-up interests line about boats' }); });
  const file = () => store.parse(fs.readFileSync(path.join(mem, 'opportunities.json'), 'utf8'));
  const feed = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => sim({ company_name: `Quill Labs ${i}`, title: 'Simulation Intern', url: `https://jobs.quill${i}.example/apply` })));
  const hacks = (n) => mlhPage(Array.from({ length: n }, (_, i) => [`Harbor Hacks ${i}`, `2027-01-${String(10 + i).padStart(2, '0')}`, `2027-01-${String(11 + i).padStart(2, '0')}`, `https://harbor${i}.example/`]));
  const page_ = (t) => ({ status: 200, html: `<p>${t} ${'Plenty of text so the page is long enough to read. '.repeat(8)}</p>` });
  const deps = (o = {}) => { const d = { prompts: [], lines: [] }; d.deps = {
    now: new Date(NOW), out: (s) => d.lines.push(s), projects: () => [{ name: 'Skylane', about: 'Drone traffic simulator for 300 drones.' }], names: async () => ({ jobs: [], hackathons: [] }),
    get: async (u) => (/mlh|MLH/.test(u) ? (o.hacks ?? hacks(5)) : (o.feed ?? feed(9))), fetchP: async () => page_('Apply by 2027-02-15 at the latest. Open to all students.'),
    gemini: async (prompt, schema, what) => { d.prompts.push(prompt); if (what === 'ranking') { const k = (prompt.match(/^\[\d+\] INTERNSHIP/gm) || []).length; return { picks: Array.from({ length: k }, (_, i) => ({ n: i + 1, project: '', reason: 'A simulation role.' })) }; } return { pages: [] }; },
    ...o.deps }; return d; };

  it('saves at most 6 internships and 3 hackathons a run (the soonest ones), with no personal text in the prompt but the interests line', async () => {
    const d = deps(); const { state } = await finder.live(d.deps);
    assert.equal(state.items.filter((i) => i.kind === 'internship').length, 6); assert.deepEqual(state.items.filter((i) => i.kind === 'hackathon').map((i) => i.name), ['Harbor Hacks 0', 'Harbor Hacks 1', 'Harbor Hacks 2']);
    assert.equal(file().run.added, 9); assert.deepEqual(file().notify, { key: 'opps:2026-12-30', date: TODAY, count: 9 });
    assert.match(d.prompts[0], /a made-up interests line about boats/); assert.ok(d.prompts.every((p) => !/contact|PIPELINE|follow up|log entr/i.test(p)));
    assert.ok(state.items.every((i) => i.reason && i.link.startsWith('https://')), 'every item has a reason and a link');
  });
  it('"not seen before": the next run lists only what the record has not seen, and does not even send the seen ones to Gemini', async () => {
    await finder.live(deps().deps); const first = file();
    fs.writeFileSync(path.join(mem, 'opportunities.json'), store.serialize(store.mark(store.mark(first, first.items[0].id, 'dismissed', TODAY), first.items[1].id, 'added', TODAY, 'jobs-4')));
    const d = deps(); await finder.live(d.deps); const second = file();
    assert.equal(d.prompts[0].match(/^\[\d+\] INTERNSHIP/gm).length, 3, 'only the 3 internships never listed before are ranked'); assert.match(d.lines.join('\n'), /suggested before .*:?/);
    assert.equal(second.run.added, 3 + 2, '3 internships and the 2 hackathons left in the window'); assert.equal(second.record[first.items[0].id].s, 'dismissed'); assert.equal(second.record[first.items[1].id].s, 'added');
    const again = deps(); await finder.live(again.deps); assert.equal(file().run.added, 0, 'a third run finds nothing new'); assert.equal(file().notify, null, 'and so does not notify');
  });
  it('a source that cannot be read keeps the old list and names the failure', async () => {
    await finder.live(deps().deps); const before = fs.readFileSync(path.join(mem, 'opportunities.json'), 'utf8'), old = file();
    const d = deps({ deps: { get: async (u) => { if (/mlh|MLH/.test(u)) throw new Error('down'); return feed(9); } } }); const { result } = await finder.live(d.deps);
    assert.equal(result.problem, 'MLH could not be read.'); const now = file(); assert.deepEqual(now.items, old.items); assert.deepEqual(now.record, old.record); assert.equal(now.run.problem, 'MLH could not be read.'); assert.equal(now.run.added, 0);
    assert.notEqual(fs.readFileSync(path.join(mem, 'opportunities.json'), 'utf8'), before, 'only the last-run line changed'); assert.deepEqual(now.notify, old.notify);
  });
  it('Gemini failing to rank still gives a list, picked by the words in the interests line and said to be so', async () => {
    env({ FINDER_INTERESTS: 'Simulation and software.' });
    const r = await finder.live(deps({ deps: { gemini: async () => { throw new Error('no answer'); } }, feed: feed(12) }).deps);
    assert.equal(r.result.problem, ''); const its = file().items.filter((i) => i.kind === 'internship'); assert.ok(its.length > 0 && its.length <= 6);
    assert.ok(its.every((i) => i.unranked === true && /simulation/i.test(i.reason)));
  });
  it('listings kept without a ranking are offered to Gemini again; a ranked one takes its place without counting as new, and a dismissed one stays gone', async () => {
    env({ FINDER_INTERESTS: 'Simulation and software.' });
    const down = async () => { throw new Error('no answer'); };
    await finder.live(deps({ deps: { gemini: down }, feed: feed(12) }).deps); const first = file(), raw = first.items.filter((i) => i.unranked);
    const gone = raw[0].id; fs.writeFileSync(path.join(mem, 'opportunities.json'), store.serialize(store.mark(first, gone, 'dismissed', TODAY)));
    await finder.live(deps({ deps: { gemini: down }, feed: feed(12) }).deps); const second = file(); // still down: the next ones are added, the first ones are kept
    assert.ok(second.items.filter((i) => i.unranked).length > raw.length - 1); assert.ok(!store.undecided(second).some((i) => i.id === gone));
    const waiting = store.waitingForRank(second); await finder.live(deps({ feed: feed(12) }).deps); const third = file();
    const now = third.items.filter((i) => waiting.has(i.id) && !i.unranked); assert.ok(now.length > 0, 'some were ranked this time'); assert.ok(now.every((i) => third.record[i.id].s === 'seen'));
    assert.equal(new Set(third.items.map((i) => i.id)).size, third.items.length, 'nothing is listed twice'); assert.equal(third.run.added, third.items.filter((i) => !second.record[i.id]).length); assert.equal(third.record[gone].s, 'dismissed');
  });
  it('the keyword picker: topics from the interests line score role over category; nothing matching gives nothing; capped at the wanted number', () => {
    const of = require('../api/_lib/opps-format.js'), mk = (role, category, posted = 1) => ({ name: 'Co', role, category, posted, places: [] });
    const list = [mk('Marketing Intern', 'Other'), mk('Drone Flight Software Intern', 'Software'), mk('Machine Learning Intern', 'AI/ML/Data'), mk('Sales Intern', 'Other')];
    const r = of.fallbackPicks(list, { internships: 2 }, 'Software, machine learning, simulation, drones.');
    assert.equal(r.length, 2); assert.ok(r.every((x) => x.item.role !== 'Marketing Intern' && x.item.role !== 'Sales Intern')); assert.ok(r.every((x) => x.reason.length <= 140 && x.project === ''));
    assert.deepEqual(of.fallbackPicks([mk('Marketing Intern', 'Other')], { internships: 3 }, 'drones'), []);
  });
  it('Gemini failing to rank, and the Pipeline being unreadable, also keep the old list', async () => {
    await finder.live(deps().deps); const old = file();
    let r;
    r = await finder.live(deps({ deps: { names: async () => { throw new Error('sheet down'); } } }).deps); assert.equal(r.result.problem, 'The Pipeline could not be read (sheet down).');
    assert.deepEqual(file().items, old.items); assert.deepEqual(file().record, old.record);
  });
  it('failing to read the pages never blocks saving: the deadline and class year stay unknown and the app says "check the listing"', async () => {
    const { state } = await finder.live(deps({ deps: { gemini: async (p, s, what) => { if (what === 'ranking') return { picks: [{ n: 1, project: '', reason: 'A simulation role.' }] }; throw new Error('rate limited'); } } }).deps);
    const it = state.items.find((i) => i.kind === 'internship'); assert.deepEqual([it.deadline, it.standing], ['', '']); assert.equal(store.view(state).items.find((i) => i.id === it.id).deadline, 'check');
  });
  it('the weekly run notifies; a run by hand (Find now) and a week with nothing new do not', async () => {
    env({ FINDER_SCHEDULED: 'false' }); await finder.live(deps().deps); assert.equal(file().notify, null, 'by hand: no notification');
    env({ FINDER_SCHEDULED: 'true' }); fs.rmSync(path.join(mem, 'opportunities.json')); await finder.live(deps().deps); assert.equal(file().notify.count, 9);
    await finder.live(deps().deps); assert.equal(file().notify.count, 5, 'the rest of the feed comes the week after');
    await finder.live(deps().deps); assert.equal(file().notify, null, 'nothing new: none');
  });
  it('the dry run still writes nothing here, and --apply puts a saved result on the newest file', async () => {
    await finder.run({ ...deps().deps }); assert.equal(fs.existsSync(path.join(mem, 'opportunities.json')), false);
    await finder.live(deps().deps); const saved_ = JSON.parse(fs.readFileSync(process.env.RESULT_FILE, 'utf8')); fs.rmSync(path.join(mem, 'opportunities.json'));
    execFileSync('node', ['scripts/memory/find.mjs', '--apply', process.env.RESULT_FILE], { cwd: repoRoot, env: { ...process.env, NOW } }); assert.equal(file().items.length, saved_.items.length);
  });

  describe('notifying', () => {
    const phone = () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: require('node:crypto').randomBytes(65).toString('base64url'), auth: require('node:crypto').randomBytes(16).toString('base64url') } });
    it('due() offers one message that opens the New screen, only for a notification the weekly run set, and not when it is old', async () => {
      const n = { key: 'opps:2026-12-30', date: TODAY, count: 4 }, base = { today: TODAY, hour: 10, items: [], entries: [], candidates: [] };
      assert.deepEqual(await notifier.due({ ...base, opps: stateOf([], null, { notify: n }) }), [{ key: 'opps:2026-12-30', title: 'New', go: 'new', body: '4 new opportunities' }]);
      assert.equal((await notifier.due({ ...base, opps: stateOf([], null, { notify: { ...n, count: 1 } }) }))[0].body, '1 new opportunity');
      assert.deepEqual(await notifier.due({ ...base, opps: stateOf([]) }), []); assert.deepEqual(await notifier.due(base), []);
      assert.deepEqual(await notifier.due({ ...base, today: '2027-01-02', opps: stateOf([], null, { notify: n }) }), [], 'three days later it is stale');
    });
    it('a run plans it once, records it, and plans nothing the second time; the dry run never sets it', async () => {
      env({ PLAN_FILE: path.join(mem, 'plan.json'), NOW: '2026-12-30T15:00:00Z', GOOGLE_SERVICE_ACCOUNT_JSON: undefined, PIPELINE_SHEET_ID: undefined });
      fs.writeFileSync(path.join(mem, 'push.json'), pf.serialize([phone()]));
      await finder.run({ ...deps().deps }); await notifier.plan(); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mem, 'plan.json'), 'utf8')), [], 'a dry run left nothing to send');
      await finder.live(deps().deps); await notifier.plan(); const msgs = JSON.parse(fs.readFileSync(path.join(mem, 'plan.json'), 'utf8')); assert.deepEqual(msgs.map((m) => [m.go, m.body]), [['new', '9 new opportunities']]);
      await notifier.plan(); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mem, 'plan.json'), 'utf8')), []);
    });
  });
});

describe('the push race: you dismiss one while the weekly job runs', () => {
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  const ident = (cwd, name) => { git(cwd, 'config', 'user.name', name); git(cwd, 'config', 'user.email', `${name}@example.com`); };
  it('the push is rejected, the result is put on the newest file, and the dismissal survives', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'race-')), remote = path.join(base, 'remote.git'), runner = path.join(base, 'runner'), admin = path.join(base, 'admin');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote); git(base, 'clone', '-q', remote, runner); ident(runner, 'runner'); fs.mkdirSync(path.join(runner, 'memory'));
    fs.writeFileSync(path.join(runner, 'memory', 'opportunities.json'), store.serialize(stateOf([item(1), item(2)]))); git(runner, 'add', '-A'); git(runner, 'commit', '-q', '-m', 'start'); git(runner, 'push', '-q', '-u', 'origin', 'main');
    git(base, 'clone', '-q', remote, admin); ident(admin, 'admin');
    // the weekly run has finished its work (and prepared its file), but you dismiss item 2 on the page before it pushes
    const resultFile = path.join(base, 'result.json'), result = { at: NOW, kind: 'scheduled', problem: '', items: [item(5), item(6)] };
    fs.writeFileSync(resultFile, JSON.stringify(result)); const env = { ...process.env, NOW, MEMORY_DIR: path.join(runner, 'memory') };
    execFileSync('node', ['scripts/memory/find.mjs', '--apply', resultFile], { cwd: repoRoot, env });
    const dismissed = store.mark(store.parse(fs.readFileSync(path.join(admin, 'memory', 'opportunities.json'), 'utf8')), idOf(2), 'dismissed', TODAY); fs.writeFileSync(path.join(admin, 'memory', 'opportunities.json'), store.serialize(dismissed));
    git(admin, 'commit', '-qam', 'Opportunity dismissed'); git(admin, 'push', '-q', 'origin', 'main');
    const out = execFileSync('bash', [path.join(repoRoot, 'scripts/memory/commit-and-push.sh')], { cwd: runner, encoding: 'utf8', env: { ...env, CODE: repoRoot, FIND_RESULT: resultFile } });
    assert.match(out, /Push rejected/); assert.match(out, /Pushed\./);
    const check = path.join(base, 'check'); git(base, 'clone', '-q', remote, check); const final = store.parse(fs.readFileSync(path.join(check, 'memory', 'opportunities.json'), 'utf8'));
    assert.equal(final.record[idOf(2)].s, 'dismissed', 'your dismissal is kept'); assert.deepEqual(store.undecided(final).map((i) => i.id), [idOf(5), idOf(6), idOf(1)]); assert.equal(final.run.added, 2);
    assert.deepEqual(git(check, 'log', '--format=%s').split('\n'), ['Update memory', 'Opportunity dismissed', 'start'], 'one straight line, nothing forced');
  });
});

describe('the New screen\'s server side', () => {
  let mock, site, sheets, jar;
  const FILE = 'memory/opportunities.json', GET = async (p) => { const r = await api(site, jar, p); return { status: r.status, body: await r.json() }; };
  const post = async (body, extra) => { const r = await api(site, jar, '/api/projects', { action: 'opps', ...body }, extra); return { status: r.status, body: await r.json() }; };
  const put = (s) => mock.put('drafts', FILE, store.serialize(s)), saved = () => store.parse(mock.files.drafts.get(FILE));
  const jobs = () => sheets.grids.get('Internships and jobs'), hackRows = () => sheets.grids.get('Hackathons');
  const writes = () => sheets.writes.length;
  before(async () => { mock = await startMock(); sheets = await startSheets(); site = await startSite(mock, { buildDelayMs: 10 }); });
  after(async () => { await site.close(); await mock.close(); await sheets.close(); for (const k of ['ADMIN_GOOGLE_API', 'ADMIN_GOOGLE_TOKEN', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'PIPELINE_SHEET_ID', 'GOOGLE_CALENDAR_ID', 'ADMIN_CALENDAR_API']) delete process.env[k]; });
  beforeEach(async () => {
    require('../api/_lib/pipeline-sheet.js').forget(); sheets.reset(); sheets.env(); mock.files.drafts.clear(); mock.runs.length = 0; mock.dispatches.length = 0; mock.log.length = 0; jar = (await signIn(site, mock)).jar;
    put(stateOf([item(1), item(2, { deadline: '', standing: '' }), hackItem(3)]));
  });

  it('the list: only what is new, with fixed fields; nothing when there is no file', async () => {
    const r = await GET('/api/projects?opps=1'); assert.equal(r.status, 200); assert.equal(r.body.opps.count, 3);
    assert.deepEqual(r.body.opps.items.map((i) => [i.name, i.deadline, i.standing]), [['Quill Labs 1', '2027-02-15', 'open to 2031 grads'], ['Quill Labs 2', 'check', null], ['Harbor Hacks 3', null, null]]);
    mock.files.drafts.clear(); assert.deepEqual((await GET('/api/projects?opps=1')).body.opps, { count: 0, items: [], run: null });
    mock.put('drafts', FILE, '{ broken'); const bad = await GET('/api/projects?opps=1'); assert.equal(bad.status, 422); assert.match(bad.body.message, /Fix memory\/opportunities\.json/);
  });
  it('needs a signed-in owner and the right Origin; checks the id; never writes the sheet for a made-up id', async () => {
    assert.equal((await fetch(`${site.url}/api/projects?opps=1`)).status, 401);
    const anon = await fetch(`${site.url}/api/projects`, { method: 'POST', headers: { origin: site.origin, 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ action: 'opps', op: 'add', id: idOf(1) }) }); assert.equal(anon.status, 401);
    for (const [extra, status] of [[{ origin: 'https://evil.example' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'x-admin': '' }, 403]]) assert.equal((await post({ op: 'add', id: idOf(1) }, extra)).status, status);
    for (const id of [undefined, 7, 'opp-xyz', 'opp-0000000z', '../../x', `${idOf(1)}\n`, 'opp-'.padEnd(500, '1')]) assert.equal((await post({ op: 'add', id })).status, 400, String(id));
    assert.equal((await post({ op: 'delete', id: idOf(1) })).status, 400); assert.equal((await post({ op: 'add', id: idOf(77) })).status, 404, 'a well-formed id that is not on the list');
    assert.equal(writes(), 0); assert.equal(saved().record[idOf(1)].s, 'seen');
  });
  it('Add builds the row from the saved item, whatever else the request says, checks it, writes the sheet, then marks it added', async () => {
    const r = await post({ op: 'add', id: idOf(1), name: 'Evil Corp', fields: { name: 'Evil Corp', status: 'Offer' }, group: 'funding', notes: 'x' });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { count: 2 });
    const row = jobs().find((x) => x[0] === 'Quill Labs 1'); assert.ok(row, 'the row is on the jobs tab'); assert.ok(!jobs().some((x) => x[0] === 'Evil Corp'));
    assert.deepEqual([row[1], row[2], row[4], row[9]], ['Simulation Intern', 'Internship', 'Not started', 'Decide whether to go ahead']);
    assert.equal(row[10], 'Builds simulators.\nApply by: 2027-02-15\nLink: https://jobs.quill1.example/apply');
    const rec = saved().record[idOf(1)]; assert.equal(rec.s, 'added'); assert.match(rec.row, /^jobs-\d+$/); assert.equal(jobs()[Number(rec.row.split('-')[1]) - 1][0], 'Quill Labs 1');
    const order = mock.log.filter((l) => l.method === 'PUT' && l.path === FILE); assert.equal(order.length, 1);
  });
  it('Add for a hackathon uses the hackathons tab, with its dates, link and the reason in Notes', async () => {
    assert.equal((await post({ op: 'add', id: idOf(3) })).status, 200);
    const row = hackRows().find((x) => x[0] === 'Harbor Hacks 3'); assert.ok(row); const head = hackRows()[0], col = (h) => head.indexOf(h);
    assert.deepEqual([row[col('Host and location')], row[col('Status')], row[col('Next step')], row[col('Notes')], row[col('Link')]], ['Raleigh, NC', 'Not started', 'Decide whether to go ahead', 'Next up on MLH, Raleigh, NC.', 'https://jobs.quill3.example/apply']);
    assert.equal(row[col('Starts')], Math.round(Date.parse('2027-01-16T00:00:00Z') / 86400000) + 25569);
  });
  it('a second Add, or an Add for something already in the Pipeline, adds no second row', async () => {
    await post({ op: 'add', id: idOf(1) }); const n = jobs().filter((x) => x[0] === 'Quill Labs 1').length; assert.equal((await post({ op: 'add', id: idOf(1) })).status, 200); assert.equal(jobs().filter((x) => x[0] === 'Quill Labs 1').length, n);
    put(stateOf([item(4, { name: 'Acme Robotics' })])); const before = writes(); assert.equal((await post({ op: 'add', id: idOf(4) })).status, 200);
    assert.equal(writes(), before, 'Acme Robotics (YC S25) is already there'); assert.equal(saved().record[idOf(4)].s, 'added');
  });
  it('if the sheet refuses the row, nothing is marked added', async () => {
    put(stateOf([item(5)])); for (const row of sheets.grids.get('Lists')) if (row[1] === 'Internship') row[1] = 'Other'; // the Type list has no "Internship" any more
    const r = await post({ op: 'add', id: idOf(5) }); assert.equal(r.status, 400); assert.match(JSON.stringify(r.body), /Internship/); assert.equal(saved().record[idOf(5)].s, 'seen');
  });
  it('Dismiss and Undo: back and forth, and a dismissed one is not on the list', async () => {
    assert.deepEqual((await post({ op: 'dismiss', id: idOf(2) })).body, { count: 2 }); assert.equal(saved().record[idOf(2)].s, 'dismissed');
    assert.deepEqual((await GET('/api/projects?opps=1')).body.opps.items.map((i) => i.name), ['Quill Labs 1', 'Harbor Hacks 3']);
    assert.equal((await post({ op: 'dismiss', id: idOf(2) })).status, 200, 'twice is fine');
    assert.deepEqual((await post({ op: 'undo', id: idOf(2) })).body, { count: 3 }); assert.equal(saved().record[idOf(2)].s, 'seen');
    assert.equal((await post({ op: 'dismiss', id: idOf(2) })).status, 200); assert.equal((await post({ op: 'add', id: idOf(2) })).status, 409, 'undo the dismissal first'); assert.equal(writes(), 0);
  });
  it('Undo after Add takes the row back out, but only while it is still the untouched Not started row', async () => {
    await post({ op: 'add', id: idOf(1) }); const rec = saved().record[idOf(1)]; const at = Number(rec.row.split('-')[1]) - 1;
    assert.equal((await post({ op: 'dismiss', id: idOf(1) })).status, 409, 'added already'); assert.equal((await post({ op: 'undo', id: idOf(1) })).status, 200);
    assert.equal(jobs()[at][0], '', 'the row is empty again'); assert.equal(saved().record[idOf(1)].s, 'seen'); assert.equal(store.view(saved()).count, 3);
    await post({ op: 'add', id: idOf(1) }); const row2 = Number(saved().record[idOf(1)].row.split('-')[1]) - 1; jobs()[row2][4] = 'Sent'; // you moved on in the sheet
    const r = await post({ op: 'undo', id: idOf(1) }); assert.equal(r.status, 409); assert.equal(jobs()[row2][0], 'Quill Labs 1', 'your row is untouched'); assert.equal(saved().record[idOf(1)].s, 'added');
  });
  it('a dismissal that lands between our read and our write is read again, not lost', async () => {
    let once = true; mock.beforeWrite = (key, p) => { if (once && key === 'drafts' && p === FILE) { once = false; mock.put('drafts', FILE, store.serialize(store.mark(saved(), idOf(1), 'dismissed', TODAY))); } };
    try { assert.equal((await post({ op: 'dismiss', id: idOf(2) })).status, 200); } finally { mock.beforeWrite = null; }
    assert.deepEqual([saved().record[idOf(1)].s, saved().record[idOf(2)].s], ['dismissed', 'dismissed']);
  });
  it('Find now starts finder.yml on main with no inputs, and refuses a second run while one is going', async () => {
    const FIND = 'KayzR1/website-drafts/find.yml', start = async (b = {}, extra) => { const r = await api(site, jar, '/api/sync', { action: 'find', ...b }, extra); return { status: r.status, body: await r.json() }; };
    const r = await start({ workflow: 'evil.yml', inputs: { x: 1 } }); assert.equal(r.status, 200); assert.deepEqual(mock.dispatches, [FIND]);
    for (const status of ['queued', 'in_progress']) { mock.runs.at(-1).status = status; const again = await start(); assert.equal(again.status, 409); assert.equal(again.body.error, 'already_running'); assert.match(JSON.stringify(again.body), /A search is already running/); }
    assert.deepEqual(mock.dispatches, [FIND], 'no second run was started'); mock.runs.at(-1).status = 'completed'; mock.runs.at(-1).conclusion = 'success'; assert.equal((await start()).status, 200); assert.equal(mock.dispatches.length, 2);
    assert.equal((await start({}, { origin: 'https://evil.example' })).status, 403);
  });
  it('Today\'s brief carries the count and the first item; a missing, empty or damaged file only leaves it out', async () => {
    const brief = async () => (await GET('/api/memory?brief=1&today=2026-12-30')).body;
    assert.deepEqual((await brief()).fresh, { count: 3, first: { name: 'Quill Labs 1', role: 'Simulation Intern', place: 'Remote in the US', kind: 'internship' } });
    await post({ op: 'dismiss', id: idOf(1) }); assert.equal((await brief()).fresh.first.name, 'Quill Labs 2');
    mock.put('drafts', FILE, '{ broken'); assert.equal((await brief()).fresh, null); mock.files.drafts.delete(FILE); assert.equal((await brief()).fresh, null);
    put(stateOf([])); assert.equal((await brief()).fresh, null);
  });
});

describe('nothing personal in this public repository', () => {
  const files = ['api/_lib/opps-store.js', 'api/_lib/opps-api.js', 'api/_lib/opps-format.js', 'scripts/memory/find.mjs', 'scripts/memory/notify.mjs', 'scripts/memory/commit-and-push.sh', 'scripts/config.json', 'admin/new.mjs', 'admin/today.mjs', 'admin/shell.mjs', 'admin/app.js', 'README.md'];
  it('no graduation year of the owner, and no value anywhere for FINDER_GRAD_YEAR, FINDER_STANDING or FINDER_INTERESTS (they are env vars of the private workflow)', () => {
    for (const f of files) {
      const text = fs.readFileSync(path.join(repoRoot, f), 'utf8');
      assert.doesNotMatch(text, /\b2029\b/, `${f}: the owner's graduation year`);
      assert.doesNotMatch(text, /FINDER_(GRAD_YEAR|STANDING|INTERESTS)['"]?\s*[:=]\s*['"]?[A-Za-z0-9]/, `${f}: a value for a private setting`);
    }
  });
});
