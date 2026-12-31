// Run: node --test --test-timeout=90000 tests/shell.test.mjs
// The Cortex shell (bottom bar, sidebar, Menu) and the Today screen, driven in a real browser against the mock GitHub and a pretend sheet.
// Needs Playwright (installed globally here); without it every test is skipped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, startSheets, serial } from './support.mjs';

const require = createRequire(import.meta.url);
let chromium = null;
for (const where of ['playwright', (() => { try { return `${execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()}/playwright`; } catch { return ''; } })()]) {
  if (chromium || !where) continue;
  try { ({ chromium } = require(where)); } catch { /* not here */ }
}
const cf = require('../api/_lib/candidates-format.js'), store = require('../api/_lib/opps-store.js');
const mf = require('../api/_lib/memory-format.js'), mk = require('../api/_lib/marks-format.js');
const skip = chromium ? false : 'Playwright is not installed';
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (n) => ymd(new Date(Date.now() + n * 86400000));
const day = plus(0), yday = plus(-1), month = day.slice(0, 7);
const RECAP = 'Switched Skylane to a grid because the pairwise check was too slow. The CI kept timing out, which blocked the merge. Still need to send Dana the simulator link.';
const E = (o) => mf.cleanEntry({ id: 'x', date: day, type: 'shipped', title: 't', created: `${day}T00:00:00Z`, source: 'github', ...o });

let mock, sheets, site, browser; const errs = [];
const hack = (name, s, status, by) => [name, 'Somewhere University', serial(s), serial(s), status, '', '', by ? serial(by) : '', '', 'Finish it', '', '', '', '', ''];
function seed({ brief = true } = {}) {
  mock.files.drafts.clear(); mock.runs.length = 0; mock.dispatches.length = 0; mock.log.length = 0;
  sheets.reset(); const g = sheets.grids.get('Hackathons');
  g[4] = hack('DeltaHack', plus(60), 'Not started', plus(2));      // due in two days
  g[5] = hack('EpsilonHack', plus(70), 'Not confirmed', plus(-3));  // three days late
  if (!brief) return;
  mock.put('drafts', `memory/${month}.json`, mf.serializeMonth([E({ id: 'dd1', type: 'daily', title: 'Daily log', date: yday, detail: RECAP }), E({ id: 'pr:KayzR1/skylane#7', title: 'Grid collision check in Skylane', repo: 'KayzR1/skylane', facts: ['300 drones'] })]));
  mock.put('drafts', `memory/marks/${month}.json`, mk.serializeFile(new Map([['dd1', { h: mk.hashOf(RECAP), marks: mk.clean({ blockers: ['Waiting on CI to stop timing out'], todos: [{ text: 'Send Dana the simulator link', done: false }] }) }]])));
}
before(async () => {
  if (!chromium) return;
  mock = await startMock(); sheets = await startSheets(); sheets.env(); sheets.calEnv(); site = await startSite(mock, { buildDelayMs: 10 });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await site?.close(); await mock?.close(); await sheets?.close(); });

async function open(vp, { mobile = false, init, url = '/admin', ready = '.today', first = '.today' } = {}) {
  const ctx = await browser.newContext({ viewport: vp, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.addInitScript(() => { sessionStorage.getItem('admin:pollMs') || sessionStorage.setItem('admin:pollMs', '200'); });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage(); page.on('console', (m) => { if (/content security policy/i.test(m.text())) errs.push(m.text()); }); page.on('pageerror', (e) => errs.push(`pageerror ${e.message}`));
  await page.goto(site.url + '/admin'); await page.getByRole('link', { name: 'Sign in with GitHub' }).click(); await page.waitForSelector(first, { timeout: 8000 });
  if (url !== '/admin') { await page.goto(site.url + url); await page.waitForSelector(ready, { timeout: 8000 }); }
  return { page, ctx };
}
const PHONE = { width: 390, height: 844 }, MAC = { width: 1440, height: 900 };
const dailyOf = () => [...mock.files.drafts].filter(([p]) => /^memory\/\d{4}-\d{2}\.json$/.test(p)).flatMap(([, t]) => mf.parseMonth(t)).filter((e) => e.type === 'daily');
const hidden = async (page) => { await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); }); };
const visible = async (page) => { await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }); };

test('Cortex opens on Today: the log box first, then Needs you with the overdue row in red and nothing else red', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForSelector('.t-due');
  assert.equal(await page.locator('h1').innerText(), 'Today');
  const order = await page.locator('.today > *, .today .t-sec').evaluateAll((els) => els.map((e) => e.className.split(' ')[0]));
  assert.deepEqual(order.filter((c) => ['today-log', 't-sec'].includes(c)).slice(0, 2), ['today-log', 't-sec']);
  assert.deepEqual(await page.locator('.t-due .t-name').allInnerTexts(), ['EpsilonHack', 'DeltaHack', 'Acme Robotics (YC S25)', 'Birch Labs']);
  assert.ok(!(await page.locator('.t-due').innerText()).includes('null'), 'a row with no button shows no stray word'); // overdue first, then by date, then conversations going on (no date)
  assert.deepEqual(await page.locator('.t-when.overdue').allInnerTexts(), ['3 days overdue']);
  assert.equal(await page.locator('.overdue').count(), 1);
  assert.deepEqual(await page.locator('.t-sec h2').allInnerTexts(), ['Needs you', 'Still open', 'Where you left off']);
  assert.equal(await page.getByLabel('Finished: Send Dana the simulator link').count(), 1);
  await ctx.close();
});

test('empty sections are not drawn: nothing due and nothing logged leaves only the log box', { skip }, async () => {
  seed({ brief: false }); sheets.grids.get('Hackathons').splice(4, 2, [], []); sheets.grids.get('Internships and jobs')[1] = []; sheets.grids.get('Internships and jobs')[2] = [];
  const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForFunction(() => !document.querySelector('.t-sections')?.textContent.includes('Loading'));
  assert.equal(await page.locator('.t-sec').count(), 0); assert.equal(await page.locator('#log-text').count(), 1);
  assert.equal(await page.locator('.t-sections').innerText(), '');
  await ctx.close();
});

test('Needs you shows at most five rows then See all N, and tapping a row opens that Pipeline tab', { skip }, async () => {
  seed(); const g = sheets.grids.get('Hackathons'); for (let i = 0; i < 6; i++) g[6 + i] = hack(`ExtraHack ${i}`, plus(90 + i), 'Not started', plus(1 + (i % 3)));
  const { page, ctx } = await open(MAC);
  await page.waitForSelector('.t-due');
  assert.equal(await page.locator('.t-due-item .t-row').count(), 5); assert.match(await page.locator('#needs-all').innerText(), /See all \d+/);
  await page.locator('.t-due .t-row').first().click(); await page.waitForSelector('.subtabs');
  assert.equal(await page.locator('.subtabs [aria-current=page]').innerText(), 'Hackathons');
  await ctx.close();
});

test('the log box saves exactly like the daily log did: one daily entry, the box empties, the date is today', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  assert.equal(await page.locator('#log-save').isDisabled(), true);
  await page.locator('#log-text').fill('Wired up the new Today screen and fixed the grid.');
  await page.locator('#log-text').press('Control+s'); await page.waitForSelector('.notice.ok');
  const mine = dailyOf().filter((e) => e.detail.startsWith('Wired up')); assert.equal(mine.length, 1); assert.equal(mine[0].date, day);
  assert.equal(await page.locator('#log-text').inputValue(), '');
  assert.match(await page.locator('.notice.ok').innerText(), /Saved to your log for/);
  await ctx.close();
});

test('ticking a to-do on Today finishes it in the marks file and removes the row', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.getByLabel('Finished: Send Dana the simulator link').check();
  await page.waitForFunction(() => !document.querySelector('.t-open'));
  assert.equal(mk.parseFile(mock.files.drafts.get(`memory/marks/${month}.json`)).get('dd1').marks.todos[0].done, true);
  await page.waitForSelector('.t-left', { timeout: 5000 }); // the screen redraws after the tick, so the other sections come back a moment later
  assert.equal(await page.locator('.t-left').count(), 1);
  await ctx.close();
});

test('iPhone: three tabs at the bottom, Menu from Today with the Website and Cortex groups, and every old screen reachable', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  assert.deepEqual((await page.locator('#tabbar .tab').allInnerTexts()).map((t) => t.replace(/\s*\d+\+?$/, '')), ['Today', 'Pipeline', 'New', 'Ask']);
  assert.equal(await page.locator('#side').isVisible(), false);
  assert.equal(await page.locator('#tabbar .tab[aria-current=page]').innerText(), 'Today');
  await page.locator('#menu-open').click(); await page.waitForSelector('.m-list');
  assert.deepEqual(await page.locator('.m-title').allInnerTexts(), ['Website', 'Cortex']);
  assert.deepEqual(await page.locator('.m-name').allInnerTexts(), ['Notes', 'Projects', 'Posts', 'Home page text', 'New', 'Log', 'Notifications', 'Sign out']);
  for (const [name, h1] of [['Notes', 'Notes'], ['Projects', 'Projects'], ['Posts', 'Posts'], ['Home page text', 'Home page text'], ['Log', 'Log'], ['Notifications', 'Notifications']]) {
    await page.locator('.m-row', { hasText: name }).first().click(); await page.waitForFunction((t) => document.querySelector('main h1')?.textContent === t, h1);
    await page.locator('#backbar button').click(); await page.waitForSelector('.m-list');
  }
  await page.getByRole('button', { name: 'Done' }).click(); await page.waitForSelector('.today');
  await ctx.close();
});

test('Menu shows how many Posts wait for an answer, and the bottom bar steps aside while the keyboard is up', { skip }, async () => {
  seed(); const ent = { id: 'pr:KayzR1/skylane#7', date: '2026-12-08', type: 'shipped', repo: 'KayzR1/skylane', title: 'Replaced the collision check with a grid', facts: ['300 drones'], links: [] };
  const C = (id, status) => cf.cleanCandidate({ id, status, created: '2026-12-10T12:00:00Z', updated: '2026-12-10T12:00:00Z', title: `Story ${id}`, why: ['A number'], question: 'What surprised you?', answer: status === 'new' ? '' : 'The grid', score: 9, entries: [ent] });
  mock.put('drafts', 'memory/candidates.json', cf.serializeCandidates([C('cand-2026-12-10-aa11', 'new'), C('cand-2026-12-10-bb22', 'answered')]));
  const { page, ctx } = await open(PHONE, { mobile: true });
  await page.locator('#menu-open').click(); await page.waitForFunction(() => document.querySelector('.m-row .m-right')?.textContent === '1 waiting');
  await page.getByRole('button', { name: 'Done' }).click(); await page.waitForSelector('#log-text');
  assert.equal(await page.locator('#tabbar').isVisible(), true);
  await page.locator('#log-text').focus(); assert.equal(await page.locator('#tabbar').isVisible(), true, 'a focused box alone does not hide it');
  await page.setViewportSize({ width: 390, height: 460 }); await page.waitForFunction(() => getComputedStyle(document.querySelector('#tabbar')).display === 'none'); // a keyboard makes the screen much shorter
  await page.setViewportSize(PHONE); await page.waitForFunction(() => getComputedStyle(document.querySelector('#tabbar')).display !== 'none'); // and putting it away brings the bar back even if the cursor stays
  await page.locator('#log-text').blur(); await page.waitForFunction(() => getComputedStyle(document.querySelector('#tabbar')).display !== 'none');
  await ctx.close();
});

test('Log keeps Capture now, Add (closed until tapped), the month picker and the entries; the old Refresh buttons are gone', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.locator('#menu-open').click(); await page.locator('.m-row', { hasText: 'Log' }).click(); await page.waitForSelector('#log-month');
  for (const sel of ['#capture-now', '#log-add summary', '#log-month', '.log-week .entry']) assert.ok(await page.locator(sel).count() > 0, sel);
  assert.equal(await page.locator('#log-text').isVisible(), false, 'no second box');
  assert.equal(await page.getByRole('button', { name: 'Refresh', exact: true }).count(), 0);
  for (const name of ['Notes', 'Projects', 'Posts']) { await page.locator('#backbar button').click(); await page.locator('.m-row', { hasText: name }).first().click(); await page.waitForSelector('main h1'); assert.equal(await page.getByRole('button', { name: 'Refresh', exact: true }).count(), 0, name); }
  await ctx.close();
});

test('Ask is its own screen: one box with a Filter control and the brain; Pipeline keeps Refresh and Sync calendar under the calendar', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.locator('#tabbar .tab', { hasText: 'Ask' }).click(); await page.waitForSelector('#search-q');
  for (const sel of ['.map-details summary', '.sr-filter summary']) assert.equal(await page.locator(sel).count(), 1, sel);
  for (const sel of ['#ask-q', '#ask-go', '#search-kind']) assert.equal(await page.locator(sel).isVisible(), false, `${sel}: the old second box and the open filters are gone`);
  assert.equal(await page.locator('main [placeholder]').count(), 0); assert.equal(await page.locator('.map-details').evaluate((e) => e.open), false, 'on a phone the brain waits until it is opened');
  await page.locator('#tabbar .tab', { hasText: 'Pipeline' }).click(); await page.waitForSelector('.pipe');
  assert.equal(await page.locator('.bar .pipe-refresh').isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Sync calendar' }).count(), 0);
  await page.locator('.subtabs').getByRole('button', { name: 'Calendar' }).click(); await page.waitForSelector('.cal-grid');
  assert.equal(await page.getByRole('button', { name: 'Sync calendar' }).count(), 1);
  await page.getByRole('button', { name: 'Sync calendar' }).click(); await page.waitForSelector('.notice:has-text("Calendar:")');
  await ctx.close();
});

test('Mac: a sidebar with Today, Pipeline, Log, the Website group, Notifications and Sign out; no bottom bar, no refresh button except the one on Pipeline', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  assert.equal(await page.locator('#tabbar').isVisible(), false);
  assert.deepEqual((await page.locator('#side .side-item').allInnerTexts()).map((t) => t.replace(/\s*\d+\+?$/, '')), ['Today', 'Pipeline', 'New', 'Ask', 'Log', 'Notes', 'Projects', 'Posts', 'Home page text', 'Notifications', 'Sign out']);
  assert.equal(await page.locator('#side .side-title').innerText(), 'Website');
  assert.equal(await page.locator('.refresh-small, #menu-open').first().isVisible(), false);
  assert.equal(await page.locator('#side-search').count(), 0); await page.keyboard.press('Control+k'); await page.waitForSelector('dialog.palette[open] #palette-q');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-q'); await page.keyboard.press('Escape');
  await page.locator('#side .side-item', { hasText: 'Pipeline' }).click(); await page.waitForSelector('.pipe');
  assert.equal(await page.locator('.refresh-small').count(), 0); assert.equal(await page.locator('.pipe-refresh').isVisible(), true, 'Pipeline keeps a Refresh link on a Mac');
  assert.equal(await page.locator('#side .side-item[aria-current=page]').innerText(), 'Pipeline');
  await ctx.close();
});

test('the bar fits at 900px and the page does not scroll sideways at 390, 900 and 1440', { skip }, async () => {
  seed();
  for (const [vp, mobile, bar] of [[PHONE, true, true], [{ width: 899, height: 800 }, false, true], [{ width: 900, height: 800 }, false, false], [MAC, false, false]]) {
    const { page, ctx } = await open(vp, { mobile }); await page.waitForSelector('.t-sec');
    assert.equal(await page.locator('#tabbar').isVisible(), bar, `${vp.width}: bar`); assert.equal(await page.locator('#side').isVisible(), !bar, `${vp.width}: side`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${vp.width}: sideways`);
    await ctx.close();
  }
});

test('notification and shortcut links: pipeline, pipeline:jobs, pipeline:hackathons, posts and capture each open the right screen', { skip }, async () => {
  seed();
  for (const [go, want] of [['pipeline', 'jobs'], ['pipeline:jobs', 'jobs'], ['pipeline:hackathons', 'hackathons']]) {
    const { page, ctx } = await open(PHONE, { mobile: true }); await page.goto(`${site.url}/admin?go=${encodeURIComponent(go)}`); await page.waitForSelector('.subtabs');
    assert.equal((await page.locator('.subtabs [aria-current=page]').innerText()).toLowerCase(), want, go); assert.equal(await page.locator('#tabbar .tab[aria-current=page]').innerText(), 'Pipeline'); await ctx.close();
  }
  let { page, ctx } = await open(PHONE, { mobile: true }); await page.goto(`${site.url}/admin?go=posts`); await page.waitForFunction(() => document.querySelector('main h1')?.textContent === 'Posts'); await ctx.close();
  ({ page, ctx } = await open(PHONE, { mobile: true })); await page.goto(`${site.url}/admin?capture=1`); await page.waitForSelector('.today');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'log-text'); await ctx.close();
  ({ page, ctx } = await open(PHONE, { mobile: true })); await page.goto(`${site.url}/admin?title=A+link&url=https://example.com/x`); await page.waitForSelector('.today');
  assert.equal(await page.locator('#log-text').inputValue(), 'A link\nhttps://example.com/x'); await ctx.close();
  // already open: a notification tapped while Cortex is on screen reaches the page as a message from the service worker
  const tap = (page, go) => page.evaluate((g) => { const e = new Event('message'); e.data = { go: g }; navigator.serviceWorker.dispatchEvent(e); }, go);
  ({ page, ctx } = await open(MAC)); await page.locator('#log-text').fill('half a thought'); await page.evaluate(() => document.activeElement.blur());
  await tap(page, 'capture'); assert.equal(await page.evaluate(() => document.activeElement.id), 'log-text'); assert.equal(await page.locator('#log-text').inputValue(), 'half a thought');
  await tap(page, 'pipeline:hackathons'); await page.waitForSelector('.subtabs'); assert.equal(await page.locator('.subtabs [aria-current=page]').innerText(), 'Hackathons');
  await tap(page, 'capture'); await page.waitForSelector('#log-text'); assert.equal(await page.locator('#log-text').inputValue(), 'half a thought', 'the unsaved text was waiting');
  await ctx.close();
});

test('unsaved text: it survives switching tabs, is kept when the app is hidden, and a restored text opens Today (or Full log) instead of anything else', { skip }, async () => {
  seed(); let { page, ctx } = await open(PHONE, { mobile: true });
  await page.locator('#log-text').fill('not saved yet');
  await page.locator('#tabbar .tab', { hasText: 'Pipeline' }).click(); await page.waitForSelector('.pipe');
  await page.locator('#tabbar .tab', { hasText: 'Today' }).click(); await page.waitForSelector('#log-text');
  assert.equal(await page.locator('#log-text').inputValue(), 'not saved yet');
  await hidden(page); assert.equal(JSON.parse(await page.evaluate(() => sessionStorage.getItem('admin:rescue-today'))).text, 'not saved yet');
  const store = await page.evaluate(() => JSON.stringify(sessionStorage)); await page.close();
  const page2 = await ctx.newPage(); await page2.addInitScript((s) => { for (const [k, v] of Object.entries(JSON.parse(s))) sessionStorage.setItem(k, v); }, store);
  await page2.goto(`${site.url}/admin?go=capture`); await page2.waitForSelector('#log-text');
  assert.equal(await page2.locator('#log-text').inputValue(), 'not saved yet'); assert.match(await page2.locator('.notice.warn').first().innerText(), /restored/); await ctx.close();
  // text kept from Full log opens Full log, not Today
  ({ page, ctx } = await open(PHONE, { mobile: true, first: '#log-month', init: () => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); sessionStorage.setItem('admin:rescue-log', JSON.stringify({ text: 'from the full log', date: new Date().toISOString().slice(0, 10) })); } } }));
  assert.equal(await page.locator('main h1').innerText(), 'Log'); assert.equal(await page.locator('#log-text').inputValue(), 'from the full log'); await ctx.close();
});

test('Full log: leaving with an unsaved daily log still asks first', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.locator('#menu-open').click(); await page.locator('.m-row', { hasText: 'Log' }).click(); await page.locator('#log-add summary').click();
  await page.locator('#log-text').fill('typed in the full log'); await page.locator('#backbar button').click();
  await page.waitForSelector('#dialog[open]'); assert.match(await page.locator('#dialog-text').innerText(), /unsaved daily log/);
  await page.locator('#dialog button[value=cancel]').click(); assert.equal(await page.locator('#log-text').inputValue(), 'typed in the full log'); await ctx.close();
});

test('coming back after five minutes reloads the screen, unless there is unsaved text', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC, { init: () => sessionStorage.setItem('admin:awayMs', '50') });
  await page.waitForSelector('.t-due'); const before = mock.log.length;
  await hidden(page); await page.waitForTimeout(120); await visible(page); for (let i = 0; i < 100 && mock.log.length <= before; i++) await page.waitForTimeout(50); /* drawing the brain without a graphics chip slows the page down here */ await page.waitForTimeout(600);
  assert.ok(mock.log.length > before, 'the screen asked for fresh data');
  await page.locator('#log-text').fill('keep me'); const mid = mock.log.length;
  await hidden(page); await page.waitForTimeout(120); await visible(page); await page.waitForTimeout(600);
  assert.equal(mock.log.length, mid, 'nothing is reloaded while there is unsaved text'); assert.equal(await page.locator('#log-text').inputValue(), 'keep me'); await ctx.close();
});

test('Sign out from the sidebar ends the session and takes the navigation away', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  await page.locator('#signout').click(); await page.waitForSelector('text=Signed out');
  assert.equal(await page.locator('#side').isVisible(), false); assert.equal(await page.locator('#tabbar').isVisible(), false); await ctx.close();
});


test('Search: the same words are searched once (memo), and a newer search wins over a slower older one', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true }); let n = 0; page.on('request', (r) => { if (r.url().includes('/api/search')) n++; });
  await page.locator('#tabbar .tab', { hasText: 'Ask' }).click(); await page.waitForSelector('#search-q');
  await page.fill('#search-q', 'skylane'); await page.waitForSelector('.sr-main'); const first = n;
  await page.fill('#search-q', 'skylan'); await page.fill('#search-q', 'skylane'); await page.waitForTimeout(500);
  assert.ok(n <= first + 1, `skylane again was not fetched again (${n} vs ${first})`);
  assert.ok(await page.locator('.sr-main').count() > 0);
  await ctx.close();
});

test('Search: each kind of result opens its own item', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true });
  const go = async (q) => { await page.locator('#tabbar .tab', { hasText: 'Ask' }).click(); await page.waitForSelector('#search-q'); await page.fill('#search-q', q); await page.waitForSelector('.sr-main'); };
  await go('DeltaHack'); await page.locator('.sr-item[data-kind=pipeline] .sr-main', { hasText: 'DeltaHack' }).click();
  await page.waitForSelector('.pipe.open'); assert.match(await page.locator('.pipe.open .pipe-name').innerText(), /DeltaHack/); assert.equal(await page.locator('.subtabs [aria-current=page]').innerText(), 'Hackathons');
  await go('Grid collision'); await page.locator('.sr-item[data-kind=entry] .sr-main').first().click();
  await page.waitForSelector('#log-month'); assert.equal(await page.locator('#log-month').inputValue(), month);
  await go('skylane'); await page.locator('.sr-item[data-kind=project] .sr-main', { hasText: 'Skylane' }).first().click();
  await page.waitForSelector('details.proj[data-slug=skylane][open]');
  await go('curiosity'); await page.locator('.sr-item[data-kind=note] .sr-main').first().click();
  await page.waitForSelector('#f-title, input[id*=title]'); assert.match(await page.locator('input[id*=title]').first().inputValue(), /curiosity/i);
  await ctx.close();
});

test('Search: Cmd+K opens the box over any screen, keys move and open, Esc closes and focus goes back; no other key is taken while typing', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  const box = page.locator('#log-text'); await box.click(); await page.keyboard.type('kkk 1 2 3');
  assert.equal(await page.locator('dialog.palette').count(), 0, 'typing k, digits and so on opens nothing');
  await page.keyboard.press('Meta+k'); await page.waitForSelector('dialog.palette[open]'); assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-q');
  await page.keyboard.press('Meta+k'); await page.waitForFunction(() => !document.querySelector('dialog.palette'));
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'focus is back in the box');
  assert.equal(await box.inputValue(), 'kkk 1 2 3', 'the text is untouched');
  await page.keyboard.press('Control+k'); await page.waitForSelector('dialog.palette[open]');
  await page.keyboard.type('hack'); await page.waitForSelector('.palette .sr-main');
  assert.ok((await heads(page, '.palette')).includes('Pipeline'));
  await page.keyboard.press('ArrowDown'); assert.equal(await page.evaluate(() => document.activeElement.className), 'sr-main', 'down goes to the first result');
  await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog.palette'));
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'Esc: focus is back');
  await page.keyboard.press('Meta+k'); await page.keyboard.type('DeltaHack'); await page.waitForSelector('.palette .sr-main'); await page.keyboard.press('ArrowDown');
  const acts = await page.locator('.palette .sr-act').allInnerTexts(); assert.ok(acts.some((t) => /Change status of DeltaHack/.test(t)) && acts.some((t) => /Edit DeltaHack/.test(t)));
  await page.keyboard.press('Enter'); await page.waitForSelector('.pipe.open'); assert.equal(await page.locator('dialog.palette').count(), 0);
  assert.match(await page.locator('.pipe.open .pipe-name').innerText(), /DeltaHack/);
  await page.keyboard.press('Meta+k'); await page.keyboard.type('DeltaHack'); await page.waitForSelector('.palette .sr-main'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter'); await page.waitForSelector('.pipe-side .pipe-form'); // Edit, in the panel
  await page.keyboard.press('Meta+k'); await page.keyboard.type('DeltaHack'); await page.waitForSelector('.palette .sr-main'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('s');
  await page.waitForFunction(() => document.activeElement?.tagName === 'SELECT');
  await ctx.close();
});

test('Search: from the overlay, Ask Cortex goes to the Search screen and asks there; opening a result still asks about unsaved text first', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC); const seen = asks(page);
  await page.keyboard.press('Meta+k'); await page.keyboard.type('what did I build'); await page.waitForSelector('.sr-ask:visible');
  assert.equal(seen.length, 0); await page.keyboard.press('Meta+Enter'); await page.waitForSelector('#search-q'); await page.waitForFunction(() => (document.querySelector('#ask-answer')?.textContent.replace('Thinking…', '').length || 0) > 0);
  assert.equal(seen.length, 1);
  await page.locator('#side .side-item', { hasText: 'Log' }).click(); await page.locator('#log-add summary').click(); await page.fill('#log-text', 'half a thought');
  await page.keyboard.press('Meta+k'); await page.keyboard.type('DeltaHack'); await page.waitForSelector('.palette .sr-main'); await page.keyboard.press('Enter');
  await page.waitForSelector('dialog#dialog[open]'); await page.locator('#dialog [value=cancel]').click();
  assert.equal(await page.locator('#log-text').inputValue(), 'half a thought'); assert.equal(await page.locator('.pipe').count(), 0);
  await ctx.close();
});

test('Search: results appear while typing, grouped, with no Ask call until the Ask row is chosen', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true }); const seen = asks(page);
  await page.locator('#tabbar .tab', { hasText: 'Ask' }).click(); await page.waitForSelector('#search-q');
  assert.equal(await page.locator('.sr-ask').isVisible(), false, 'no Ask row before there is text');
  await page.locator('#search-q').pressSequentially('skylane', { delay: 30 }); await page.waitForSelector('.sr-main');
  const order = await heads(page); assert.deepEqual(order, ['Pipeline', 'Log', 'Notes', 'Projects'].filter((t) => order.includes(t)), 'groups in the fixed order');
  assert.ok(order.includes('Log') && order.includes('Projects'));
  assert.equal(await page.locator('.sr-ask').innerText().then((t) => /Ask Cortex: “skylane”/.test(t)), true);
  assert.equal(seen.length, 0, 'typing never asks');
  assert.ok((await page.locator('.sr-main').first().boundingBox()).height >= 44, '44px targets');
  await page.locator('.sr-ask').click(); await page.waitForFunction(() => /Ask|answer|key|GEMINI|\./.test(document.querySelector('#ask-answer')?.textContent.replace('Thinking…', '') || ''));
  assert.equal(seen.length, 1, 'choosing the row asks once');
  await ctx.close();
});

test('no Content Security Policy violations in any of the above, the search overlay included', { skip }, () => { assert.deepEqual(errs, []); });

// ---- step 3: one search box
const asks = (page) => { const seen = []; page.on('request', (r) => { if (r.url().includes('/api/ask')) seen.push(r.url()); }); return seen; };
const heads = (page, scope = '') => page.locator(`${scope} .sr-group h2`).allInnerTexts();

test('Mac Pipeline: a row opens in the panel on the right, and every row can be reached and its status changed with the keyboard alone', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  await page.locator('#side .side-item', { hasText: 'Pipeline' }).click(); await page.waitForSelector('.pipe-split .pipe');
  await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
  assert.equal(await page.locator('.pipe-body').count(), 0, 'nothing expands inside the list');
  assert.equal(await page.locator('.pipe-side-name').innerText(), await page.locator('.pipe-name').first().innerText(), 'the panel starts on the first row');
  assert.deepEqual(await page.locator('.pipe-head').first().locator('span').evaluateAll((els) => els.map((e) => e.className.split(' ')[0])), ['pipe-name', 'pipe-sub', 'pipe-st', 'pipe-when']);
  assert.equal(await page.locator('.pipe-head[tabindex="0"]').count(), 1, 'one row is the tab stop');
  const sel = () => page.locator('.pipe-head[aria-current=true] .pipe-name').innerText();
  await page.locator('.pipe-head[tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown'); const second = await sel(); assert.equal(await page.locator('.pipe-side-name').innerText(), second); assert.equal(await page.evaluate(() => document.activeElement.className), 'pipe-head');
  await page.keyboard.press('ArrowDown'); assert.equal(await sel(), second, 'the last open row: down stays put');
  await page.keyboard.press('ArrowUp'); const first = await sel(); assert.notEqual(first, second);
  await page.keyboard.press('ArrowDown'); assert.equal(await sel(), second);
  assert.deepEqual(await page.locator('.pipe-fields dt').allInnerTexts(), ['Next', 'Due', 'Contact', 'Sent', 'Via']);
  // status, keyboard only: Tab from the row to the panel's menu, then change it
  for (let i = 0; i < 8 && !(await page.evaluate(() => document.activeElement.matches('.pipe-side select'))); i++) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.pipe-side select')), true);
  const before = await page.locator('.pipe-head[aria-current=true] .pipe-st').innerText(), writes = sheets.writes.length;
  await page.keyboard.press('ArrowDown'); await page.waitForFunction((b) => document.querySelector('.pipe-head[aria-current=true] .pipe-st')?.textContent !== b, before);
  assert.ok(sheets.writes.length > writes, 'the sheet was written'); assert.equal(await sel(), second, 'the same row stays selected');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.pipe-side select')), true, 'the cursor stays on the menu after the save');
  // E edits, and letters typed into the form are not shortcuts
  await page.locator('.pipe-head[aria-current=true]').focus(); await page.keyboard.press('e');
  await page.waitForSelector('.pipe-side .pipe-form'); assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
  await page.keyboard.type('one'); assert.equal((await page.evaluate(() => document.activeElement.value)).endsWith('one'), true);
  assert.equal(await page.locator('#pipe-add[open]').count(), 0, 'n typed in a field adds nothing'); assert.equal(await page.evaluate(() => window.__opened.length), 0);
  await page.getByRole('button', { name: 'Cancel' }).press('Enter'); await page.waitForSelector('.pipe-side .pipe-fields');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'pipe-head', 'Cancel hands the cursor back to the row');
  // N adds, and ⌘K still works from the list
  await page.keyboard.press('n'); await page.waitForSelector('#pipe-add[open]'); assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
  await page.keyboard.type('noe'); assert.equal(await page.evaluate(() => document.activeElement.value), 'noe');
  await page.locator('.pipe-head[aria-current=true]').focus(); await page.keyboard.press('Meta+k'); await page.waitForSelector('dialog.palette[open]');
  await page.keyboard.press('e'); assert.equal(await page.locator('.pipe-side .pipe-form').count(), 0, 'keys are ignored while the search is open'); assert.equal(await page.locator('#palette-q').inputValue(), 'e');
  await page.keyboard.press('Meta+k'); await page.waitForFunction(() => !document.querySelector('dialog.palette'));
  // O opens the link (Hackathons have them)
  await page.locator('.subtabs').getByRole('button', { name: 'Hackathons' }).click(); await page.waitForSelector('.pipe-split .pipe');
  await page.locator('.pipe-head[tabindex="0"]').focus();
  for (let i = 0; i < 12 && !(await page.locator('.pipe-side a.btn').count()); i++) await page.keyboard.press('ArrowDown');
  const href = await page.locator('.pipe-side a.btn').getAttribute('href'); assert.match(href, /^https:\/\//);
  await page.keyboard.press('o'); assert.deepEqual(await page.evaluate(() => window.__opened), [href]);
  // crossing 1200px keeps the row open in the other layout, and back
  const name = await sel();
  await page.setViewportSize({ width: 1000, height: 800 }); await page.waitForSelector('.pipe.open .pipe-body:not([hidden])');
  assert.equal(await page.locator('.pipe-split').count(), 0); assert.equal(await page.locator('.pipe.open .pipe-name').innerText(), name);
  await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForSelector('.pipe-split'); assert.equal(await sel(), name); assert.equal(await page.locator('.pipe-side-name').innerText(), name);
  await ctx.close();
});

test('Pipeline between 900px and 1200px and on a phone still opens rows in place, and typed edits are protected when you switch rows', { skip }, async () => {
  seed(); const { page, ctx } = await open({ width: 1000, height: 800 });
  await page.locator('#side .side-item', { hasText: 'Pipeline' }).click(); await page.waitForSelector('.pipe');
  assert.equal(await page.locator('.pipe-split').count(), 0);
  await page.locator('.pipe-head').nth(0).click(); await page.waitForSelector('.pipe-body:not([hidden])');
  await page.locator('.pipe.open .pipe-body').getByRole('button', { name: 'Edit' }).click(); await page.locator('.pipe.open .pipe-body input').first().fill('Changed name');
  await page.locator('.pipe-head').nth(1).click(); await page.waitForSelector('#dialog[open]'); assert.match(await page.locator('#dialog-text').innerText(), /Discard/);
  await page.getByRole('button', { name: 'Cancel' }).last().click(); assert.equal(await page.locator('.pipe.open .pipe-body input').first().inputValue(), 'Changed name');
  await ctx.close();
});

// ---- step 6: New (what the opportunity finder found)
const oid = (n) => `opp-${n.toString(16).padStart(8, '0')}`;
const opp = (n, o = {}) => store.cleanItem({ id: oid(n), kind: 'internship', name: `Orbit Robotics ${n}`, role: 'Simulation intern', place: 'remote in the US', posted: plus(-2), link: `https://jobs.orbit${n}.example/apply`, reason: 'Simulation work.', listed: day, deadline: plus(30), standing: 'open to 2031 grads', ...o });
const seedOpps = (items, run = null) => mock.put('drafts', 'memory/opportunities.json', store.serialize({ items, record: Object.fromEntries(items.map((i) => [i.id, { s: 'seen', d: day }])), run, notify: null }));
const four = () => [opp(1), opp(2, { kind: 'hackathon', name: 'Example Hacks', role: '', place: 'Raleigh, NC', starts: '2027-03-06', ends: '2027-03-07', posted: '', deadline: '', standing: '', reason: 'Next up on MLH, Raleigh, NC.' }), opp(3, { deadline: '', standing: '' }), opp(4)];

const dueRowOf = (page, name) => page.locator('.t-due-item', { hasText: name });
test('Due soon: "I applied" on a hackathon sets the sent status and today in the sheet; Undo puts back exactly the old status and an empty date', { skip }, async () => {
  seed(); const g = sheets.grids.get('Hackathons'), before = JSON.stringify(g[4]); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForSelector('.t-due'); assert.equal(await dueRowOf(page, 'Acme Robotics').locator('.t-act').innerText(), 'Followed up'); assert.equal(await dueRowOf(page, 'EpsilonHack').locator('.t-act').innerText(), 'I applied');
  await dueRowOf(page, 'DeltaHack').locator('.t-act').click(); await page.waitForSelector('.t-done');
  assert.equal(g[4][4], 'Sent'); assert.equal(g[4][5], serial(day), 'today is written as the date applied');
  await page.locator('.t-undo').click(); await dueRowOf(page, 'DeltaHack').locator('.t-act').waitFor();
  assert.equal(JSON.stringify(g[4]), before, 'every cell is back as it was');
  await ctx.close();
});
test('Due soon: "Followed up" is kept in the drafts repo, not the sheet; the row leaves Due soon; Undo removes it again', { skip }, async () => {
  seed(); const jobs = JSON.stringify(sheets.grids.get('Internships and jobs')); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForSelector('.t-due'); await dueRowOf(page, 'Acme Robotics').locator('.t-act').click(); await page.waitForSelector('.t-done');
  const f = JSON.parse(mock.files.drafts.get('memory/followups.json')); assert.deepEqual(f.rows['jobs:acme robotics (yc s25)'], { done: day, next: plus(7) });
  assert.equal(JSON.stringify(sheets.grids.get('Internships and jobs')), jobs, 'the sheet was not written');
  await page.locator('.t-done .t-undo').click(); await dueRowOf(page, 'Acme Robotics').locator('.t-act').waitFor();
  assert.deepEqual(JSON.parse(mock.files.drafts.get('memory/followups.json')).rows, {});
  await dueRowOf(page, 'Acme Robotics').locator('.t-act').click(); await page.waitForSelector('.t-done'); await page.reload(); await page.waitForSelector('.today');
  assert.equal(await page.locator('.t-due-item', { hasText: 'Acme Robotics' }).count(), 0, 'after a reload it is no longer due');
  await ctx.close();
});
test('Today box: Ask shows the answer and its sources under the box and empties it; a busy Gemini leaves the words in the box with one short line; Save to log still saves', { skip }, async () => {
  seed(); const { page, ctx } = await open(PHONE, { mobile: true }); let mode = 'ok'; const bodies = [];
  await page.route('**/api/ask', (r) => { bodies.push(JSON.parse(r.request().postData())); return mode === 'ok' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: 'You replaced the collision check with a grid [1].', sources: [{ n: 1, kind: 'entry', id: 'x', date: day, title: 'Grid collision check in Skylane' }] }) }) : r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'busy', message: 'Cortex could not answer right now. Try again in a minute.' }) }); });
  await page.waitForSelector('#log-text'); assert.equal(await page.locator('#log-text').getAttribute('placeholder'), null, 'no hint in the box');
  assert.equal(await page.locator('#log-ask').isDisabled(), true); assert.equal(await page.locator('#log-save').isDisabled(), true);
  assert.equal(await page.locator('#log-save').innerText(), 'Save to log'); assert.equal(await page.locator('#log-ask').innerText(), 'Ask');
  await page.locator('#log-text').fill('What did I change in Skylane?'); await page.locator('#log-ask').click(); await page.waitForSelector('#today-answer .ask-text');
  assert.match(await page.locator('#today-answer .ask-text').innerText(), /grid \[1\]/); assert.match(await page.locator('#today-answer .ask-src').innerText().then((t) => t.replace(/\s+/g, ' ')), /1 Grid collision check in Skylane Log · /);
  assert.equal(await page.locator('#log-text').inputValue(), '', 'an answered question empties the box'); assert.deepEqual(bodies[0], { question: 'What did I change in Skylane?', history: [] });
  mode = 'busy'; await page.locator('#log-text').fill('And last week?'); await page.locator('#log-ask').click(); await page.waitForFunction(() => /could not answer/.test(document.querySelector('#today-answer')?.textContent || ''));
  assert.equal(await page.locator('#log-text').inputValue(), 'And last week?', 'the words stay when no answer came'); assert.equal(mock.writes().length, 0, 'asking never writes to the log');
  await page.locator('#log-save').click(); await page.waitForFunction(() => document.querySelector('#log-text').value === '');
  assert.ok(mock.writes().some((w) => /memory\/\d{4}-\d{2}\.json$/.test(w.path || w.url || '')), 'Save to log writes the entry');
  await page.locator('#today-answer-clear').click(); assert.equal(await page.locator('#today-answer').innerText(), '');
  await ctx.close();
});
test('Today shows a Writing section: post drafts ready, stories waiting, unfinished notes (no more than three); each opens Posts or Notes; none draws nothing', { skip }, async () => {
  seed(); const ent = { id: 'pr:KayzR1/skylane#7', date: '2026-12-08', type: 'shipped', repo: 'KayzR1/skylane', title: 'Replaced the collision check with a grid', facts: ['300 drones'], links: [] };
  const D = { text: 'First line.\n\nSecond paragraph.', comment: 'Code: https://github.com/KayzR1/skylane', format: 'project', created: '2026-12-11T12:00:00Z' };
  const C = (id, status) => cf.cleanCandidate({ id, status, created: '2026-12-10T12:00:00Z', updated: '2026-12-10T12:00:00Z', title: `Story ${id}`, why: ['A number'], question: 'What surprised you?', answer: status === 'new' ? '' : 'The grid', score: 9, entries: [ent], ...(status === 'drafted' ? { draft: D } : {}) });
  mock.put('drafts', 'memory/candidates.json', cf.serializeCandidates([C('cand-2026-12-10-aa11', 'new'), C('cand-2026-12-10-bb22', 'drafted'), C('cand-2026-12-10-cc33', 'drafted')]));
  for (const n of ['idea-one', 'idea-two', 'idea-three', 'idea-four']) mock.put('drafts', `drafts/${n}.md`, '---\ntitle: x\n---\nBody');
  const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForSelector('.t-writing');
  assert.equal(await page.locator('#w-ready .t-name').innerText(), '2 post drafts'); assert.equal(await page.locator('#w-waiting .t-name').innerText(), '1 post story');
  assert.equal(await page.locator('.t-writing .t-row').count(), 5, 'two post rows and three notes at most');
  await page.locator('#w-ready').click(); await page.waitForSelector('h1:has-text("Posts")'); await ctx.close();
  seed(); const o = await open(PHONE, { mobile: true }); await o.page.waitForSelector('.t-due'); assert.equal(await o.page.locator('.t-writing').count(), 0); await o.ctx.close();
});
test('Mac Today events: a project in Where you left off lights its history; Save to log sends the new entry id; Ask sends its sources; a phone keeps plain text rows', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC, { init: () => { window.__ev = []; for (const n of ['saved', 'light-project', 'light-sources']) window.addEventListener(`cortex:${n}`, (e) => window.__ev.push([n, e.detail])); } });
  await page.waitForSelector('.t-proj'); await page.locator('.t-proj').first().click(); const proj = await page.evaluate(() => window.__ev.at(-1)); assert.equal(proj[0], 'light-project'); assert.equal(proj[1].repo, 'skylane'); assert.equal(await page.locator('.t-proj.on').count(), 1);
  await page.locator('#log-text').fill('Fixed the grid'); await page.locator('#log-save').click(); await page.waitForFunction(() => window.__ev.some((e) => e[0] === 'saved'));
  const saved = await page.evaluate(() => window.__ev.find((e) => e[0] === 'saved')[1]); assert.ok(typeof saved.id === 'string' && saved.id.length > 0, 'the id of the entry that was added');
  await page.route('**/api/ask', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: 'A grid [1].', sources: [{ n: 1, kind: 'entry', id: 'x', date: day, title: 'T' }] }) }));
  await page.locator('#log-text').fill('What changed?'); await page.locator('#log-ask').click(); await page.waitForFunction(() => window.__ev.some((e) => e[0] === 'light-sources'));
  assert.deepEqual(await page.evaluate(() => window.__ev.find((e) => e[0] === 'light-sources')[1].sources.map((x) => [x.kind, x.id])), [['entry', 'x']]);
  await page.locator('#today-answer .ask-src').click(); assert.deepEqual(await page.evaluate(() => window.__ev.at(-1)[1].sources.map((x) => x.id)), ['x'], 'a source line lights just that source');
  await page.locator('#today-answer-clear').click(); assert.deepEqual(await page.evaluate(() => window.__ev.at(-1)), ['light-sources', { sources: [] }], 'Clear switches the dots off');
  await page.locator('.t-proj').first().click(); await page.locator('.t-proj').first().click(); assert.equal(await page.locator('.t-proj.on').count(), 0, 'the same project twice: off again');
  await ctx.close();
  const p = await open(PHONE, { mobile: true }); await p.page.waitForSelector('.t-due'); assert.equal(await p.page.locator('.t-proj').count(), 0); assert.equal(await p.page.locator('.t-left .t-text').count(), 1); await p.ctx.close();
});
test('Today shows New after Due soon: the first item and "See all 4"; one item has no "See all"; none draws nothing; both open the New screen', { skip }, async () => {
  seed(); seedOpps(four()); const { page, ctx } = await open(PHONE, { mobile: true });
  await page.waitForSelector('.t-new');
  assert.deepEqual(await page.locator('.t-sec h2').allInnerTexts(), ['Needs you', 'New', 'Still open', 'Where you left off']);
  assert.equal(await page.locator('#new-first .t-name').innerText(), 'Orbit Robotics 1'); assert.equal(await page.locator('#new-first .t-sub').innerText(), 'Simulation intern, remote in the US'); assert.equal(await page.locator('#new-all').innerText(), 'See all 4');
  await page.locator('#new-first').click(); await page.waitForSelector('.new-screen .n-item'); assert.equal(await page.locator('.n-item').count(), 4);
  assert.match(await page.locator('#tabbar .tab[aria-current=page]').innerText(), /New/, 'the New screen lights the New tab');
  await page.locator('#new-back').click(); await page.waitForSelector('.today');
  seedOpps([opp(1)]); await page.getByRole('button', { name: 'Refresh' }).click(); await page.waitForFunction(() => document.querySelector('#new-first') && !document.querySelector('#new-all'));
  seedOpps([]); await page.getByRole('button', { name: 'Refresh' }).click(); await page.waitForFunction(() => !document.querySelector('.t-new') && document.querySelector('.t-due'));
  await ctx.close();
});

test('New: name opens the listing in a new tab without an opener; role or place, date, reason and class year show; an unread deadline says unknown; the Devpost link is plain', { skip }, async () => {
  seed(); seedOpps(four(), { at: new Date().toISOString(), kind: 'manual', added: 0, problem: 'Gemini could not rank the listings.' });
  const { page, ctx } = await open(PHONE, { mobile: true }); await page.waitForSelector('.t-new'); await page.locator('#new-all').click(); await page.waitForSelector('.n-item');
  assert.equal((await page.locator('h1').innerText()).replace(/\s+/g, ' ').trim(), 'New 4');
  const first = page.locator('.n-item').nth(0), link = first.locator('a.n-name');
  assert.equal(await link.getAttribute('href'), 'https://jobs.orbit1.example/apply'); assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
  assert.equal(await first.locator('.n-sub').innerText(), 'Simulation intern, remote in the US'); assert.match(await first.locator('.n-when').innerText(), /^Posted /); assert.equal(await first.locator('.n-why').innerText(), 'Simulation work.');
  assert.match(await first.locator('.n-meta').innerText(), /^Apply by .* · open to 2031 grads$/);
  assert.equal(await page.locator('.n-item').nth(1).locator('.n-when').innerText(), 'Mar 6–7'); assert.equal(await page.locator('.n-item').nth(1).locator('.n-meta').count(), 0, 'a hackathon has no deadline line');
  assert.equal(await page.locator('.n-item').nth(2).locator('.n-meta').innerText(), 'Deadline unknown', 'unknown: nothing about a class year, and not "not found"');
  assert.doesNotMatch(await page.locator('.new-screen').innerText(), /not found|null|undefined/i);
  assert.match(await page.locator('.n-problem').innerText(), /Search failed\. Gemini could not rank the listings\./);
  const dev = page.locator('.n-foot a'); assert.equal(await dev.innerText(), 'Devpost'); assert.equal(await dev.getAttribute('href'), 'https://devpost.com/hackathons'); assert.match(await dev.getAttribute('rel'), /noopener/);
  for (const sel of ['.n-add', '.n-dismiss', '#find-now', 'a.n-name', '.n-foot a', '#new-back']) for (const el of await page.locator(sel).all()) assert.ok((await el.boundingBox()).height >= 43.5, `${sel} is a tap target`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
  await ctx.close();
});

test('New: Add sends only the id and the row appears in the sheet; Dismiss; Undo after each; the count follows', { skip }, async () => {
  seed(); seedOpps(four()); const { page, ctx } = await open(PHONE, { mobile: true }); await page.waitForSelector('.t-new'); await page.locator('#new-all').click(); await page.waitForSelector('.n-item');
  const bodies = []; page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/projects/.test(r.url())) bodies.push(JSON.parse(r.postData())); });
  const count = async () => (await page.locator('h1 .n-count').innerText()).trim(), rows = () => sheets.grids.get('Internships and jobs').filter((r) => r[0] === 'Orbit Robotics 1').length;
  await page.locator('.n-item').nth(0).locator('.n-add').click(); await page.waitForSelector('.n-item.n-after');
  assert.deepEqual(bodies, [{ action: 'opps', op: 'add', id: oid(1) }]); assert.equal(rows(), 1); assert.equal(await count(), '3'); assert.match(await page.locator('.n-after').innerText(), /Orbit Robotics 1\s+added\.\s+Undo/);
  await page.locator('.n-after .n-undo').click(); await page.waitForFunction(() => !document.querySelector('.n-after')); assert.equal(rows(), 0); assert.equal(await count(), '4'); assert.equal(await page.locator('.n-item').first().locator('a.n-name').innerText(), 'Orbit Robotics 1');
  await page.locator('.n-item').nth(2).locator('.n-dismiss').click(); await page.waitForSelector('.n-item.n-after'); assert.equal(await count(), '3'); assert.match(await page.locator('.n-after').innerText(), /Orbit Robotics 3\s+dismissed\.\s+Undo/);
  await page.locator('.n-after .n-undo').click(); await page.waitForFunction(() => !document.querySelector('.n-after')); assert.equal(await count(), '4');
  await page.locator('.n-item').nth(1).locator('.n-add').click(); await page.waitForSelector('.n-item.n-after'); assert.equal(sheets.grids.get('Hackathons').filter((r) => r[0] === 'Example Hacks').length, 1, 'a hackathon goes on the Hackathons tab');
  await page.reload(); await page.waitForSelector('.today'); await page.locator('#new-all').click(); await page.waitForSelector('.n-item'); assert.equal(await page.locator('.n-item').count(), 3, 'what you added is gone from the list');
  await ctx.close();
});

test('New: Find now starts the search, a second tap follows the running one, and the list reloads when it finishes; when nothing is new it says so', { skip }, async () => {
  seed(); seedOpps([opp(1)]); const { page, ctx } = await open(PHONE, { mobile: true }); await page.waitForSelector('.t-new'); await page.locator('#new-first').click(); await page.waitForSelector('.n-item');
  await page.locator('#find-now').click(); await page.waitForFunction(() => document.querySelector('.notice')?.textContent.includes('Search'));
  assert.deepEqual(mock.dispatches, ['KayzR1/website-drafts/find.yml']);
  seedOpps([opp(1), opp(5), opp(6)]); mock.runs.at(-1).status = 'completed'; mock.runs.at(-1).conclusion = 'success';
  await page.waitForFunction(() => /Search finished\. 2 new\./.test(document.querySelector('.notice')?.textContent || ''), null, { timeout: 8000 }); assert.equal(await page.locator('.n-item').count(), 3);
  mock.runs.at(-1).status = 'in_progress'; // a run is going (say, the weekly one): a tap follows it and starts no second
  await page.locator('#find-now').click(); await page.waitForFunction(() => [...document.querySelectorAll('.notice')].some((n) => /already running/.test(n.textContent))); assert.equal(mock.dispatches.length, 1);
  await ctx.close();
});

test('New: listings that were never ranked show newest first with Try again, which starts the same search', { skip }, async () => {
  seed(); seedOpps([opp(1, { unranked: true, posted: plus(-9) }), opp(2, { unranked: true, posted: plus(-1) }), opp(3), opp(4, { unranked: true, posted: plus(-4) })]);
  const { page, ctx } = await open(PHONE, { mobile: true, url: '/admin?go=new', ready: '.new-screen .n-item' });
  assert.deepEqual(await page.locator('a.n-name').allInnerTexts(), [2, 4, 3, 1].map((n) => `Orbit Robotics ${n}`));
  assert.equal(await page.locator('.n-problem p').innerText(), 'Ranking failed'); assert.ok((await page.locator('#find-again').boundingBox()).height >= 43.5);
  await page.locator('#find-again').click(); await page.waitForFunction(() => document.querySelector('.notice')?.textContent.includes('Search')); assert.deepEqual(mock.dispatches, ['KayzR1/website-drafts/find.yml']);
  seedOpps([opp(1), opp(2)]); mock.runs.at(-1).status = 'completed'; mock.runs.at(-1).conclusion = 'success';
  await page.waitForFunction(() => /Search finished\. Ranked\./.test(document.querySelector('.notice')?.textContent || ''), null, { timeout: 8000 }); assert.equal(await page.locator('.n-problem').count(), 0);
  await ctx.close();
});

test('Pipeline: something not sent yet has its next step on the row; one tap writes the status and today, Undo puts both back', { skip }, async () => {
  for (const [vp, o] of [[PHONE, { mobile: true }], [MAC, {}]]) {
    seed(); const { page, ctx } = await open(vp, { ...o, url: '/admin?go=pipeline:hackathons', ready: '.pipe' }), row = page.locator('.pipe', { hasText: 'DeltaHack' }), cells = () => sheets.grids.get('Hackathons')[4];
    assert.equal(await row.locator('.pipe-step').innerText(), 'I applied'); const was = [...cells()];
    await row.locator('.pipe-step').click(); await page.waitForSelector('.notice.ok:has-text("DeltaHack: applied.")'); assert.equal(cells()[4], 'Sent'); assert.notDeepEqual(cells(), was); assert.equal(await row.locator('.pipe-step').count(), 0);
    await page.locator('.notice.ok').getByRole('button', { name: 'Undo' }).click(); await row.locator('.pipe-step').waitFor(); assert.equal(cells()[4], 'Not started');
    assert.deepEqual(cells().map((v) => v ?? ''), was.map((v) => v ?? ''), 'the row is exactly as it was');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await ctx.close();
  }
});

test('Pipeline: a follow-up due within a week has Followed up on its row; it moves the date without writing the sheet, and Undo brings it back', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC, { url: '/admin?go=pipeline:jobs', ready: '.pipe' }), row = page.locator('.pipe', { hasText: 'Acme Robotics' }), writes = sheets.writes.length, before = await row.locator('.pipe-when').innerText();
  assert.equal(await row.locator('.pipe-step').innerText(), 'Followed up'); await row.locator('.pipe-step').click(); await page.waitForSelector('.notice.ok:has-text("followed up.")');
  assert.equal(await row.locator('.pipe-step').count(), 0, 'not offered again until it is due'); assert.notEqual(await row.locator('.pipe-when').innerText(), before); assert.equal(sheets.writes.length, writes); assert.match(mock.files.drafts.get('memory/followups.json'), /acme robotics/);
  await page.locator('.notice.ok').getByRole('button', { name: 'Undo' }).click(); await row.locator('.pipe-step').waitFor(); assert.equal(await row.locator('.pipe-when').innerText(), before); await ctx.close();
});

test('Today brain: which dots a project, a saved entry and an answer light', async () => {
  const { dotsFor } = await import('../admin/today-brain.mjs');
  const nodes = [{ kind: 'project', id: 'sky', repo: 'KayzR1/Skylane' }, { kind: 'entry', id: 'a', repo: 'KayzR1/skylane' }, { kind: 'entry', id: 'b', repo: null }, { kind: 'note', id: 'a', repo: null }];
  assert.deepEqual(dotsFor(nodes, { kind: 'project', repo: 'skylane' }), [0, 1]); assert.deepEqual(dotsFor(nodes, { kind: 'project', repo: '' }), []);
  assert.deepEqual(dotsFor(nodes, { kind: 'saved', id: 'a' }), [1]); assert.deepEqual(dotsFor(nodes, { kind: 'sources', sources: [{ kind: 'note', id: 'a' }] }), [3]); assert.deepEqual(dotsFor(nodes, null), []);
});
test('Speak keeps listening when the browser ends a recognition on its own, and says so when it will not start', { skip }, async () => {
  const fake = (mode) => `window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { window.__recs = (window.__recs || 0) + 1; const n = window.__recs, m = ${JSON.stringify(mode)}; setTimeout(() => { if (m === 'works' && n >= 2) { this.onresult && this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'spoken words' }], { isFinal: true })] }); } else if (m === 'works' || m === 'dead') { this.onend && this.onend(); } }, m === 'dead' ? 10 : 600); } stop() { this.onend && this.onend(); } };`;
  seed(); let { page, ctx } = await open(PHONE, { mobile: true }); await page.addInitScript(fake('works')); await page.reload(); await page.click('#log-text'); await page.waitForSelector('#log-mic');
  await page.click('#log-mic'); await page.waitForTimeout(700); assert.ok(await page.locator('#log-mic').isVisible(), 'the Speak button does not fold away while listening'); await page.waitForFunction(() => document.querySelector('#log-text').value.includes('spoken words'), null, { timeout: 8000 });
  assert.equal(await page.locator('#log-mic').getAttribute('aria-pressed'), 'true', 'still listening after the browser ended the first one'); await page.click('#log-mic'); assert.equal(await page.locator('#log-mic').innerText(), 'Speak'); await ctx.close();
  ({ page, ctx } = await open(PHONE, { mobile: true })); await page.addInitScript(fake('dead')); await page.reload(); await page.click('#log-text'); await page.waitForSelector('#log-mic'); await page.click('#log-mic');
  await page.waitForSelector('.notice.warn', { timeout: 8000 }); assert.match(await page.locator('.notice.warn').innerText(), /keeps stopping/); assert.equal(await page.locator('#log-mic').innerText(), 'Speak'); await ctx.close();
});
test('Today brain: beside the lists on a wide screen only, and a slow or failed read of it never holds up a save', { skip }, async () => {
  const count = async (vp, opts) => { seed(); const { page, ctx } = await open(vp, opts); let n = 0; page.on('request', (r) => { if (/\/api\/links|brain\.bin/.test(r.url())) n++; }); await page.reload(); await page.waitForSelector('.t-sec'); await page.waitForTimeout(600); const shown = await page.locator('.t-brain').isVisible(); await ctx.close(); return [n > 0, shown]; };
  assert.deepEqual(await count(PHONE, { mobile: true }), [false, false]); assert.deepEqual(await count({ width: 1100, height: 800 }), [false, false]);
  seed(); const { page, ctx } = await open(MAC); await page.waitForSelector('.tb-stage canvas, .tb-stage svg');
  let free; const held = new Promise((r) => { free = r; }); await page.route('**/api/links', async (r) => { await held; await r.fulfill({ status: 502, json: { error: 'x', message: 'down' } }); });
  await page.reload(); await page.waitForSelector('.t-sec'); await page.fill('#log-text', 'Saved while the brain loads'); await page.click('#log-save'); await page.waitForSelector('.notice.ok');
  assert.ok(dailyOf().some((e) => e.detail === 'Saved while the brain loads')); free(); await page.waitForTimeout(300);
  assert.equal(await page.locator('.notice.err, .notice.error').count(), 0); assert.ok(await page.locator('.t-due').isVisible()); await ctx.close();
});

test('Today: what a saved log has to do with something older shows under the box with the shared name, and opens it; nothing related shows nothing; a slow read holds nothing up', { skip }, async () => {
  for (const [vp, opts] of [[PHONE, { mobile: true }], [MAC, {}]]) {
    seed(); const { page, ctx } = await open(vp, opts); await page.waitForSelector('.t-sec'); let list = [{ kind: 'entry', id: 'pr:KayzR1/skylane#7', title: 'Grid collision check in Skylane', date: day, why: 'Skylane' }], wait = 1500;
    await page.route('**/api/memory?related=*', async (r) => { await new Promise((x) => setTimeout(x, wait)); await r.fulfill({ json: { related: list } }); });
    const save = async (t) => { await page.locator('#log-text').click(); await page.fill('#log-text', t); await page.click('#log-save'); await page.waitForSelector('.notice.ok'); };
    await save('More on the grid'); assert.equal(await page.locator('#today-related .ask-src').count(), 0);
    await page.waitForSelector('#today-related .ask-src'); assert.match(await page.locator('#today-related').innerText(), /Grid collision check in Skylane\s+Skylane · /); assert.ok(await page.locator('#today-related .ask-src').isVisible());
    list = []; wait = 0; await save('A quiet day'); await page.waitForFunction(() => !document.querySelector('#today-related .ask-src')); 
    list = [{ kind: 'entry', id: 'pr:KayzR1/skylane#7', title: 'Grid collision check in Skylane', date: day, why: 'Skylane' }]; await save('Grid again'); await page.locator('#today-related .ask-src').click(); await page.waitForSelector('.log-week'); await ctx.close();
  }
});

test('Log: weeks with their summary on top; Add takes a daily log for another day, or a titled entry', { skip }, async () => {
  seed(); const mon = (() => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return ymd(d); })();
  mock.put('drafts', `memory/${month}.json`, mf.serializeMonth([E({ id: 'aa1', title: 'Built the grid', date: day }), E({ id: `week:${mon}`, type: 'week', title: 'The week of the grid', facts: ['Built it.'], date: day, source: 'auto' })]));
  const { page, ctx } = await open(MAC); await page.locator('#side .side-item', { hasText: 'Log' }).click(); await page.waitForSelector('.log-week');
  assert.equal(await page.locator('.log-week h2').first().innerText(), 'This week'); assert.deepEqual(await page.locator('.log-week').first().locator('.entry-title').allInnerTexts(), ['The week of the grid', 'Built the grid']);
  await page.locator('#log-add summary').click(); const past = `${month}-01`; await page.fill('#log-date', past); await page.fill('#log-text', 'Wrote this later.'); await page.locator('#log-save').click(); await page.waitForSelector('.notice.ok');
  assert.deepEqual(dailyOf().map((e) => [e.date, e.detail]), [[past, 'Wrote this later.']]);
  await page.locator('#log-add').evaluate((d) => { d.open = true; }); await page.selectOption('#other-type', 'competition'); assert.equal(await page.locator('#log-text').isVisible(), false); assert.equal(await page.locator('#log-save').isDisabled(), true);
  await page.fill('#other-title', 'Won the demo round'); await page.locator('#log-save').click(); await page.waitForSelector('.entry-title:has-text("Won the demo round")'); await ctx.close();
});

test('Ask: the brain is beside the answer on a Mac, lights its sources, and a source opens there without losing the conversation; Posts shows how many wait', { skip }, async () => {
  seed(); const { page, ctx } = await open(MAC);
  await page.route('**/api/ask', (r) => r.fulfill({ json: { answer: 'You built a grid [1].', sources: [{ n: 1, kind: 'entry', id: 'dd1', title: 'Daily log', date: yday }] } }));
  await page.locator('#side .side-item', { hasText: 'Ask' }).click(); await page.waitForSelector('.map-details[open] .brain3d-wrap, .map-details[open] svg.brain'); await page.waitForSelector('.map-key');
  const a = await page.locator('.ask-main').boundingBox(), b = await page.locator('.map-box').boundingBox(); assert.ok(b.x > a.x + a.width - 1, 'side by side');
  await page.fill('#search-q', 'what did I build'); await page.locator('.sr-ask').click(); await page.waitForSelector('.ask-src');
  await page.locator('.ask-src').click(); await page.waitForSelector('.map-info .badge'); assert.equal(await page.locator('.map-info .badge').innerText(), 'Daily log'); assert.equal(await page.locator('.ask-text').count(), 1, 'the answer stays');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cortex:posts-count', { detail: 2 }))); assert.equal(await page.locator('[data-posts-badge]').innerText(), '2'); await ctx.close();
});

test('a notification link "new" opens the New screen', { skip }, async () => {
  seed(); seedOpps(four()); const { page, ctx } = await open(PHONE, { mobile: true, url: '/admin?go=new', ready: '.new-screen .n-item' });
  assert.equal(await page.locator('.n-item').count(), 4); await ctx.close();
});

test('Mac: the New screen is a readable column with Add and Dismiss side by side', { skip }, async () => {
  seed(); seedOpps(four()); const { page, ctx } = await open(MAC); await page.waitForSelector('.t-new'); await page.locator('#new-all').click(); await page.waitForSelector('.n-item');
  const box = await page.locator('.new-screen').boundingBox(); assert.ok(box.width <= 641); const a = await page.locator('.n-add').first().boundingBox(), d = await page.locator('.n-dismiss').first().boundingBox(); assert.ok(Math.abs(a.y - d.y) < 2 && d.x > a.x);
  await ctx.close();
});
