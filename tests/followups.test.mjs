import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fu = require('../api/_lib/followups.js'), pf = require('../api/_lib/pipeline-format.js');

const job = (name, due, status = 'Sent') => ({ id: 'jobs-2', group: 'jobs', name, due, status });

test('a followed-up row is not due again until the new date; the sheet\'s own later date still wins; closed rows and hackathons are left alone', () => {
  const rows = { 'jobs:acme': { done: '2027-01-02', next: '2027-01-09' } };
  assert.equal(fu.overlay([job('Acme', '2026-12-28')], rows, pf.CLOSED)[0].due, '2027-01-09');
  assert.equal(fu.overlay([job('Acme', '2027-02-01')], rows, pf.CLOSED)[0].due, '2027-02-01');
  assert.equal(fu.overlay([job('Acme', '2026-12-28', 'Withdrawn')], rows, pf.CLOSED)[0].due, '2026-12-28');
  assert.equal(fu.overlay([{ ...job('Acme', '2026-12-28'), group: 'hackathons' }], rows, pf.CLOSED)[0].due, '2026-12-28');
  assert.equal(fu.overlay([job(' ACME ', '')], rows, pf.CLOSED)[0].due, '2027-01-09', 'the key ignores case and spaces, and a row with no date gets one');
  assert.deepEqual(fu.overlay([job('Acme', '2026-12-28')], {}, pf.CLOSED)[0], job('Acme', '2026-12-28'));
});
test('done keeps what was there and restore puts back exactly that (or nothing)', () => {
  const a = fu.done({}, 'jobs:acme', '2027-01-02', 7); assert.deepEqual(a.rows, { 'jobs:acme': { done: '2027-01-02', next: '2027-01-09' } }); assert.equal(a.prev, null);
  assert.deepEqual(fu.restore(a.rows, 'jobs:acme', a.prev), {});
  const b = fu.done(a.rows, 'jobs:acme', '2027-01-09', 7); assert.deepEqual(b.prev, { done: '2027-01-02', next: '2027-01-09' });
  assert.deepEqual(fu.restore(b.rows, 'jobs:acme', b.prev), a.rows);
});
test('the file: round trips; a missing file is empty; a bad shape throws; bad rows are dropped; it keeps at most 400', () => {
  const rows = { 'funding:fund one': { done: '2027-01-02', next: '2027-01-09' } };
  assert.deepEqual(fu.parse(fu.serialize(rows)), rows); assert.deepEqual(fu.parse(null), {}); assert.deepEqual(fu.parse(''), {});
  assert.throws(() => fu.parse('{'), fu.FollowError); assert.throws(() => fu.parse('[]'), fu.FollowError); assert.throws(() => fu.parse('{"rows":[]}'), fu.FollowError);
  assert.deepEqual(fu.parse(JSON.stringify({ rows: { 'jobs:x': { done: '2027-02-30', next: '2027-03-01' }, 'bad': { done: '2027-01-02', next: '2027-01-09' }, 'jobs:y': { done: '2027-01-02', next: '2027-01-09' } } })), { 'jobs:y': { done: '2027-01-02', next: '2027-01-09' } });
  let big = {}; for (let i = 0; i < 405; i++) big = fu.done(big, `jobs:r${i}`, '2027-01-02', 7).rows; assert.equal(Object.keys(big).length, 400);
});
test('a followed-up row leaves Due soon until it is due again, and a hackathon apply-by only offers "applied" when the sheet has a status for it', () => {
  const items = [{ ...job('Acme', '2027-01-06'), followedUp: '2026-12-30' }, { id: 'hackathons-5', group: 'hackathons', name: 'DeltaHack', status: 'Not started', due: '2027-01-01', starts: '2027-03-01', ends: '2027-03-02', sent: '' }];
  const lists = { status: ['Not started', 'Sent'] }, c = pf.coming(items, '2026-12-30', lists);
  assert.deepEqual(c.map((x) => x.name), ['DeltaHack']); assert.equal(c[0].act, 'applied'); assert.equal(c[0].to, 'Sent'); assert.deepEqual(c[0].prev, { status: 'Not started', sent: '' });
  assert.equal(pf.coming(items, '2026-12-30', { status: ['Not started'] })[0].act, undefined);
  assert.equal(pf.coming(items, '2027-01-06', lists).find((x) => x.name === 'Acme').act, 'followup', 'due again on its date');
});

test('conversations going on (interview, offer, in talks) come after the dated rows, once each, never hackathons or closed ones', () => {
  const items = [{ id: 'jobs-2', group: 'jobs', name: 'Birch', status: 'In talks', due: '2027-01-01' }, { id: 'jobs-3', group: 'jobs', name: 'Cedar', status: 'Interview' }, { id: 'jobs-4', group: 'jobs', name: 'Dune', status: 'Withdrawn' }, { id: 'hackathons-5', group: 'hackathons', name: 'Hack', status: 'In talks', starts: '2027-03-01', ends: '2027-03-02' }];
  const c = pf.coming(items, '2026-12-30', { status: ['Sent'] }), t = pf.talking(items, c);
  assert.deepEqual(c.map((x) => [x.name, x.kind]), [['Birch', 'followup']], 'coming holds only dated rows'); assert.deepEqual(t.map((x) => [x.name, x.kind, x.status, x.date]), [['Cedar', 'talks', 'Interview', null]]);
});
