// Run: node --test tests/autosave.test.mjs   (no browser, no network: a fake clock drives the timers)
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createAutosaver } from '../admin/autosave.mjs';
import { ideaDraft, slugify } from '../admin/idea.mjs';

const fmt = createRequire(import.meta.url)('../api/_lib/note-format');

function clock() {
  let t = 0, id = 0; const timers = new Map();
  return {
    now: () => t, setTimer: (fn, ms) => { timers.set(++id, { at: t + ms, fn }); return id; }, clearTimer: (i) => timers.delete(i),
    async advance(ms) { const end = t + ms; for (;;) { const next = [...timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn(); for (let k = 0; k < 5; k++) await Promise.resolve(); } t = end; },
    pending: () => timers.size,
  };
}
function setup(over = {}) {
  const c = clock(), log = { local: [], server: [] }; let ok = true, slow = 0;
  const a = createAutosaver({
    localMs: 1500, serverMs: 60000, quietMs: 5000, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer,
    saveLocal: () => log.local.push(c.now()),
    eligible: () => ok,
    saveServer: async () => { log.server.push(c.now()); if (slow) await new Promise((r) => c.setTimer(r, slow)); },
    ...over,
  });
  return { c, a, log, set: (v) => { ok = v; }, slow: (ms) => { slow = ms; } };
}

describe('saving in this browser', () => {
  it('waits for a pause in typing, then saves once', async () => {
    const { c, a, log } = setup();
    for (let i = 0; i < 10; i++) { a.touch(); await c.advance(1000); } // a key every second never lets 1.5 s pass
    assert.deepEqual(log.local, []);
    await c.advance(1500); assert.equal(log.local.length, 1);
  });
  it('saves within about a second and a half of the last edit', async () => { const { c, a, log } = setup(); a.touch(); await c.advance(1499); assert.equal(log.local.length, 0); await c.advance(1); assert.equal(log.local.length, 1); });
  it('flushLocal saves right now (a phone is about to put the page in the background)', async () => { const { c, a, log } = setup(); a.touch(); a.flushLocal(); assert.equal(log.local.length, 1); await c.advance(5000); assert.equal(log.local.length, 1); });
});

describe('saving to the drafts repo', () => {
  it('first save comes a few seconds after typing starts', async () => { const { c, a, log } = setup(); a.touch(); await c.advance(4999); assert.equal(log.server.length, 0); await c.advance(1); assert.deepEqual(log.server, [5000]); });
  it('never twice within a minute, however much is typed', async () => {
    const { c, a, log } = setup();
    for (let s = 0; s < 600; s++) { a.touch(); await c.advance(1000); } // ten minutes of typing
    for (let i = 1; i < log.server.length; i++) assert.ok(log.server[i] - log.server[i - 1] >= 60000, JSON.stringify(log.server));
    assert.ok(log.server.length >= 9 && log.server.length <= 10, String(log.server.length));
  });
  it('one edit after a save waits out the rest of the minute', async () => {
    const { c, a, log } = setup(); a.touch(); await c.advance(5000); await c.advance(20000); a.touch(); await c.advance(39999); assert.equal(log.server.length, 1); await c.advance(1); assert.deepEqual(log.server, [5000, 65000]);
  });
  it('does nothing when the note is not eligible (a published note), and stays idle', async () => {
    const { c, a, log, set } = setup(); set(false); for (let i = 0; i < 5; i++) { a.touch(); await c.advance(10000); } assert.deepEqual(log.server, []); assert.ok(log.local.length > 0); assert.equal(c.pending(), 0);
  });
  it('a failed save is not retried at once, and does not stop later saves', async () => {
    let calls = []; const { c, a } = setup({ saveServer: async () => { calls.push(c.now()); throw new Error('offline'); } });
    a.touch(); await c.advance(5000); for (let i = 0; i < 3; i++) { a.touch(); await c.advance(20000); }
    assert.deepEqual(calls, [5000, 65000]);
  });
  it('typing during a slow save is saved once it finishes, still a minute apart', async () => {
    const { c, a, log, slow } = setup(); slow(8000); a.touch(); await c.advance(5000); a.touch(); await c.advance(8000); await c.advance(60000); assert.deepEqual(log.server, [5000, 65000]);
  });
  it('stop cancels everything', async () => { const { c, a, log } = setup(); a.touch(); a.stop(); await c.advance(120000); assert.deepEqual(log, { local: [], server: [] }); assert.equal(c.pending(), 0); a.touch(); await c.advance(120000); assert.deepEqual(log.server, []); });
});

describe('the quick-idea box', () => {
  const day = '2026-03-04';
  it('makes a title and address the notes API accepts, for any line', () => {
    const lines = ['Why drones flock', '  spaced   out \t line  ', 'Ünïcödé café ☕ ideas', '!!!', '日本語のメモ', 'x'.repeat(500), 'a\u0000b\u202ec', '<script>alert(1)</script>', '---\ntitle: nope\n---', 'ends with hyphen-', '🙂'];
    for (const l of lines) {
      const d = ideaDraft(l, new Set(), day); assert.ok(d, l);
      assert.equal(fmt.title(d.title), d.title); assert.equal(fmt.slug(d.slug), d.slug); assert.equal(fmt.date(d.date), d.date);
      assert.doesNotThrow(() => fmt.parse(fmt.serialize({ title: d.title, date: d.date, body: '' })), l);
      assert.equal(fmt.parse(fmt.serialize({ title: d.title, date: d.date, body: '' })).title, d.title);
    }
  });
  it('keeps the words, cutting long lines at 120 characters', () => { assert.equal(ideaDraft('  Why   drones flock ', new Set(), day).title, 'Why drones flock'); assert.equal(ideaDraft('x'.repeat(500), new Set(), day).title.length, 120); });
  it('ignores an empty or blank line', () => { for (const l of ['', '   ', '\n\t']) assert.equal(ideaDraft(l, new Set(), day), null); });
  it('falls back to a dated address when there is nothing to make one from', () => { assert.equal(ideaDraft('!!!', new Set(), day).slug, 'idea-2026-03-04'); assert.equal(ideaDraft('🙂', new Set(), day).slug, 'idea-2026-03-04'); });
  it('never reuses an address, and stays within 60 characters', () => {
    const taken = new Set(['why-drones-flock', 'why-drones-flock-2']); assert.equal(ideaDraft('Why drones flock', taken, day).slug, 'why-drones-flock-3');
    const long = 'a'.repeat(60); const t2 = new Set([long, `${'a'.repeat(58)}-2`]); const d = ideaDraft(long, t2, day); assert.ok(d.slug.length <= 60 && !t2.has(d.slug) && fmt.slug(d.slug) === d.slug, d.slug);
  });
  it('slugify matches the editor rules', () => { assert.equal(slugify('Hello, World!'), 'hello-world'); assert.equal(slugify('Café déjà vu'), 'cafe-deja-vu'); assert.equal(slugify(''), ''); });
});
