'use strict';
// Talks to your Google Sheet as a service account (a robot login that only sees the sheet you shared with it). The sheet is the one
// copy of your pipeline: it is read fresh each time and edits are written straight into its cells. No packages: the login token is
// signed with Node's own crypto.
const crypto = require('node:crypto');
const { ApiError } = require('./http');
const pf = require('./pipeline-format');

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const ROW_ID = /^(jobs|funding|hackathons)-(\d{1,3})$/;
const setup = (c) => [!c.sheetKey && 'GOOGLE_SERVICE_ACCOUNT_JSON', !c.sheetId && 'PIPELINE_SHEET_ID'].filter(Boolean);
const down = (m, code = 'sheet_error') => new ApiError(502, code, m);

let cached = null, pending = null;
async function token(c) { // parallel calls share one login
  if (!pending) pending = login(c).finally(() => { pending = null; });
  return pending;
}
async function login(c) {
  let key; try { key = JSON.parse(c.sheetKey); if (typeof key.client_email !== 'string' || typeof key.private_key !== 'string') throw new Error(); } catch { throw new ApiError(500, 'misconfigured', 'GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key.'); }
  if (cached && cached.email === key.client_email && cached.until > Date.now() + 60000) return cached.token;
  const now = Math.floor(Date.now() / 1000), enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: key.client_email, scope: SCOPE, aud: c.googleToken, iat: now, exp: now + 3600 })}`;
  let sig; try { sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url'); } catch { throw new ApiError(500, 'misconfigured', 'The private key in GOOGLE_SERVICE_ACCOUNT_JSON could not be used.'); }
  let r; try { r = await fetch(c.googleToken, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }), signal: AbortSignal.timeout(15000) }); } catch { throw down('Could not reach Google.', 'sheet_down'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok || typeof d.access_token !== 'string') throw down('Google did not accept the service account key.', 'sheet_denied');
  cached = { email: key.client_email, token: d.access_token, until: Date.now() + (Number(d.expires_in) || 3000) * 1000 };
  return cached.token;
}
async function call(c, path, body) {
  const t = await token(c); let r;
  try { r = await fetch(`${c.googleApi}/v4/spreadsheets/${encodeURIComponent(c.sheetId)}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${t}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) }); } catch { throw down('Could not reach Google Sheets.', 'sheet_down'); }
  if (r.ok) return r.json();
  if (r.status === 401 || r.status === 403) throw down('Google refused access. Share the sheet with the service account as an Editor.', 'sheet_denied');
  if (r.status === 404) throw down('The sheet was not found. Check PIPELINE_SHEET_ID.', 'sheet_missing');
  if (r.status === 400) throw down('Google could not read the sheet. A tab may have been renamed.', 'sheet_layout');
  throw down('Google Sheets had a problem. Try again.');
}
const range = (tab) => `'${tab}'`; // the whole tab, so a short grid never makes Google refuse a range
const batchGet = (c, ranges, render) => call(c, `/values:batchGet?${ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&')}&valueRenderOption=${render}&majorDimension=ROWS`);

// -> { items, lists, layouts, free } (layouts and free are for writing)
async function read(c) {
  const [vals, forms] = await Promise.all([
    batchGet(c, [...pf.GROUPS.map((g) => range(pf.TABS[g].tab)), range(pf.LISTS_TAB)], 'UNFORMATTED_VALUE'),
    batchGet(c, [range(pf.TABS.hackathons.tab)], 'FORMULA'),
  ]);
  const got = (vals.valueRanges || []).map((v) => v.values || []);
  const items = [], layouts = {}, free = {};
  pf.GROUPS.forEach((g, i) => {
    const layout = pf.layoutOf(g, got[i][0]);
    if (!layout) throw new ApiError(422, 'unreadable', `The "${pf.TABS[g].tab}" tab does not have the columns Cortex expects (Status, and the role or host column).`);
    const r = pf.fromRows(g, got[i], layout, g === 'hackathons' ? ((forms.valueRanges || [])[0] || {}).values || [] : null);
    items.push(...r.items); layouts[g] = layout; free[g] = r.free;
  });
  return { items, lists: pf.listsFrom(got[pf.GROUPS.length]), layouts, free };
}

const pick = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : null);
// b: { op: 'add', group, fields } | { op: 'update', id, was, fields } | { op: 'delete', id, was }. Re-reads the sheet first, writes only the
// cells that change, and refuses if the row is no longer the one you were looking at.
async function change(c, b) {
  forget();
  const now = await read(c);
  const writes = [];
  if (b.op === 'add') {
    if (!pf.GROUPS.includes(b.group)) throw new ApiError(400, 'invalid', 'Unknown group.');
    const fields = pick(b.fields); if (!fields) throw new ApiError(400, 'invalid', 'Missing fields.');
    const lay = now.layouts[b.group], row = now.free[b.group][0];
    if (!row) throw new ApiError(409, 'full', 'That tab has no empty rows left.');
    let clean; try { clean = pf.check(b.group, lay, fields, now.lists); } catch (e) { if (e instanceof pf.Invalid) throw new ApiError(400, 'invalid', e.message); throw e; }
    writes.push(...pf.cellsFor(b.group, lay, row, clean));
  } else if (b.op === 'update' || b.op === 'delete') {
    const m = typeof b.id === 'string' && ROW_ID.exec(b.id);
    if (!m || Number(m[2]) < pf.FIRST_ROW || Number(m[2]) > pf.LAST_ROW) throw new ApiError(400, 'invalid', 'Bad row.');
    const cur = now.items.find((i) => i.id === b.id);
    if (!cur || cur.name !== b.was) throw new ApiError(409, 'conflict', 'That row changed in the sheet since you opened it. Nothing was changed. Refresh and try again.');
    const lay = now.layouts[cur.group];
    if (b.op === 'delete') writes.push(...pf.cellsFor(cur.group, lay, cur.row, Object.fromEntries(pf.writable(cur.group, lay).map((f) => [f, '']))));
    else {
      const fields = pick(b.fields); if (!fields) throw new ApiError(400, 'invalid', 'Missing fields.');
      let clean; try { clean = pf.check(cur.group, lay, { ...cur, ...fields }, now.lists); } catch (e) { if (e instanceof pf.Invalid) throw new ApiError(400, 'invalid', e.message); throw e; }
      writes.push(...pf.cellsFor(cur.group, lay, cur.row, Object.fromEntries(Object.entries(clean).filter(([f, v]) => v !== cur[f]))));
    }
  } else throw new ApiError(400, 'bad_request', 'Unknown change.');
  if (writes.length) await call(c, '/values:batchUpdate', { valueInputOption: 'RAW', data: writes.map((w) => ({ range: w.range, majorDimension: 'ROWS', values: [[w.value]] })) });
  return read(c);
}

// The rows as pieces of memory for Search, Ask and the map. Never an error: with no sheet, or no answer from Google, there are none.
// Remembered for half a minute while this server instance is warm: typing in Search asks for them again and again, and Google need not be asked each time.
// The Pipeline tab itself always reads the sheet fresh, and a change made here forgets what is remembered.
const TTL = 30000; let kept = null;
async function pieces(c) {
  if (setup(c).length) return [];
  if (kept && kept.id === c.sheetId && Date.now() - kept.at < TTL) return kept.items;
  try { const items = (await read(c)).items.map(pf.piece); kept = { id: c.sheetId, at: Date.now(), items }; return items; } catch { return []; }
}
const forget = () => { kept = null; };

module.exports = { setup, read, change, pieces, forget };
