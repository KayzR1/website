// Run: node --test tests/localday.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ld = require('../api/_lib/localday.js');
const { timezone } = require('../scripts/config.json');

test('the day is the day in your timezone, in winter and summer time, and across midnight UTC', () => {
  assert.equal(typeof timezone, 'string'); assert.doesNotThrow(() => ld.dayIn(timezone));
  assert.equal(ld.ofIso('2026-12-08T01:30:00Z', 'America/New_York'), '2026-12-07'); // 8:30 pm EST
  assert.equal(ld.ofIso('2026-12-08T05:00:00Z', 'America/New_York'), '2026-12-08'); // midnight EST
  assert.equal(ld.ofIso('2026-07-08T03:59:00Z', 'America/New_York'), '2026-07-07'); // 11:59 pm EDT
  assert.equal(ld.ofIso('2026-07-08T04:00:00Z', 'America/New_York'), '2026-07-08');
  assert.equal(ld.ofIso('2026-12-08T01:30:00Z', 'UTC'), '2026-12-08'); assert.match(ld.dayIn(timezone), /^\d{4}-\d{2}-\d{2}$/);
});
