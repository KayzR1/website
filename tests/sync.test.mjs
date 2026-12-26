// Run: node --test tests/sync.test.mjs   (fake GitHub and fake Gemini on localhost; no network, no key)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { repoRoot } from './support.mjs';
import { linkedinText } from '../scripts/linkedin.mjs';

const script = path.join(repoRoot, 'scripts', 'sync-projects.mjs');
const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts', 'config.json'), 'utf8'));
const README = `# Notely\n\nNotely is a small app for students who live in iMessage. It pulls due dates out of Canvas and your iCloud calendar, and texts you a reminder the night before. It is written in Python and runs on a single cheap server. You can host it yourself, and the setup takes about ten minutes if you already know how to run a Python script. Every reminder is plain text, so it works on any phone and never needs another app. The code is small, so changing the wording or the time of day is easy to do.\n`;
const ok = (website, readme) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ website, readme }) }] } }] });
const GOOD = ok('Notely texts you the night before something is due. It reads your Canvas deadlines and your calendar, so you never have to check them yourself.', 'imessage reminders for due dates in canvas and icloud, written in python.');

let gh, gem, calls, behave, issues;
const listen = (fn) => new Promise((done) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => done(s)); });
beforeEach(async () => {
  calls = []; issues = []; behave = () => ({ status: 200, body: GOOD });
  gh = await listen((q, r) => {
    if (q.url.endsWith('/readme')) return r.end(README);
    r.setHeader('content-type', 'application/json');
    if (q.url.includes('/issues')) { issues.push(q.method); return r.end(JSON.stringify(q.method === 'POST' ? { html_url: 'https://github.com/KayzR1/website/issues/1' } : [])); }
    r.end(JSON.stringify({ name: 'notely', full_name: 'KayzR1/notely', private: false, fork: false, archived: false, html_url: 'https://github.com/KayzR1/notely', homepage: '' }));
  });
  gem = await listen((q, r) => {
    calls.push(q.url.match(/models\/([^:]+):/)[1]);
    const b = behave(calls.length, calls[calls.length - 1]);
    if (b.hang) return; // never answers
    r.statusCode = b.status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(b.body));
  });
});
afterEach(() => { gh.closeAllConnections(); gem.closeAllConnections(); gh.close(); gem.close(); });

const sync = (extra = {}) => new Promise((done) => execFile(process.execPath, [script], {
  env: { ...process.env, GEMINI_API_KEY: 'test-key', DRY_RUN: '1', ONLY: 'notely', GITHUB_API_URL: `http://127.0.0.1:${gh.address().port}`, GEMINI_API_BASE: `http://127.0.0.1:${gem.address().port}`, GEMINI_RETRY_SCALE: '0.001', ...extra },
}, (err, stdout, stderr) => done({ code: err ? err.code : 0, out: stdout + stderr })));

test('config: gemini-3.6-flash first, gemini-3.8-flash second; 45 s timeout by default', () => {
  assert.deepEqual(cfg.geminiModels, ['gemini-3.6-flash', 'gemini-3.8-flash']);
  assert.match(fs.readFileSync(script, 'utf8'), /GEMINI_TIMEOUT_MS \?\? 45000/);
});

test('the first model is tried first and its answer is used', async () => {
  const r = await sync();
  assert.equal(r.code, 0, r.out); assert.deepEqual(calls, ['gemini-3.6-flash']); assert.match(r.out, /written by gemini-3.6-flash/);
});

test('each model gets one try and at most two retries, then the next model', async () => {
  behave = () => ({ status: 503, body: {} });
  const r = await sync();
  assert.equal(r.code, 1);
  assert.deepEqual(calls, ['gemini-3.6-flash', 'gemini-3.6-flash', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.8-flash']);
  assert.match(r.out, /retry 2 of 2/); assert.doesNotMatch(r.out, /retry 3/);
});

test('a flaky first model recovers on a retry without using the fallback', async () => {
  behave = (n) => (n < 3 ? { status: 429, body: {} } : { status: 200, body: GOOD });
  const r = await sync();
  assert.equal(r.code, 0, r.out); assert.deepEqual(calls, ['gemini-3.6-flash', 'gemini-3.6-flash', 'gemini-3.6-flash']);
});

test('after the first model gives up, the second model is used', async () => {
  behave = (n, model) => (model === 'gemini-3.6-flash' ? { status: 503, body: {} } : { status: 200, body: GOOD });
  const r = await sync();
  assert.equal(r.code, 0, r.out); assert.match(r.out, /used fallback model gemini-3.8-flash/);
});

test('a request that hangs is cut off by the timeout and counts as a retryable failure', async () => {
  behave = () => ({ hang: true });
  const r = await sync({ GEMINI_TIMEOUT_MS: '150' });
  assert.equal(r.code, 1); assert.equal(calls.length, 6); assert.match(r.out, /timeout/);
});

test('a key error stops at once, with no retries and no fallback', async () => {
  behave = () => ({ status: 403, body: {} });
  const r = await sync();
  assert.equal(r.code, 1); assert.equal(calls.length, 1);
});

test('names keep their capitals and only an ordinary first word is lowercase', async () => {
  const r = await sync();
  const line = /README blurb:\n(.*)\n/.exec(r.out)[1];
  assert.equal(line, 'iMessage reminders for due dates in Canvas and iCloud, written in Python.');
  const site = /Website blurb:\n(.*)\n/.exec(r.out)[1];
  assert.match(site, /^Notely texts you.*your Canvas deadlines/);
});

test('an ordinary first word is lowercased, and a name first word is kept', async () => {
  behave = () => ({ status: 200, body: ok('Notely texts you the night before something is due. It reads Canvas for you.', 'Reminders for due dates in canvas.') });
  assert.match((await sync()).out, /README blurb:\nreminders for due dates in Canvas\./);
  behave = () => ({ status: 200, body: ok('Notely texts you the night before something is due. It reads Canvas for you.', 'Canvas due dates sent as texts.') });
  assert.match((await sync()).out, /README blurb:\nCanvas due dates sent as texts\./);
});

test('the prompt asks for plain sentences, what it does before how it is built, and real capitalization', async () => {
  let prompt = '';
  gem.close(); gem = await listen((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { prompt = JSON.parse(b).contents[0].parts[0].text; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(GOOD)); }); });
  await sync();
  assert.match(prompt, /what the project does for the person using it first/i);
  assert.match(prompt, /Short, plain sentences/);
  assert.match(prompt, /iMessage, Canvas, iCloud, Python/);
  assert.doesNotMatch(prompt, /starts lowercase/);
});

test('a real run adds the project marked new, remembers the repo, and saves what it added', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
  const projects = path.join(dir, 'projects.json'), added = path.join(dir, 'added.json');
  fs.copyFileSync(path.join(repoRoot, 'projects.json'), projects);
  const r = await sync({ DRY_RUN: '', PROJECTS_FILE: projects, ADDED_FILE: added });
  assert.equal(r.code, 0, r.out);
  const data = JSON.parse(fs.readFileSync(projects, 'utf8')), entry = data.projects.at(-1);
  assert.equal(entry.slug, 'notely'); assert.equal(entry.new, true); assert.ok(data.known.includes('KayzR1/notely'));
  assert.equal(data.projects.length, JSON.parse(fs.readFileSync(path.join(repoRoot, 'projects.json'), 'utf8')).projects.length + 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(added, 'utf8')).map((e) => e.slug), ['notely']);
  assert.deepEqual(issues, ['GET', 'POST']);
});

test('the issue holds exactly the text the admin copies', async () => {
  const r = await sync();
  const entry = JSON.parse(/Projects\.json entry:\n([\s\S]*)$/m.exec(r.out)[1].split('\nDry run done')[0]);
  const block = /```text\n([\s\S]*?)\n```/.exec(r.out)[1];
  assert.equal(block, linkedinText(entry, 'https://kartavyahirani.com'));
});
