// Test harness: a mock GitHub (OAuth with PKCE and single-use refresh tokens, plus the Contents API)
// and a local server that mounts the real api/ handlers and serves the site with vercel.json headers.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_NOTES = path.join(repoRoot, 'tests', 'fixtures', 'notes'); // three sample notes the tests publish from; the real notes/ folder may be empty or missing
export const gitSha = (text) => { const b = Buffer.from(text); return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };
const rnd = (n = 9) => crypto.randomBytes(n).toString('hex');
// the shape of the real profile README in KayzR1/KayzR1 (the project list sits between markers the update script owns)
export const PROFILE_README = `# Kartavya Hirani

Applied Math + CS @ UNC Chapel Hill ('29).

**Currently:** building Frank and Skylane · exploring defense tech and autonomous drones

### Things I've built
<!-- projects:start -->
- **[Skylane](https://github.com/KayzR1/skylane)**: a project.
<!-- projects:end -->

📫 kartu.hirani@gmail.com · [LinkedIn](https://linkedin.com/in/kartavya-hirani) · [kartavyahirani.com](https://kartavyahirani.com)
`;
export const CLIENT_ID = 'Iv1.mockclient', CLIENT_SECRET = 'mock-client-secret-do-not-leak', ALLOWED = 75103095;

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const readBody = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c).toString('utf8'); };

export async function startMock() {
  const s = {
    files: { site: new Map(), drafts: new Map(), profile: new Map() }, contentsDenied: new Set(), // profile: the KayzR1/KayzR1 repo; contentsDenied: repos the app may not read (GitHub answers 404)
    tokens: new Map(), refresh: new Map(), codes: new Map(), log: [], grants: [],
    runs: [], runId: 1000, dispatches: [], actionsDenied: new Set(), // GitHub Actions: runs are { id, key, status, conclusion } and tests move them along
    user: { id: ALLOWED, login: 'KayzR1' }, accessTtl: 28800, failRevoke: false, onSiteWrite: null, beforeWrite: null, refreshDelayMs: 0,
    writes: () => s.log.filter((l) => l.method === 'PUT' || l.method === 'DELETE'),
    put: (repo, p, text) => s.files[repo].set(p, text),
    expireAccess: () => { for (const t of s.tokens.values()) t.exp = Date.now() - 1000; },
  };
  const issue = (user, ttl) => {
    const at = 'ghu_mock' + rnd(), rt = 'ghr_mock' + rnd();
    s.tokens.set(at, { user, exp: Date.now() + ttl * 1000, revoked: false, rt });
    s.refresh.set(rt, { user, exp: Date.now() + 15897600e3 });
    return { access_token: at, expires_in: ttl, refresh_token: rt, refresh_token_expires_in: 15897600, token_type: 'bearer', scope: '' };
  };
  const authed = (req) => { const t = s.tokens.get((req.headers.authorization || '').replace(/^Bearer /, '')); return t && !t.revoked && t.exp > Date.now() ? t : null; };

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); const send = (st, o, h = {}) => { res.writeHead(st, { 'content-type': 'application/json', ...h }); res.end(o === undefined ? '' : JSON.stringify(o)); };
    try {
      if (u.pathname === '/login/oauth/authorize') {
        if (u.searchParams.get('client_id') !== CLIENT_ID || u.searchParams.get('code_challenge_method') !== 'S256' || !u.searchParams.get('code_challenge')) return send(400, { message: 'bad authorize request' });
        const code = rnd(); s.codes.set(code, { user: s.user, challenge: u.searchParams.get('code_challenge'), redirect: u.searchParams.get('redirect_uri') });
        return send(302, undefined, { location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}` });
      }
      if (u.pathname === '/login/oauth/access_token') {
        const b = JSON.parse(await readBody(req));
        if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET) return send(200, { error: 'incorrect_client_credentials' });
        if (b.grant_type === 'refresh_token') {
          if (s.refreshDelayMs) await new Promise((r) => setTimeout(r, s.refreshDelayMs));
          const r = s.refresh.get(b.refresh_token);
          if (!r || r.exp < Date.now()) return send(200, { error: 'bad_refresh_token' });
          s.refresh.delete(b.refresh_token); // single use, like GitHub
          s.log.push({ method: 'REFRESH' });
          return send(200, issue(r.user, s.accessTtl));
        }
        const c = s.codes.get(b.code); s.codes.delete(b.code); // single use
        const ok = c && c.redirect === b.redirect_uri && b.code_verifier && crypto.createHash('sha256').update(b.code_verifier).digest('base64url') === c.challenge;
        return send(200, ok ? issue(c.user, s.accessTtl) : { error: 'bad_verification_code' });
      }
      if (u.pathname === '/user') { const t = authed(req); return t ? send(200, t.user) : send(401, { message: 'Bad credentials' }); }
      let m;
      if ((m = u.pathname.match(/^\/applications\/([^/]+)\/grant$/)) && req.method === 'DELETE') {
        const want = 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
        if (req.headers.authorization !== want || m[1] !== CLIENT_ID) return send(401, { message: 'bad app credentials' });
        if (s.failRevoke) return send(500, { message: 'boom' });
        const b = JSON.parse(await readBody(req)); const t = s.tokens.get(b.access_token);
        if (!t) return send(404, { message: 'Not Found' });
        for (const [k, v] of s.tokens) if (v.user === t.user) v.revoked = true;
        for (const [k, v] of s.refresh) if (v.user === t.user) s.refresh.delete(k);
        s.grants.push(b.access_token.slice(0, 8)); return send(204);
      }
      if ((m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows\/([^/]+)\/(runs|dispatches)$/))) {
        const repoName = `${m[1]}/${m[2]}`, key = `${repoName}/${m[3]}`;
        s.log.push({ method: req.method, repo: repoName, path: `actions/${m[3]}/${m[4]}` });
        if (!authed(req)) return send(401, { message: 'Bad credentials' });
        if (s.actionsDenied.has(repoName)) return send(403, { message: 'Resource not accessible by integration' });
        if (!['KayzR1/website/sync-projects.yml', 'KayzR1/KayzR1/update-readme.yml', 'KayzR1/website-drafts/memory-capture.yml', 'KayzR1/website-drafts/find.yml'].includes(key)) return send(404, { message: 'Not Found' });
        if (m[4] === 'runs') {
          if (u.searchParams.get('branch') !== 'main') return send(200, { workflow_runs: [] });
          const n = Number(u.searchParams.get('per_page') || 30);
          return send(200, { workflow_runs: s.runs.filter((r) => r.key === key).reverse().slice(0, n).map((r) => ({ id: r.id, status: r.status, conclusion: r.conclusion, html_url: 'https://evil.example/not-used' })) });
        }
        const b = JSON.parse((await readBody(req)) || '{}');
        if (req.method !== 'POST' || b.ref !== 'main' || Object.keys(b).length !== 1) return send(422, { message: 'Unexpected dispatch body' });
        s.runs.push({ id: ++s.runId, key, status: 'queued', conclusion: null }); s.dispatches.push(key);
        return send(204);
      }
      if ((m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/))) {
        const repoName = `${m[1]}/${m[2]}`; const p = decodeURIComponent(m[3]);
        s.log.push({ method: req.method, repo: repoName, path: p });
        if (!authed(req)) return send(401, { message: 'Bad credentials' });
        const key = repoName === 'KayzR1/website' ? 'site' : repoName === 'KayzR1/website-drafts' ? 'drafts' : repoName === 'KayzR1/KayzR1' ? 'profile' : null;
        if (!key || s.contentsDenied.has(repoName)) return send(404, { message: 'Not Found' });
        const files = s.files[key];
        if (req.method === 'GET') {
          if (files.has(p)) { const t = files.get(p); return send(200, { type: 'file', name: path.basename(p), path: p, sha: gitSha(t), content: Buffer.from(t).toString('base64').replace(/(.{60})/g, '$1\n') }); }
          const kids = [...files.keys()].filter((k) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/'));
          if (!kids.length) return send(404, { message: 'Not Found' });
          return send(200, kids.map((k) => ({ type: 'file', name: path.basename(k), path: k, sha: gitSha(files.get(k)) })));
        }
        const b = JSON.parse(await readBody(req));
        if (key === 'site' && b.branch && b.branch !== 'main') return send(422, { message: 'bad branch' });
        if (s.beforeWrite) s.beforeWrite(key, p); // lets a test change the file between the server's read and its write
        const has = files.has(p), cur = has ? gitSha(files.get(p)) : null;
        if (req.method === 'PUT') {
          if (has && !b.sha) return send(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
          if (has && b.sha !== cur) return send(409, { message: `${p} does not match ${cur}` });
          if (!has && b.sha) return send(422, { message: 'sha given for a missing file' });
          const bytes = Buffer.from(b.content, 'base64'); const text = p.includes('/img/') ? bytes : bytes.toString('utf8'); files.set(p, text); // pictures stay binary
          if (key === 'site' && (p.startsWith('notes/') || p.startsWith('projects/') || p === 'projects.json' || p === 'home.json') && s.onSiteWrite) s.onSiteWrite();
          return send(has ? 200 : 201, { content: { sha: gitSha(text), path: p } });
        }
        if (req.method === 'DELETE') {
          if (!has) return send(404, { message: 'Not Found' });
          if (b.sha !== cur) return send(409, { message: `${p} does not match ${cur}` });
          files.delete(p);
          if (key === 'site' && (p.startsWith('notes/') || p.startsWith('projects/') || p === 'projects.json' || p === 'home.json') && s.onSiteWrite) s.onSiteWrite();
          return send(200, { commit: {} });
        }
      }
      send(404, { message: 'Not Found' });
    } catch (e) { send(500, { message: String(e) }); }
  });
  const port = await listen(srv);
  s.url = `http://127.0.0.1:${port}`; s.close = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); });
  for (const f of fs.readdirSync(FIXTURE_NOTES).filter((f) => f.endsWith('.md'))) s.put('site', `notes/${f}`, fs.readFileSync(path.join(FIXTURE_NOTES, f), 'utf8')); // not the real notes: you can delete all of those
  s.put('site', 'projects.json', fs.readFileSync(path.join(repoRoot, 'projects.json'), 'utf8'));
  s.put('site', 'home.json', fs.readFileSync(path.join(repoRoot, 'home.json'), 'utf8'));
  s.put('profile', 'README.md', PROFILE_README);
  return s;
}

const MIME = { '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain' };

export async function startSite(mock, { buildDelayMs = 300 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  fs.cpSync(repoRoot, dir, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|tests)([\\/]|$)/.test(p) });
  const vercel = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
  const headerRules = vercel.headers.map((h) => ({ re: new RegExp('^' + h.source.replace('(.*)', '.*') + '$'), headers: h.headers }));
  const handlers = { admin: require('../api/admin.js'), notes: require('../api/notes.js'), projects: require('../api/projects.js'), images: require('../api/images.js'), sync: require('../api/sync.js'), home: require('../api/home.js'), memory: require('../api/memory.js'), posts: require('../api/posts.js'), search: require('../api/search.js'), ask: require('../api/ask.js'), links: require('../api/links.js'), auth: require('../api/auth/[action].js') };

  let building = null, again = false;
  const rebuildNow = () => { // what the Build pages workflow does: the sources on GitHub, then scripts/build.mjs
    for (const sub of ['notes', 'projects']) {
      if (!fs.existsSync(path.join(dir, sub))) continue;
      for (const f of fs.readdirSync(path.join(dir, sub)).filter((f) => f.endsWith('.md'))) fs.unlinkSync(path.join(dir, sub, f));
      fs.rmSync(path.join(dir, sub, 'img'), { recursive: true, force: true });
    }
    for (const [p, t] of mock.files.site) if (p.startsWith('notes/') || p.startsWith('projects/') || p === 'projects.json' || p === 'home.json') { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), t); }
    execFileSync('node', ['scripts/build.mjs'], { cwd: dir, stdio: 'pipe' });
  };
  const rebuild = () => {
    if (building) { again = true; return; }
    building = setTimeout(() => { building = null; rebuildNow(); if (again) { again = false; rebuild(); } }, buildDelayMs);
  };
  mock.onSiteWrite = rebuild;

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    const route = p === '/admin' || p === '/admin/' ? handlers.admin : p.startsWith('/api/auth/') ? handlers.auth : p === '/api/notes' ? handlers.notes : p === '/api/projects' ? handlers.projects : p === '/api/sync' ? handlers.sync : p === '/api/home' ? handlers.home : p === '/api/memory' ? handlers.memory : p === '/api/posts' ? handlers.posts : p === '/api/search' ? handlers.search : p === '/api/ask' ? handlers.ask : p === '/api/links' ? handlers.links : p === '/api/images' ? handlers.images : null;
    if (route) return route(req, res);
    let file = path.join(dir, decodeURIComponent(p === '/' ? '/index.html' : p));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const h = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' };
    for (const r of headerRules) if (r.re.test(p)) for (const x of r.headers) h[x.key] = x.value;
    res.writeHead(200, h); res.end(fs.readFileSync(file));
  });
  const port = await listen(srv);
  const site = { url: `http://127.0.0.1:${port}`, dir, origin: `http://127.0.0.1:${port}`, rebuildNow, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) };
  const secret = crypto.randomBytes(32).toString('base64');
  Object.assign(process.env, {
    ADMIN_SITE_ORIGIN: site.origin, ADMIN_GITHUB_API: mock.url, ADMIN_GITHUB_WEB: mock.url,
    GITHUB_APP_CLIENT_ID: CLIENT_ID, GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET, SESSION_SECRET: secret, ALLOWED_GITHUB_USER_ID: String(ALLOWED),
  });
  site.secret = secret;
  return site;
}

// A minimal cookie jar (Node's fetch has none).
export class Jar {
  constructor() { this.c = new Map(); }
  take(res) { for (const line of res.headers.getSetCookie()) { const [kv, ...attrs] = line.split(';'); const i = kv.indexOf('='); const name = kv.slice(0, i).trim(), val = kv.slice(i + 1).trim(); const dead = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)); dead ? this.c.delete(name) : this.c.set(name, val); } }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  get(name) { return this.c.get(name); }
}
export async function signIn(site, mock, jar = new Jar()) {
  let r = await fetch(`${site.url}/api/auth/login`, { redirect: 'manual', headers: { cookie: jar.header() } }); jar.take(r);
  const authorize = r.headers.get('location');
  r = await fetch(authorize, { redirect: 'manual' });
  const callback = r.headers.get('location');
  r = await fetch(callback, { redirect: 'manual', headers: { cookie: jar.header() } }); jar.take(r);
  return { jar, res: r, authorize, callback };
}
export const api = (site, jar, p, body, extra = {}) => fetch(`${site.url}${p}`, body === undefined
  ? { headers: { cookie: jar.header(), ...extra } }
  : { method: 'POST', headers: { cookie: jar.header(), origin: site.origin, 'content-type': 'application/json', 'x-admin': '1', ...extra }, body: JSON.stringify(body) });

// A pretend Google: the token endpoint (it checks the signed login with the matching public key) and the Sheets values API, over
// grids you can edit. Cells hold values; `formulas` holds the text of a formula cell (the grid holds its result). Like the real
// sheet, "Follow up by" on the jobs and funding tabs is worked out from Status and Date sent whenever something is written.
export const SHEET_ID = 'sheet-test-1';
export const CALENDAR_ID = 'cortex-cal@group.calendar.google.com';
export const serial = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000) + 25569;
export async function startSheets() {
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = JSON.stringify({ type: 'service_account', client_email: 'robot@test-project.iam.gserviceaccount.com', private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const grids = new Map(), formulas = new Map();
  const m = { events: new Map(), calls: [], key, grids, formulas, tokens: 0, reads: 0, writes: [], deny: false, rawOnly: true };
  const colOf = (s) => s.charCodeAt(0) - 65;
  const parse = (r) => { const w = /^'(.+)'$/.exec(r); if (w) return { tab: w[1], c1: 0, r1: 1, c2: 25, r2: 100000 }; const x = /^'(.+)'!([A-Z])(\d+)(?::([A-Z])(\d+))?$/.exec(r); if (!x) return null; return { tab: x[1], c1: colOf(x[2]), r1: Number(x[3]), c2: x[4] ? colOf(x[4]) : colOf(x[2]), r2: x[5] ? Number(x[5]) : Number(x[3]) }; };
  const recalc = (tab) => {
    const g = grids.get(tab), head = g[0] || []; const low = head.map((v) => String(v).toLowerCase());
    const s = low.indexOf('date sent'), d = low.indexOf('follow up by'), st = low.indexOf('status'); if (s < 0 || d < 0 || tab === 'Hackathons') return;
    for (let r = 1; r < g.length; r++) { const row = g[r]; if (!row) continue; row[d] = typeof row[s] === 'number' && row[st] === 'Sent' ? row[s] + 14 : ''; }
  };
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let body = ''; for await (const ch of req) body += ch;
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/token') {
      const jwt = new URLSearchParams(body).get('assertion') || ''; const [h, p, sig] = jwt.split('.');
      const ok = sig && crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(pair.publicKey, sig, 'base64url');
      const claims = ok ? JSON.parse(Buffer.from(p, 'base64url').toString()) : {};
      if (!ok || claims.iss !== 'robot@test-project.iam.gserviceaccount.com' || !['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/calendar.events'].includes(claims.scope) || claims.aud !== `${m.url}/token`) return send(400, { error: 'invalid_grant' });
      m.tokens++; return send(200, { access_token: 'tok-1', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer tok-1' || m.deny) return send(403, { error: { status: 'PERMISSION_DENIED' } });
    const ce = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([a-v0-9]+))?$/.exec(u.pathname);
    if (ce) { // a made-up Google Calendar: events by id, only the calls Cortex makes
      if (decodeURIComponent(ce[1]) !== CALENDAR_ID) return send(404, { error: { status: 'NOT_FOUND' } });
      const ev = m.events, id = ce[2], b = body ? JSON.parse(body) : {}; m.calls.push(`${req.method} ${id || ''}`.trim());
      if (req.method === 'GET') return send(200, { items: [...ev.values()].filter((e) => e.status !== 'cancelled' && e.extendedProperties?.private?.cortex === u.searchParams.get('privateExtendedProperty').split('=')[1]) });
      if (req.method === 'POST') { if (ev.has(b.id)) return send(409, {}); ev.set(b.id, b); return send(200, b); }
      if (req.method === 'PATCH') { if (!ev.has(id)) return send(404, {}); ev.set(id, { ...ev.get(id), ...b }); return send(200, ev.get(id)); }
      if (req.method === 'DELETE') { if (!ev.has(id)) return send(404, {}); ev.set(id, { ...ev.get(id), status: 'cancelled' }); res.writeHead(204); return res.end(); }
    }
    const mm = /^\/v4\/spreadsheets\/([^/]+)\/values:(batchGet|batchUpdate)$/.exec(u.pathname);
    if (!mm) return send(404, {}); if (mm[1] !== SHEET_ID) return send(404, { error: { status: 'NOT_FOUND' } });
    if (mm[2] === 'batchGet') {
      m.reads++; const formulaMode = u.searchParams.get('valueRenderOption') === 'FORMULA'; const out = [];
      for (const r of u.searchParams.getAll('ranges')) {
        const p = parse(r); if (!p || !grids.has(p.tab)) return send(400, { error: { status: 'INVALID_ARGUMENT' } });
        const g = grids.get(p.tab); const rows = [];
        for (let i = p.r1; i <= p.r2 && i <= g.length; i++) { const row = []; for (let c = p.c1; c <= p.c2; c++) { const f = formulaMode && formulas.get(`${p.tab}!${c},${i}`); row.push(f || ((g[i - 1] || [])[c] ?? '')); } while (row.length && row[row.length - 1] === '') row.pop(); rows.push(row); }
        while (rows.length && !rows[rows.length - 1].length) rows.pop();
        out.push({ range: r, majorDimension: 'ROWS', values: rows });
      }
      return send(200, { spreadsheetId: SHEET_ID, valueRanges: out });
    }
    const b = JSON.parse(body); if (m.rawOnly && b.valueInputOption !== 'RAW') return send(400, { error: { status: 'INVALID_ARGUMENT' } });
    const tabs = new Set();
    for (const d of b.data) { const p = parse(d.range); if (!p || !grids.has(p.tab)) return send(400, {}); const g = grids.get(p.tab); while (g.length < p.r1) g.push([]); g[p.r1 - 1][p.c1] = d.values[0][0]; formulas.delete(`${p.tab}!${p.c1},${p.r1}`); tabs.add(p.tab); m.writes.push({ range: d.range, value: d.values[0][0] }); }
    for (const t of tabs) recalc(t);
    return send(200, { totalUpdatedCells: b.data.length });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); m.url = `http://127.0.0.1:${srv.address().port}`;
  m.close = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); });
  m.env = () => Object.assign(process.env, { ADMIN_GOOGLE_API: m.url, ADMIN_GOOGLE_TOKEN: `${m.url}/token`, GOOGLE_SERVICE_ACCOUNT_JSON: key, PIPELINE_SHEET_ID: SHEET_ID });
  m.calEnv = () => Object.assign(process.env, { GOOGLE_CALENDAR_ID: CALENDAR_ID, ADMIN_CALENDAR_API: `${m.url}/calendar/v3` });
  m.reset = () => { m.events = new Map(); m.calls = []; m.tokens = 0; m.reads = 0; m.writes = []; m.deny = false; seed(m); };
  seed(m);
  return m;
}
// Made-up rows in the layout of the real workbook (the first cell of the jobs tab holds a stray number, like the real one).
function seed(m) {
  const jobsHead = [3, 'Role / program', 'Type', 'Applied via', 'Status', 'Date sent', 'Days since sent', 'Follow up by', 'Contact', 'Next step', 'Notes', 'Check this'];
  const mk = (head, rows, total = 200) => [head, ...rows, ...Array.from({ length: total - 1 - rows.length }, () => [])];
  const job = (name, role, type, via, status, sent, contact, next, notes, check) => [name, role, type, via, status, sent ? serial(sent) : '', '', status === 'Sent' && sent ? serial(sent) + 14 : '', contact, next, notes, check];
  m.grids.set('Internships and jobs', mk(jobsHead, [
    job('Acme Robotics (YC S25)', 'Summer 2027 internship', 'Internship', 'YC Work at a Startup', 'Sent', '2026-12-22', 'Dana', 'Follow up if no reply', 'No reply yet', 'Any reply?'),
    job('Birch Labs', 'Undergrad research, drones (unpaid)', 'Research', 'Email', 'In talks', '2026-12-18', 'Prof. Lee', 'Wait for a new call time', 'Email linked Skylane', ''),
    job('Cedar AI (YC W24)', 'Growth intern', 'Internship', 'YC Work at a Startup', 'Withdrawn', '2026-12-11', '', 'Nothing, closed', 'Window ended', 'Approximate date'),
  ]));
  m.grids.set('Frank and funding', mk(jobsHead.map((v, i) => (i === 0 ? 'Organization' : v)), [
    job('Fund One', 'Founder grant', 'Funding', '', 'Sent', '', '', 'Wait for a reply', 'For Frank, now on hold', 'Did you submit it? Add the date'),
  ]));
  const hh = ['Hackathon', 'Host and location', 'Starts', 'Ends', 'Status', 'Date applied', 'Days to event', 'Apply by', 'Contact', 'Next step', 'Notes', 'Travel money', 'Team', 'Check this', 'Link'];
  const hack = (name, host, s, e, status, applied, by, contact, next, notes, travel, team, check, link) => [name, host, serial(s), serial(e), status, applied ? serial(applied) : '', '', by ? serial(by) : '', contact, next, notes, travel, team, check, 'Portal'];
  m.grids.set('Hackathons', mk(hh, [
    hack('AlphaHack', 'Alpha University, Alphaville, NC', '2027-01-22', '2027-01-24', 'Sent', '2026-12-23', '2027-01-03', 'team@alpha.example', 'Wait for a reply', 'Applied with a.b@example.edu', 'None', 'Up to 4', 'Applying with anyone?'),
    hack('BetaHack', 'Beta Institute, Betaburg, GA', '2027-01-22', '2027-01-23', 'Sent', '2026-12-29', '', '', 'Wait for a reply', '', '', '', 'Same weekend as AlphaHack'),
    hack('GammaHack', 'Gamma College, CA', '2027-02-12', '2027-02-14', 'Rejected', '2026-11-01', '2026-11-01', '', 'Nothing, closed', '', '', '', ''),
  ]));
  m.formulas.clear();
  m.formulas.set('Hackathons!14,2', '=HYPERLINK("https://apply.alpha.example","Portal")'); m.formulas.set('Hackathons!14,3', '=HYPERLINK("https://beta.example/","Site")');
  m.grids.set('Lists', [['Status', 'Type', 'Applied via', 'Next step'], ['Not started', 'Internship', 'YC Work at a Startup', 'Follow up if no reply'], ['Not confirmed', 'Job', 'Email', 'Wait for a reply'], ['Sent', 'Research', 'LinkedIn', 'Nothing, closed'], ['In talks', 'Fellowship', '', 'Wait for a new call time'], ['Interview', 'Funding', '', ''], ['Offer', 'Other', '', ''], ['Rejected'], ['Withdrawn']]);
}
