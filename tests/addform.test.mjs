// Run: node --test --test-timeout=90000 tests/addform.test.mjs
// Step 5: the short Add/Edit form on Pipeline (required fields first, the rest under More details, Look up's summary) and the Refresh link, in a real browser.
// Needs Playwright (installed globally here); without it every test is skipped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startMock, startSite, startSheets } from './support.mjs';

const require = createRequire(import.meta.url);
let chromium = null;
for (const where of ['playwright', (() => { try { return `${execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()}/playwright`; } catch { return ''; } })()]) {
  if (chromium || !where) continue;
  try { ({ chromium } = require(where)); } catch { /* not here */ }
}
const skip = chromium ? false : 'Playwright is not installed';
const PHONE = { width: 390, height: 844 }, MAC = { width: 1440, height: 900 };
let mock, sheets, site, browser, gem, asked; const errs = [];
const found = { about: 'A weekend hackathon run by a student club.', link: 'https://example.org/hacks', host: 'Raleigh, NC', starts: '2027-03-06', ends: '2027-03-07', apply_by: '2027-02-12' };

before(async () => {
  if (!chromium) return;
  mock = await startMock(); sheets = await startSheets(); sheets.env(); site = await startSite(mock, { buildDelayMs: 10 });
  gem = await new Promise((done) => { const s = http.createServer((q, r) => { q.resume(); q.on('end', () => { asked++; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(found) }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.org/hacks', title: 'Example Hacks' } }] } }] })); }); }); s.listen(0, '127.0.0.1', () => done(s)); });
  process.env.GEMINI_API_BASE = `http://127.0.0.1:${gem.address().port}`; process.env.GEMINI_API_KEY = 'k';
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); gem?.closeAllConnections(); gem?.close(); await site?.close(); await mock?.close(); await sheets?.close(); delete process.env.GEMINI_API_BASE; delete process.env.GEMINI_API_KEY; });

async function open(vp, mobile) {
  sheets.reset(); asked = 0;
  const ctx = await browser.newContext({ viewport: vp, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage(); page.on('console', (m) => { if (/content security policy/i.test(m.text())) errs.push(m.text()); }); page.on('pageerror', (e) => errs.push(`pageerror ${e.message}`));
  await page.goto(site.url + '/admin'); await page.getByRole('link', { name: 'Sign in with GitHub' }).click(); await page.waitForSelector('.today', { timeout: 8000 });
  await (mobile ? page.locator('#tabbar .tab', { hasText: 'Pipeline' }) : page.locator('#side .side-item', { hasText: 'Pipeline' })).click(); await page.waitForSelector('.pipe');
  return { page, ctx };
}
const openAdd = async (page) => { if (!(await page.locator('.pipe-add[open]').count())) await page.locator('.pipe-add summary').click(); };
const asType = (page, label) => page.locator('.pipe-type').getByRole('button', { name: label, exact: true }).click();
// the fields you can see in the Add form, by label
const visible = (page) => page.evaluate(() => [...document.querySelectorAll('.pipe-add .pipe-form label')].filter((l) => l.offsetParent !== null).map((l) => l.textContent));

test('Add shows only the required fields first, for each of the three types, with More details closed and Save to Pipeline disabled', { skip }, async () => {
  const { page, ctx } = await open(PHONE, true); await openAdd(page);
  assert.deepEqual(await page.locator('.pipe-type button').allInnerTexts(), ['Job', 'Funding', 'Hackathon']);
  assert.deepEqual(await visible(page), ['Company or school', 'Kind'], 'Job: the name and the one other thing the sheet checks');
  await asType(page, 'Funding'); assert.deepEqual(await visible(page), ['Organization', 'Kind']);
  await asType(page, 'Hackathon'); assert.deepEqual(await visible(page), ['Hackathon', 'Starts', 'Ends']);
  for (const t of ['Job', 'Funding', 'Hackathon']) {
    await asType(page, t);
    const more = page.locator('.pipe-add .pipe-more'); assert.equal(await more.getAttribute('aria-expanded'), 'false', t);
    assert.equal(await page.locator('.pipe-add .pipe-more-body').isVisible(), false, t);
    assert.equal(await page.getByRole('button', { name: 'Save to Pipeline' }).isDisabled(), true, t);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.group), { Job: 'jobs', Funding: 'funding', Hackathon: 'hackathons' }[t], 'focus stays on the switch');
  }
  await more_open(page);
  assert.ok((await visible(page)).includes('Host and location') && (await visible(page)).includes('Link'));
  assert.equal(await page.locator('.pipe-add .pipe-more').getAttribute('aria-expanded'), 'true');
  for (const sel of ['.pipe-type button', '.pipe-more', '.pipe-add .pipe-namerow .btn', '.pipe-add .actions .btn', '.pipe-add input[type=text]']) assert.ok((await page.locator(sel).first().boundingBox()).height >= 43.5, `${sel} is a 44px target`);
  await ctx.close();
});
const more_open = (page) => page.locator('.pipe-add .pipe-more').click();

test('Save to Pipeline stays disabled until the name (and for a hackathon, its dates in order) are filled, then saves in the chosen group', { skip }, async () => {
  const { page, ctx } = await open(PHONE, true); await openAdd(page);
  const save = page.getByRole('button', { name: 'Save to Pipeline' });
  assert.equal(await save.isDisabled(), true);
  await page.locator('.pipe-add input[type=text]').first().fill('Example Labs'); assert.equal(await save.isDisabled(), false, 'a job needs only a name (type has a starting value)');
  await asType(page, 'Hackathon'); assert.equal(await page.locator('.pipe-add input[type=text]').first().inputValue(), 'Example Labs', 'typed text is carried across');
  assert.equal(await save.isDisabled(), true, 'a hackathon also needs both dates');
  await page.locator('.pipe-add input[type=date]').nth(0).fill('2027-04-10'); assert.equal(await save.isDisabled(), true);
  await page.locator('.pipe-add input[type=date]').nth(1).fill('2027-04-09'); assert.equal(await save.isDisabled(), true, 'ends before it starts');
  await page.locator('.pipe-add input[type=date]').nth(1).fill('2027-04-11'); assert.equal(await save.isDisabled(), false);
  await page.locator('.pipe-add input[type=text]').first().fill(''); assert.equal(await save.isDisabled(), true, 'a blank name');
  await page.locator('.pipe-add input[type=text]').first().fill('Example Labs Hack'); const w = sheets.writes.length;
  await save.click(); await page.waitForSelector('.notice:has-text("Added")'); assert.ok(sheets.writes.length > w);
  assert.equal(await page.locator('.subtabs [aria-current=page]').innerText(), 'Hackathons', 'you land where it was added');
  assert.ok((await page.locator('.pipe-name').allInnerTexts()).includes('Example Labs Hack'));
  await ctx.close();
});

test('Look up fills only blanks; what it fills under More details shows in a summary and can still be edited before saving', { skip }, async () => {
  const { page, ctx } = await open(PHONE, true); await openAdd(page); await asType(page, 'Hackathon');
  const name = page.locator('.pipe-add input[type=text]').first(); await name.fill('Example Hacks 2027');
  await page.locator('.pipe-add input[type=date]').nth(0).fill('2027-03-01'); // typed by you: Look up must leave it alone
  const before = asked; // the brain on Today may ask for its own embeddings; only the Look up request counts here
  await page.getByRole('button', { name: 'Look up' }).click(); await page.waitForSelector('.pipe-add .pipe-summary dt');
  assert.equal(asked - before, 1);
  assert.deepEqual(await page.locator('.pipe-summary dt').allInnerTexts(), ['Host', 'Apply by', 'Notes', 'Link']);
  assert.match(await page.locator('.pipe-summary').innerText(), /Raleigh, NC[\s\S]*Feb 12, 2027[\s\S]*student club[\s\S]*example\.org\/hacks/);
  assert.equal(await page.locator('.pipe-add input[type=date]').nth(0).inputValue(), '2027-03-01', 'only blanks are filled');
  assert.equal(await page.locator('.pipe-add input[type=date]').nth(1).inputValue(), '2027-03-07');
  assert.equal(await page.locator('.pipe-add .pipe-more').getAttribute('aria-expanded'), 'false', 'More details stays closed');
  assert.equal(await sheets.writes.length, 0, 'nothing is saved by Look up');
  await more_open(page); assert.equal(await page.locator('.pipe-summary').isVisible(), false, 'the real inputs replace the summary');
  const host = page.getByLabel('Host and location'); assert.equal(await host.inputValue(), 'Raleigh, NC'); await host.fill('Durham, NC');
  await more_open(page); assert.match(await page.locator('.pipe-summary').innerText(), /Durham, NC/);
  await page.getByRole('button', { name: 'Save to Pipeline' }).click(); await page.waitForSelector('.notice:has-text("Added")');
  const row = sheets.grids.get('Hackathons').find((r) => r[0] === 'Example Hacks 2027'); assert.ok(row); assert.ok(row.includes('Durham, NC'), 'the edited value was saved');
  await ctx.close();
});

test('Edit uses the same layout and opens More details only when a hidden field has a value', { skip }, async () => {
  const { page, ctx } = await open(MAC);
  await page.locator('.subtabs').getByRole('button', { name: 'Hackathons' }).click(); await page.waitForSelector('.pipe-split .pipe');
  // a row with nothing but a name and dates
  await openAdd(page); await page.locator('.pipe-add input[type=text]').first().fill('Plain Hack');
  await page.locator('.pipe-add input[type=date]').nth(0).fill('2027-06-01'); await page.locator('.pipe-add input[type=date]').nth(1).fill('2027-06-02');
  await page.getByRole('button', { name: 'Save to Pipeline' }).click(); await page.waitForSelector('.notice:has-text("Added")');
  await page.locator('.pipe-head', { hasText: 'Plain Hack' }).click(); await page.waitForSelector('.pipe-side-name:has-text("Plain Hack")');
  await page.getByRole('button', { name: 'Edit' }).click(); await page.waitForSelector('.pipe-side .pipe-form');
  assert.equal(await page.locator('.pipe-side .pipe-type').count(), 0, 'no type switch when editing');
  assert.equal(await page.locator('.pipe-side .pipe-more').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await page.locator('.pipe-side .pipe-form label').evaluateAll((ls) => ls.filter((l) => l.offsetParent).map((l) => l.textContent)), ['Hackathon', 'Starts', 'Ends']);
  assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false, 'an existing row is valid');
  await page.locator('.pipe-side .pipe-form input[type=text]').first().fill(''); assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: 'Cancel' }).click(); await page.waitForSelector('.pipe-side .pipe-fields');
  // a row with host, notes and dates already in it
  await page.locator('.pipe-head', { hasText: 'AlphaHack' }).click(); await page.waitForSelector('.pipe-side-name:has-text("AlphaHack")');
  await page.getByRole('button', { name: 'Edit' }).click(); await page.waitForSelector('.pipe-side .pipe-form');
  assert.equal(await page.locator('.pipe-side .pipe-more').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.pipe-side').getByLabel('Host and location').inputValue(), 'Alpha University, Alphaville, NC');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT', 'the cursor lands in the first field');
  await page.getByRole('button', { name: 'Cancel' }).click();
  // N still opens Add with the cursor in the name
  await page.locator('.pipe-head[aria-current=true]').focus(); await page.keyboard.press('n'); await page.waitForSelector('#pipe-add[open]');
  assert.equal(await page.evaluate(() => document.activeElement.id.endsWith('-name')), true);
  await ctx.close();
});

for (const [label, vp, mobile] of [['390px', PHONE, true], ['1440px', MAC, false]]) {
  test(`Refresh on Pipeline at ${label} reloads the sheet, keeps the open row, and asks before throwing away typed text`, { skip }, async () => {
    const { page, ctx } = await open(vp, mobile);
    await page.locator('.subtabs').getByRole('button', { name: 'Hackathons' }).click(); await page.waitForSelector('.pipe');
    const refresh = page.locator('.pipe-bar').getByRole('button', { name: 'Refresh', exact: true }); assert.equal(await refresh.isVisible(), true); assert.ok((await refresh.boundingBox()).height >= 43.5);
    const g = sheets.grids.get('Hackathons'), copy = [...g[1]]; copy[0] = 'GammaHack'; g.push(copy);
    await page.locator('.pipe-head', { hasText: 'BetaHack' }).click(); await page.waitForSelector('.pipe.open');
    await refresh.click(); await page.waitForSelector('.pipe-head:has-text("GammaHack")', { state: 'attached' });
    assert.match(await page.locator('.pipe.open .pipe-name').innerText(), /BetaHack/, 'the open row stays open');
    // typed text in an edit: Cancel keeps it, Discard reloads
    await (mobile ? page.locator('.pipe.open .pipe-body').getByRole('button', { name: 'Edit' }) : page.locator('.pipe-side').getByRole('button', { name: 'Edit' })).click();
    const box = page.locator('.pipe.open input[type=text], .pipe-side .pipe-form input[type=text]').first(); await box.fill('Changed name');
    await refresh.click(); await page.waitForSelector('#dialog[open]'); await page.getByRole('button', { name: 'Cancel' }).last().click();
    assert.equal(await box.inputValue(), 'Changed name');
    await refresh.click(); await page.waitForSelector('#dialog[open]'); await page.locator('#dialog button:not([value=cancel])').last().click();
    await page.waitForFunction(() => !document.querySelector('.pipe-form')); assert.match(await page.locator('.pipe.open .pipe-name').innerText(), /BetaHack/);
    // typed text in the Add form is protected too
    await openAdd(page); await page.locator('.pipe-add input[type=text]').first().fill('Half typed');
    await refresh.click(); await page.waitForSelector('#dialog[open]'); await page.getByRole('button', { name: 'Cancel' }).last().click();
    assert.equal(await page.locator('.pipe-add input[type=text]').first().inputValue(), 'Half typed');
    await ctx.close();
  });
}

test('no Content Security Policy violations in the add form tests', { skip }, () => { assert.deepEqual(errs, []); });
