// Looks at what is new in the memory and decides whether any of it is worth a LinkedIn post. Most weeks the honest
// answer is no, and then it only records why. When something qualifies it adds one candidate to memory/candidates.json
// with the facts it is based on (copied from your entries) and one question for you. It never writes a post.
//
// The bar is checked here in code, not left to the model: a story needs a score of at least MIN_SCORE out of 10
// and at least 3 out of 5 for concreteness (a number, a before and after, a demo, a result), and only one candidate
// is made per CAP_DAYS days. Entries already used in a candidate are never offered again.
//
// Env: GEMINI_API_KEY (required), MEMORY_DIR=memory, NOW=ISO (tests), DRY_RUN=1
//      WINDOW_DAYS=21 (how far back entries count), CAP_DAYS=7, MIN_SCORE=7, MIN_CONCRETE=3
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GeminiError, generateJson, replyJson } from '../gemini.mjs';
import { extraEntries } from './sources.mjs';

const require = createRequire(import.meta.url);
const mf = require('../../api/_lib/memory-format.js');
const cf = require('../../api/_lib/candidates-format.js');
const li = require('../../api/_lib/linkedin-format.js');
const localday = require('../../api/_lib/localday.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const dir = process.env.MEMORY_DIR || 'memory';
const DRY = !!process.env.DRY_RUN;
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const num = (k, d) => Number(process.env[k] || d);
const WINDOW = num('WINDOW_DAYS', 21), CAP = num('CAP_DAYS', 7), MIN_SCORE = num('MIN_SCORE', 7), MIN_CONCRETE = num('MIN_CONCRETE', 3);
const DAY = 864e5;

const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
const write = (f, text) => { if (!DRY) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function loadEntries() {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}\.json$/.test(x))) out.push(...mf.parseMonth(fs.readFileSync(path.join(dir, f), 'utf8')));
  return out;
}

const present = (e) => `id: ${e.id}\ndate: ${e.date}\ntype: ${e.type}${e.repo ? `\nrepo: ${e.repo}` : ''}\nwhat: ${e.title}${e.facts.length ? `\nfacts: ${e.facts.join(' | ')}` : ''}${e.detail ? `\nsource text: ${clip(e.detail.replace(/\s+/g, ' '), 600)}` : ''}`;

function buildPrompt(entries, recent, mine = { profile: '', posts: [] }) {
  return `You help a student decide whether anything they did recently is worth a LinkedIn post. Be strict: most weeks the right answer is "no post". A post is only worth making when a stranger would learn or feel something from it. Never invent anything.

A story is worth a post only if it has ALL of these:
1. Something concrete: a number, a before and after, a working demo, a result, a placement, a shipped thing someone can see.
2. A decision, a failure, a surprise or a hard problem: not just "I merged a PR" or "I worked on X".
3. A takeaway another builder could use.
4. It is not a repeat of the recent posts listed below.
Routine progress (small fixes, refactors, config, "worked on", "kept building") is NOT worth a post, even if there is a lot of it.

Answer:
- "post": true only if one story passes. Choose ONE story, using 1 to 6 of the entries by their exact ids. Several entries can make one story (a project push, a hackathon).
- "reason": one or two plain sentences. If post is false, say what was missing. If true, say why this one.
- "title": the story in plain words, up to 120 characters, no hype.
- "why": 1 to 3 short statements of why it is worth a post, using only the entries.
- "question": ONE question for the author whose answer would add the part only they know (what surprised them, what broke, what they would do differently, why they chose it). Plain, specific to this story, under 200 characters.
- "concrete": 1 to 5, how concrete the material is. "score": 1 to 10, how worth a post it is overall.
When post is false, use an empty entry_ids list, empty title, why and question, and 1 for concrete and score.

${mine.profile ? `THE AUTHOR'S LINKEDIN PROFILE (what they are known for; prefer a story that fits it or adds what it is missing):\n"""\n${mine.profile}\n"""\n\n` : ''}${mine.posts.length ? `POSTS THE AUTHOR ALREADY MADE ON LINKEDIN, newest first (never suggest the same story or point again; prefer a theme they have not covered yet):\n${mine.posts.map((t) => `- ${t}`).join('\n')}\n\n` : ''}${recent.length ? `Recent posts and candidates (do not repeat these):\n${recent.map((t) => `- ${t}`).join('\n')}\n\n` : ''}Entries from the last ${WINDOW} days:
${entries.map(present).join('\n\n')}`;
}

function parseVerdict(valid) {
  return (json) => {
    const o = replyJson(json); const clean = (s) => String(s ?? '').replace(/[`*<>\[\]]/g, '').replace(/\s+/g, ' ').trim(); // quoted code names lose their backticks; the words stay
    const reason = clean(o.reason);
    if (!reason || reason.length > 400) throw new GeminiError('the reason has an odd length');
    if (o.post !== true) return { post: false, reason };
    const ids = Array.isArray(o.entry_ids) ? o.entry_ids.map(String) : [];
    const why = (Array.isArray(o.why) ? o.why : []).map(clean).filter(Boolean);
    const out = { post: true, reason, ids: [...new Set(ids)], title: clean(o.title), why, question: clean(o.question), concrete: o.concrete, score: o.score };
    if (!out.ids.length || out.ids.length > cf.LIMITS.entries || out.ids.some((i) => !valid.has(i))) throw new GeminiError('the story names entries that do not exist');
    if (!out.title || out.title.length > cf.LIMITS.title || !out.question || out.question.length > cf.LIMITS.question || !why.length || why.length > cf.LIMITS.why || why.some((w) => w.length > cf.LIMITS.whyItem)) throw new GeminiError('the story has an odd shape');
    if (!Number.isInteger(out.score) || !Number.isInteger(out.concrete) || out.score < 1 || out.score > 10 || out.concrete < 1 || out.concrete > 5) throw new GeminiError('the scores are not numbers in range');
    return out;
  };
}

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set.');
  const cands = read('candidates.json') ? cf.parseCandidates(read('candidates.json')) : [];
  const review = read('review.json') ? cf.parseReview(read('review.json')) : cf.EMPTY_REVIEW;
  const record = (kind, reason) => { write('review.json', cf.serializeReview({ lastReviewed: now.toISOString(), result: { kind, at: now.toISOString(), reason } })); console.log(`${kind}: ${reason}`); };

  const recentCand = cands.find((c) => Date.parse(c.created) > now.getTime() - CAP * DAY);
  if (recentCand) return console.log(`A candidate was made ${recentCand.created.slice(0, 10)}; at most one every ${CAP} days. Nothing to do.`);

  const used = new Set(cands.flatMap((c) => c.entries.map((e) => e.id)));
  const since = localday.dayIn(cfg.timezone, new Date(now.getTime() - WINDOW * DAY));
  const extra = await extraEntries({ code: process.env.CODE, today: localday.dayIn(cfg.timezone, now) }); // notes and the Pipeline sheet, as entries
  const pool = [...loadEntries(), ...extra].filter((e) => !e.deleted && e.type !== 'week' && e.date >= since && !used.has(e.id)); // a weekly summary only repeats entries that are already here
  const fresh = pool.filter((e) => !review.lastReviewed || e.created > review.lastReviewed);
  if (!fresh.length) return console.log('Nothing new since the last check. Nothing to do.');
  if (DRY) console.log(`${fresh.length} new entries among ${pool.length} in the window.`);

  const recent = cands.filter((c) => Date.parse(c.created) > now.getTime() - 60 * DAY).map((c) => c.title);
  let v;
  try { ({ value: v } = await generateJson({
    models: cfg.geminiModels, prompt: buildPrompt(pool.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 60), recent, li.fromDir(dir)), what: 'verdict', parse: parseVerdict(new Set(pool.map((e) => e.id))),
    schema: { type: 'OBJECT', properties: { post: { type: 'BOOLEAN' }, reason: { type: 'STRING' }, entry_ids: { type: 'ARRAY', items: { type: 'STRING' } }, title: { type: 'STRING' }, why: { type: 'ARRAY', items: { type: 'STRING' } }, question: { type: 'STRING' }, concrete: { type: 'INTEGER' }, score: { type: 'INTEGER' } }, required: ['post', 'reason', 'entry_ids', 'title', 'why', 'question', 'concrete', 'score'] },
  })); } catch (e) {
    if (!e.gemini || /HTTP 40[13]/.test(e.message)) throw e; // a bad key should turn the run red
    return console.log('::warning::Gemini gave no verdict this time. The same entries are looked at again on the next run.');
  }
  if (!v.post) return record('none', v.reason);
  if (v.score < MIN_SCORE || v.concrete < MIN_CONCRETE) return record('below-bar', `The best story, "${v.title}", scored ${v.score} of 10 and ${v.concrete} of 5 for concreteness, under the bar of ${MIN_SCORE} and ${MIN_CONCRETE}. ${v.reason}`.slice(0, 400));
  const byId = new Map(pool.map((e) => [e.id, e]));
  const id = `cand-${localday.dayIn(cfg.timezone, now)}-${Math.random().toString(36).slice(2, 6)}`;
  const cand = cf.cleanCandidate({ id, status: 'new', created: now.toISOString(), updated: now.toISOString(), title: v.title, why: v.why, question: v.question, answer: '', score: v.score, entries: v.ids.map((i) => cf.snapshot(byId.get(i))) });
  if (!DRY) write('candidates.json', cf.serializeCandidates([...cands, cand]));
  record('candidate', v.reason);
  console.log(`  + ${cand.id}: ${cand.title} (score ${cand.score})`);
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
