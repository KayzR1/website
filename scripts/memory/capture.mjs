// Daily job for the memory: finds what you did on GitHub since the last run, has Gemini write a short plain entry for
// each piece of work, and adds the entries to memory/YYYY-MM.json. It never changes an entry that exists, and an entry
// you deleted in /admin is never added back. Public, non-fork repos of the owner only; repos you hid or deleted on the
// site are skipped. Anything that fails is retried on the next run.
//
// Env: GEMINI_API_KEY (required), GITHUB_TOKEN
//      MEMORY_DIR=dir        where YYYY-MM.json and state.json live (default: memory)
//      PROJECTS_FILE=path    the site's projects.json (default: the one in this repo)
//      ADDED_FILE=path       also save the new entries, so the workflow can re-apply them if its push is rejected
//      DRY_RUN=1             print the entries, write nothing
//      BACKFILL_DAYS=30      how far back the very first run looks
//      MAX_ACTIVITIES=25     per run, newest first; the rest wait for the next run
//      NOW=ISO               pretend it is this time (tests)
// Usage: node capture.mjs            capture
//        node capture.mjs --apply f  add the entries saved in f to the files as they are now (no network)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GeminiError, generateJson, replyJson } from '../gemini.mjs';

const fmt = createRequire(import.meta.url)('../../api/_lib/memory-format.js');
const localday = createRequire(import.meta.url)('../../api/_lib/localday.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const dir = process.env.MEMORY_DIR || 'memory';
const DRY = !!process.env.DRY_RUN;
const GH = process.env.GITHUB_API_URL || 'https://api.github.com';
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const ghHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'memory-capture', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const monthFiles = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)) : []);
const load = () => Object.fromEntries(monthFiles().map((f) => [f.slice(0, 7), fmt.parseMonth(fs.readFileSync(path.join(dir, f), 'utf8'))]));

// Adds entries to the month files. Existing ids (even deleted ones) are left exactly as they are.
function merge(entries) {
  const months = load(); const have = new Set(Object.values(months).flat().map((e) => e.id)); const added = [];
  for (const e of entries) {
    if (have.has(e.id)) continue;
    have.add(e.id); added.push(e);
    (months[fmt.monthOf(e.date)] ||= []).push(e);
  }
  if (!DRY) {
    fs.mkdirSync(dir, { recursive: true });
    for (const m of new Set(added.map((e) => fmt.monthOf(e.date)))) fs.writeFileSync(path.join(dir, `${m}.json`), fmt.serializeMonth(months[m]));
  }
  return added;
}

// ---------- what to look at ----------
async function gh(p) {
  const r = await fetch(p.startsWith('http') ? p : GH + p, { headers: ghHeaders });
  if (!r.ok) throw new Error(`GitHub ${r.status} ${p.split('?')[0]}`);
  return r.json();
}
const day = (iso) => localday.ofIso(iso, cfg.timezone); // your calendar day, not UTC's
const redact = (t) => t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\+?\d[\d\s().-]{8,}\d/g, '[number]').replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]');
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// Repos on the site that are hidden or deleted stay out. Repos the site has never seen (new ones) are in.
function allowed(projects) {
  const known = new Set(projects.known.map((s) => s.toLowerCase())), shown = new Set(projects.projects.filter((p) => !p.hidden && p.repo).map((p) => p.repo.toLowerCase()));
  return (full) => shown.has(full.toLowerCase()) || !known.has(full.toLowerCase());
}

async function gather(since, ok) {
  const owner = cfg.owner, out = [];
  const repos = [];
  for (let page = 1; page <= 5; page++) {
    const list = await gh(`/users/${owner}/repos?type=owner&sort=pushed&direction=desc&per_page=100&page=${page}`);
    repos.push(...list);
    if (list.length < 100 || list.at(-1).pushed_at < since) break;
  }
  for (const r of repos) {
    if (r.private || r.fork || r.archived || !ok(r.full_name) || r.full_name.toLowerCase() === `${owner}/${owner}`.toLowerCase()) continue;
    const full = r.full_name, url = `https://github.com/${full}`;
    if (r.created_at >= since) out.push({ id: `new:${full}`, date: day(r.created_at), repo: full, type: 'started', links: [url], text: [r.description, ...(r.topics || [])].filter(Boolean).join('\n') || r.name });
    if (r.pushed_at < since) continue;
    const prs = (await gh(`/repos/${full}/pulls?state=closed&sort=updated&direction=desc&per_page=30`)).filter((p) => p.merged_at && p.merged_at >= since && p.user?.login === owner);
    for (const p of prs) out.push({ id: `pr:${full}#${p.number}`, date: day(p.merged_at), repo: full, links: [`${url}/pull/${p.number}`], text: `${p.title}\n${p.body || ''}` });
    const prDays = new Set(prs.map((p) => day(p.merged_at)));
    const commits = await gh(`/repos/${full}/commits?author=${owner}&since=${since}&per_page=100`);
    const byDay = {};
    for (const c of commits) (byDay[day(c.commit.author.date)] ||= []).push(c);
    for (const [d, cs] of Object.entries(byDay)) {
      if (prDays.has(d)) continue; // the PR already tells that day's story
      out.push({ id: `commits:${full}:${d}`, date: d, repo: full, links: cs.slice(0, 3).map((c) => `${url}/commit/${c.sha}`), text: cs.map((c) => `- ${c.commit.message}`).join('\n') });
    }
    for (const rel of await gh(`/repos/${full}/releases?per_page=10`)) {
      if (rel.draft || !rel.published_at || rel.published_at < since) continue;
      out.push({ id: `release:${full}:${rel.tag_name}`, date: day(rel.published_at), repo: full, type: 'released', links: [`${url}/releases/tag/${encodeURIComponent(rel.tag_name)}`], text: `${rel.name || rel.tag_name}\n${rel.body || ''}` });
    }
  }
  return out;
}

// ---------- Gemini writes the entry ----------
const TYPES = ['shipped', 'fixed', 'started', 'released', 'learned'];
function parseEntry(json) {
  const o = replyJson(json);
  if (o.log === false) return { log: false };
  const clean = (s) => String(s || '').replace(/[`*<>\[\]]/g, '').replace(/\s+/g, ' ').trim(); // models like to quote code names in backticks: the words stay, the markup goes
  const title = clean(o.title), facts = (Array.isArray(o.facts) ? o.facts : []).map(clean).filter(Boolean);
  if (title.length < 8 || title.length > 140 || facts.length > 5 || facts.some((f) => f.length > 300) || !TYPES.includes(o.type)) throw new GeminiError('entry has an odd shape');
  return { log: true, title, facts, type: o.type };
}
async function describe(a) {
  const prompt = `You keep a plain log of what a student did on their software projects. Turn the activity below into one log entry.

Rules:
- Use ONLY facts stated in the activity text. Never invent features, numbers, results, names or reasons. If the text does not say it, leave it out.
- "title": one plain past-tense sentence of what was done, up to 120 characters, no hype words, no markdown, no emoji. Example: "Replaced the pairwise collision check in Skylane with a grid".
- "facts": 0 to 5 short concrete statements taken from the text (numbers and decisions are the most useful). Leave empty if the text has none.
- "type": shipped (new thing working), fixed (a bug or problem fixed), started (new project or big new part), released (a tagged release), or learned (the text is about figuring something out).
- "log": false when the work is trivial or noise (typo fixes, formatting, version bumps, merge commits, dependency updates, config tweaks, "wip"). Otherwise true.

Repository: ${a.repo}
Date: ${a.date}

Activity text:
"""
${clip(redact(a.text), 6000)}
"""`;
  const { value } = await generateJson({
    models: cfg.geminiModels, prompt, parse: parseEntry, what: 'entry',
    schema: { type: 'OBJECT', properties: { log: { type: 'BOOLEAN' }, type: { type: 'STRING', enum: TYPES }, title: { type: 'STRING' }, facts: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['log', 'type', 'title', 'facts'] },
  });
  return value;
}

async function main() {
  const applyAt = process.argv.indexOf('--apply');
  if (applyAt > 0) { // re-add what an earlier run found, on top of the newest files
    const added = merge(JSON.parse(fs.readFileSync(process.argv[applyAt + 1], 'utf8')).map(fmt.cleanEntry));
    return console.log(`Applied ${added.length} entries.`);
  }
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set. Add it under Settings > Secrets and variables > Actions of the memory repo.');
  const statePath = path.join(dir, 'state.json'), state = readJson(statePath, { skipped: [], lastRun: null });
  const back = new Date(now.getTime() - Number(process.env.BACKFILL_DAYS || 30) * 864e5);
  const since = (state.lastRun ? new Date(Math.max(back.getTime(), Date.parse(state.lastRun) - 2 * 864e5)) : back).toISOString();
  const projects = readJson(process.env.PROJECTS_FILE || path.join(root, 'projects.json'), null);
  if (!projects) throw new Error('projects.json could not be read.');
  const have = new Set(Object.values(load()).flat().map((e) => e.id)), skipped = new Set(state.skipped);
  const todo = (await gather(since, allowed(projects))).filter((a) => !have.has(a.id) && !skipped.has(a.id)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const batch = todo.slice(0, Number(process.env.MAX_ACTIVITIES || 25));
  console.log(`${todo.length} new pieces of work since ${since.slice(0, 10)}; looking at ${batch.length}.`);
  const entries = []; let failed = 0, authFailed = false;
  for (const a of batch) {
    try {
      const v = await describe(a);
      if (!v.log) { skipped.add(a.id); console.log(`  skipped ${a.id}: not worth logging`); continue; }
      entries.push(fmt.cleanEntry({ id: a.id, date: a.date, type: a.type || v.type, title: v.title, facts: v.facts, detail: clip(redact(a.text).trim(), 4000), repo: a.repo, links: a.links, source: 'github', created: now.toISOString() }));
      console.log(`  + ${a.id}: ${v.title}`);
    } catch (e) {
      if (!e.gemini && !(e instanceof fmt.MemoryError)) throw e;
      failed++; console.log(`  ! ${a.id}: ${e.message}`);
      if (/HTTP 40[13]/.test(e.message)) { authFailed = true; break; } // a bad key fails every call
    }
  }
  if (!DRY) {
    const added = merge(entries);
    fs.mkdirSync(dir, { recursive: true });
    if (process.env.ADDED_FILE) fs.writeFileSync(process.env.ADDED_FILE, JSON.stringify(added));
    // only move the cursor when nothing is left waiting, so failed or over-the-limit work is found again next run
    const clear = failed === 0 && todo.length === batch.length;
    fs.writeFileSync(statePath, `${JSON.stringify({ skipped: [...skipped].slice(-500), lastRun: clear ? now.toISOString() : state.lastRun }, null, 2)}\n`);
    console.log(`Added ${added.length} entries.`);
  } else console.log(`Dry run: ${entries.length} entries, nothing written.`);
  if (authFailed) throw new Error('Gemini refused the key. Check GEMINI_API_KEY.');
  if (failed && !entries.length) console.log('::warning::Gemini gave nothing this time. The same work is tried again on the next run.');
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
