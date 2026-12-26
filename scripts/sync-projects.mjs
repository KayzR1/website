// Hourly job: find new public, non-fork repos, have Gemini write both blurbs from
// the repo's README, open an issue with LinkedIn text, and append to projects.json.
// Never touches an existing entry. Anything that fails is skipped and retried next run.
//
// Env: GEMINI_API_KEY (required), GITHUB_TOKEN (recommended)
//      DRY_RUN=1   -> print what would happen; write nothing, open no issue
//      ONLY=a,b    -> only these repo names. Skips the "already known/hidden" check,
//                     so it works on hidden repos. Still refuses private, fork, archived.
// Gemini: tries cfg.geminiModels in order. Each model gets one try plus at most 2 retries on
// 429/500/503 or a timeout (waits 2s, 5s), each try capped at 45 s. A key error (401/403) stops at once.
// Hourly runs skip quietly when nothing could be written. A dry run that produces no
// blurbs exits 1 so the run shows red. Missing GEMINI_API_KEY: warn and exit 0 (dry run: fail).
//      PROJECTS_FILE=path -> alternate projects.json (tests)
//      ADDED_FILE=path    -> also save what was added, so the workflow can re-apply it on a newer main if the push is rejected
// New entries are marked "new" until you click Reviewed in /admin. Repos that are hidden or deleted there stay in "known" and are never re-added.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { linkedinText } from './linkedin.mjs';

const projectsFormat = createRequire(import.meta.url)('../api/_lib/projects-format.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const file = process.env.PROJECTS_FILE || path.join(root, 'projects.json');
const DRY = !!process.env.DRY_RUN;
const GH = process.env.GITHUB_API_URL || 'https://api.github.com';
const GEMINI = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
const ghHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'projects-sync', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };

const gh = async (p, init = {}) => {
  const r = await fetch(p.startsWith('http') ? p : GH + p, { ...init, headers: { ...ghHeaders, ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`GitHub ${r.status} ${p}`);
  return r;
};

async function listRepos() {
  if (process.env.ONLY) {
    return Promise.all(process.env.ONLY.split(',').map(async (n) => (await gh(`/repos/${cfg.owner}/${n.trim()}`)).json()));
  }
  const all = [];
  for (let page = 1; ; page++) {
    const rows = await (await gh(`/users/${cfg.owner}/repos?type=owner&per_page=100&sort=created&direction=asc&page=${page}`)).json();
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}

// A README counts as real if, after dropping badges, images, code fences, HTML and
// markdown syntax, it still has a few sentences of prose.
function realReadme(text) {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[#>\-*+\s|=_`]+/gm, ' ').replace(/\s+/g, ' ').trim();
  return prose.split(' ').length >= 40 && prose.length >= 250;
}

async function readme(repo) {
  const r = await fetch(`${GH}/repos/${repo.full_name}/readme`, { headers: { ...ghHeaders, Accept: 'application/vnd.github.raw+json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status} readme ${repo.full_name}`);
  return r.text();
}

const examples = (projects) => projects.map((p) => `Project: ${p.name}\nwebsite: ${p.website}\nreadme: ${p.readme}`).join('\n\n');

const RETRY_WAITS = [2000, 5000].map((ms) => ms * Number(process.env.GEMINI_RETRY_SCALE ?? 1));
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS ?? 45000);
const RETRYABLE = new Set([429, 500, 503]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GeminiError extends Error { constructor(msg, { retryable = false, auth = false } = {}) { super(msg); this.retryable = retryable; this.auth = auth; } }

async function callOnce(model, prompt) {
  let r;
  try {
    r = await fetch(`${GEMINI}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: { type: 'OBJECT', properties: { website: { type: 'STRING' }, readme: { type: 'STRING' } }, required: ['website', 'readme'] },
        },
      }),
    });
  } catch (e) {
    throw new GeminiError(e.name === 'TimeoutError' ? 'timeout' : 'network error', { retryable: true }); // never log e itself
  }
  if (!r.ok) throw new GeminiError(`HTTP ${r.status}`, { retryable: RETRYABLE.has(r.status), auth: r.status === 401 || r.status === 403 }); // body deliberately not logged
  try { return await r.json(); } catch { throw new GeminiError('timeout', { retryable: true }); }
}

// Names that the README capitalizes: anything with a capital inside the word (iMessage, macOS), and
// plain Capitalized words that show up capitalized in the middle of a sentence (Canvas, Python).
function nameMap(text) {
  const names = new Map(), lower = new Set();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*/g)) {
    const w = m[0], before = text.slice(Math.max(0, m.index - 3), m.index);
    if (w === w.toLowerCase()) { lower.add(w); continue; }
    if (/[a-z0-9][A-Z]|^[A-Z]{2,}$/.test(w) && w.length > 1) names.set(w.toLowerCase(), w);
    else if (/^[A-Z][a-z]+$/.test(w) && /[a-z,;:)] $/.test(before)) names.set(w.toLowerCase(), w);
  }
  for (const w of lower) if (names.get(w) && /^[A-Z][a-z]+$/.test(names.get(w))) names.delete(w); // also used as an ordinary word
  return names;
}
function fixCase(line, names, { lowerFirst = false } = {}) {
  const out = line.replace(/[A-Za-z][A-Za-z0-9]*/g, (w) => names.get(w.toLowerCase()) ?? w);
  const first = /^[A-Za-z][A-Za-z0-9]*/.exec(out)?.[0];
  if (!lowerFirst || !first || names.has(first.toLowerCase()) || /[A-Z].*[A-Z]|[a-z0-9][A-Z]/.test(first) || /^[A-Z]+$/.test(first)) return out;
  return out[0].toLowerCase() + out.slice(1);
}

function parseBlurbs(json, sourceText) {
  let out;
  try { out = JSON.parse(json.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '{}'); } catch { throw new GeminiError('reply was not valid JSON'); }
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const website = clean(out.website), line = clean(out.readme);
  if (website.length < 40 || website.length > 700 || line.length < 30 || line.length > 400) throw new GeminiError('blurb has an odd length');
  if (/[<>`*\[\]]|try it live/i.test(website + line) || !/[.!?]$/.test(website) || !/[.!?]$/.test(line)) throw new GeminiError('blurb has markup or a wrong ending');
  const names = nameMap(sourceText);
  return { website: fixCase(website, names), readme: fixCase(line, names, { lowerFirst: true }) };
}

// one model: up to 2 retries with growing waits. Returns blurbs or throws GeminiError.
async function withRetries(model, prompt, sourceText) {
  for (let attempt = 0; ; attempt++) {
    try {
      return parseBlurbs(await callOnce(model, prompt), sourceText);
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      if (!e.retryable || attempt >= RETRY_WAITS.length) throw e;
      console.log(`  ${model}: ${e.message}, retry ${attempt + 1} of ${RETRY_WAITS.length} in ${RETRY_WAITS[attempt] / 1000}s`);
      await sleep(RETRY_WAITS[attempt]);
    }
  }
}

async function gemini(repo, text, projects) {
  const prompt = `You write short project blurbs for a student's personal website and GitHub profile.

Below are the author's existing blurbs. Match their voice, length, sentence rhythm and plainness exactly. Each project has two: "website" (2-4 plain sentences, first person only if the examples do) and "readme" (one dense line that ends with a period).

How to write them:
- Say what the project does for the person using it first. Say how it is built after that, if at all.
- Short, plain sentences.
- Keep the normal capitalization of names and products exactly as the README writes them (iMessage, Canvas, iCloud, Python, GitHub, macOS). Only an ordinary first word of the "readme" line starts with a lowercase letter; if it starts with a name, keep the name as it is.

${examples(projects)}

Now write both blurbs for the new project "${repo.name}" using ONLY facts stated in its README below. Do not invent features, numbers, technologies, awards or links. If the README does not say something, leave it out. Do not mention a live demo or "Try it live" (a link is added separately). No markdown, no HTML, no emoji, no hype words. Do not start with the project name followed by a dash.

README:
"""
${text.slice(0, 20000)}
"""`;
  const failures = [];
  for (const model of cfg.geminiModels) {
    try {
      const blurbs = await withRetries(model, prompt, text);
      if (failures.length) console.log(`  used fallback model ${model}`);
      return { ...blurbs, model };
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      console.log(`  ${model} failed: ${e.message}`);
      failures.push(`${model}: ${e.message}`);
      if (e.auth) break; // a bad key fails on every model
    }
  }
  const err = new Error(`Gemini gave no blurbs (${failures.join('; ')})`);
  err.gemini = true;
  throw err;
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const liveOf = (h) => { try { const u = new URL(h); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } };

function issueFor(p) {
  return {
    title: `New project added: ${p.name}`,
    body: `<!-- auto-project:${p.repo} -->\n${p.name} was added to kartavyahirani.com and your GitHub profile.\n\n### LinkedIn post (copy and paste)\n\n\`\`\`text\n${linkedinText(p, cfg.origin)}\n\`\`\`\n\nEdit the wording any time in \`projects.json\`. It will not be rewritten.`,
  };
}

async function ensureIssue(p) {
  const [owner, name] = cfg.siteRepo.split('/');
  for (let page = 1; page <= 5; page++) {
    const rows = await (await gh(`/repos/${owner}/${name}/issues?state=all&per_page=100&page=${page}`)).json();
    if (rows.some((i) => !i.pull_request && i.body?.includes(`<!-- auto-project:${p.repo} -->`))) return 'existing';
    if (rows.length < 100) break;
  }
  const r = await gh(`/repos/${owner}/${name}/issues`, { method: 'POST', body: JSON.stringify(issueFor(p)), headers: { 'Content-Type': 'application/json' } });
  return (await r.json()).html_url;
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    const msg = 'GEMINI_API_KEY is not set. Add it under Settings > Secrets and variables > Actions.';
    if (DRY) throw new Error(msg);
    return console.log(`::warning::${msg} Nothing was checked.`);
  }
  if (DRY && !process.env.ONLY) throw new Error('A dry run needs a repo name');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const known = new Set([...data.known, ...data.projects.map((p) => p.repo).filter(Boolean)].map((s) => s.toLowerCase()));
  const skip = (r) => r.private ? 'private' : r.fork ? 'a fork' : r.archived ? 'archived' : !process.env.ONLY && known.has(r.full_name.toLowerCase()) ? 'already known' : null;
  const fresh = [];
  for (const r of await listRepos()) {
    const why = skip(r);
    if (!why) fresh.push(r); else if (process.env.ONLY) console.log(`${r.name}: not eligible, it is ${why}`);
  }
  if (!fresh.length) { if (DRY) throw new Error('Dry run produced no blurbs: no eligible repo.'); return console.log('No new repos.'); }
  console.log(`New candidates: ${fresh.map((r) => r.name).join(', ')}`);

  let outage = false;
  const added = [];
  for (const repo of fresh) {
    if (outage) { console.log(`${repo.name}: skipped, Gemini is down, will retry`); continue; }
    try {
      const text = await readme(repo);
      if (!text || !realReadme(text)) { console.log(`${repo.name}: no real README yet, will retry`); continue; }
      const blurbs = await gemini(repo, text, data.projects);
      const live = liveOf(repo.homepage || '');
      const entry = { slug: slugify(repo.name), name: repo.name, repo: repo.full_name, url: repo.html_url, live, website: blurbs.website, readme: blurbs.readme };
      if (data.projects.some((p) => p.slug === entry.slug)) entry.slug += '-2';
      if (DRY) { console.log(`\n===== DRY RUN: ${repo.name}, written by ${blurbs.model} (nothing is saved) =====\n\nWebsite blurb:\n${entry.website}${entry.live ? ` Try it live (${entry.live}).` : ''}\n\nREADME blurb:\n${entry.readme}\n\nIssue title:\n${issueFor(entry).title}\n\nIssue body (LinkedIn text is in the code block):\n${issueFor(entry).body}\n\nProjects.json entry:\n${JSON.stringify(entry, null, 2)}`); added.push(entry); continue; }
      console.log(`${repo.name}: issue ${await ensureIssue(entry)}`);
      added.push(entry);
    } catch (e) {
      if (e.gemini) outage = true;
      console.log(`${repo.name}: skipped, will retry (${e.message})`);
    }
  }
  if (DRY) {
    if (!added.length) throw new Error('Dry run produced no blurbs. See the lines above for why.');
    return console.log(`Dry run done: ${added.length} blurb set(s) printed above, nothing saved.`);
  }
  if (!added.length) return console.log('Nothing added.');
  const merged = projectsFormat.addEntries(data, added);
  fs.writeFileSync(file, projectsFormat.serialize(merged.data));
  if (process.env.ADDED_FILE) fs.writeFileSync(process.env.ADDED_FILE, JSON.stringify(added));
  console.log(`Added: ${added.map((p) => p.name).join(', ')}`);
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
