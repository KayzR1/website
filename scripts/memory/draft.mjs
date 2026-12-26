// Writes the first draft of a LinkedIn post for each story you have answered. It only uses what is in the story (the facts
// copied from your entries) and your own answer, in the voice of your site, and in a shape from voice.mjs. Then code checks
// the draft before it is saved: every number in it must appear in the material, it has no link, hashtag or hype word, and the
// first comment (your links) is built here from your projects.json, never written by the model. You edit it in /admin.
//
// Env: GEMINI_API_KEY (required), MEMORY_DIR=memory, CODE=. (a checkout of this repo, for the site text and projects.json)
//      NOW=ISO (tests), DRY_RUN=1, MAX_DRAFTS=3 per run
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GeminiError, generateJson, replyJson } from '../gemini.mjs';
import { FORMATS, HOOKS, BANNED, formatFor } from './voice.mjs';

const require = createRequire(import.meta.url);
const cf = require('../../api/_lib/candidates-format.js');
const li = require('../../api/_lib/linkedin-format.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const dir = process.env.MEMORY_DIR || 'memory';
const code = process.env.CODE || root;
const DRY = !!process.env.DRY_RUN;
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// the author's own words, from the site, so the draft sounds like them
function siteVoice() {
  const out = [];
  const home = readJson(path.join(code, 'home.json'), null);
  if (home && Array.isArray(home.paragraphs)) out.push(...home.paragraphs);
  const projects = readJson(path.join(code, 'projects.json'), { projects: [] });
  out.push(...projects.projects.filter((p) => !p.hidden && p.website).slice(0, 4).map((p) => p.website));
  const notes = path.join(code, 'notes');
  if (fs.existsSync(notes)) for (const f of fs.readdirSync(notes).filter((x) => x.endsWith('.md')).sort().reverse().slice(0, 3)) out.push(clip(fs.readFileSync(path.join(notes, f), 'utf8').replace(/^---[\s\S]*?---\s*/, '').replace(/\s+/g, ' ').trim(), 500));
  return out.filter(Boolean);
}

const material = (c) => c.entries.map((e) => `- ${e.date}, ${e.type}${e.repo ? `, ${e.repo.split('/')[1]}` : ''}: ${e.title}${e.facts.length ? `\n  facts: ${e.facts.join(' | ')}` : ''}`).join('\n');
// everything the draft may draw its numbers from
const corpusOf = (c) => `${c.title} ${c.answer} ${c.entries.map((e) => `${e.title} ${e.facts.join(' ')} ${e.repo || ''}`).join(' ')}`.replace(/(\d),(\d)/g, '$1$2');
const NUMBER = /\d+(?:\.\d+)?/g;

function buildPrompt(c, format, voice, mine = { profile: '', posts: [] }) {
  const f = FORMATS[format];
  return `You write a first draft of a LinkedIn post for a student who builds software. The post must sound like this one person, be about one true story, and never claim anything that is not in the material.

THE STORY: ${c.title}

MATERIAL (the only facts you may use):
${material(c)}

THE AUTHOR'S OWN ANSWER to "${c.question}" (this is the part only they know; use it, in their own words, lightly cleaned up):
"""
${c.answer}
"""

THE AUTHOR'S VOICE (their own writing on their site; match its plainness, rhythm and sentence length):
${voice.map((v) => `"${clip(v, 400)}"`).join('\n')}

${mine.posts.length ? `THE AUTHOR'S EARLIER LINKEDIN POSTS (also their voice; do not repeat their points or openings):\n${mine.posts.slice(0, 6).map((t) => `- ${t}`).join('\n')}\n\n` : ''}${mine.profile ? `THE AUTHOR'S LINKEDIN PROFILE (keep the post consistent with it; never claim more than the material says):\n"""\n${mine.profile}\n"""\n\n` : ''}SHAPE (${f.label}): ${f.formula}

HOOK: the first line decides if anyone reads on. Pick ONE style and say which in "hook":
${Object.entries(HOOKS).map(([k, v]) => `- ${k}: ${v}`).join('\n')}
The first line must be true and specific. Never open with a claim you then take back.

RULES:
- First person, plain words, short sentences, short paragraphs with a blank line between. A dry joke is fine only if it comes naturally from a true detail.
- Use ONLY the material and the answer. Never invent a number, name, result, feeling, quote or reason. If the material is thin, write a shorter post. Every number you write must appear in the material or the answer.
- No links, no hashtags, no emojis, no bullet lists, no "I'm excited/thrilled/humbled", no buzzwords, no engagement bait ("Thoughts?", "Agree?").
- 700 to 1000 characters, never more than 1100. Short beats complete: leave out details a reader could ask about in the comments (test counts, tool names, setup).
- The first line is the most surprising or counterintuitive true thing in the author's answer, stated plainly. Do not open with "I built...", a spec, or a list of what the project is.
- Tell one moment (the problem, why it was surprising, the fix) and stop. Use at most five numbers in the whole post, and only ones that carry the story.
- End on one honest line (what you learned or what is next). Do not end with a question.`;
}

function parseDraft(c) {
  const corpus = corpusOf(c);
  return (json) => {
    const o = replyJson(json); const text = String(o.text ?? '').replace(/\r\n?/g, '\n').replace(/[`*<>]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const hook = String(o.hook ?? '');
    if (text.length < 300 || text.length > 1300) throw new GeminiError('the draft is too short or too long');
    if ((text.replace(/(\d),(\d)/g, '$1$2').match(NUMBER) || []).length > 8) throw new GeminiError('the draft has too many numbers');
    if (!Object.hasOwn(HOOKS, hook)) throw new GeminiError('the draft names no known hook');
    if (/https?:\/\/|www\.|\S+\.(com|io|dev|app|org)\b/i.test(text)) throw new GeminiError('the draft has a link');
    if (/(^|\s)#\w/.test(text)) throw new GeminiError('the draft has a hashtag');
    if (BANNED.test(text)) throw new GeminiError('the draft has a hype word');
    if (/\?\s*$/.test(text)) throw new GeminiError('the draft ends with a question');
    const unknown = [...new Set((text.replace(/(\d),(\d)/g, '$1$2').match(NUMBER) || []).filter((n) => !new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(corpus)))];
    if (unknown.length) throw new GeminiError(`the draft has numbers that are not in the material: ${unknown.join(', ')}`);
    return { text, hook };
  };
}

// the first comment: your links, built here from what the site already knows
function commentFor(c, projects) {
  const lines = [];
  for (const repo of [...new Set(c.entries.map((e) => e.repo).filter(Boolean))].slice(0, 2)) {
    const p = projects.projects.find((x) => x.repo && x.repo.toLowerCase() === repo.toLowerCase() && !x.hidden);
    if (p && p.live) lines.push(`Try it live: ${p.live}`);
    lines.push(`Code: https://github.com/${repo}`);
  }
  return lines.join('\n');
}

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set.');
  const file = path.join(dir, 'candidates.json');
  const cands = fs.existsSync(file) ? cf.parseCandidates(fs.readFileSync(file, 'utf8')) : [];
  const todo = cands.filter((c) => c.status === 'answered' && c.answer && !c.draft).slice(0, Number(process.env.MAX_DRAFTS || 3));
  if (!todo.length) return console.log('No answered stories without a draft. Nothing to do.');
  const projects = readJson(path.join(code, 'projects.json'), { projects: [] }), voice = siteVoice();
  if (!voice.length) throw new Error('Found no site text to learn the voice from. Is CODE the website checkout?');
  let made = 0, failed = 0;
  for (const c of todo) {
    const format = formatFor(c.entries);
    try {
      const { value } = await generateJson({
        models: cfg.geminiModels, prompt: buildPrompt(c, format, voice, li.fromDir(dir)), parse: parseDraft(c), what: 'draft',
        schema: { type: 'OBJECT', properties: { text: { type: 'STRING' }, hook: { type: 'STRING', enum: Object.keys(HOOKS) } }, required: ['text', 'hook'] },
      });
      const next = cf.cleanCandidate({ ...c, status: 'drafted', updated: now.toISOString(), draft: { text: value.text, comment: commentFor(c, projects), format, created: now.toISOString() } });
      cands[cands.findIndex((x) => x.id === c.id)] = next; made++;
      console.log(`  + ${c.id}: ${format} draft, ${value.text.length} characters, hook: ${value.hook}`);
      if (DRY) console.log(`\n${value.text}\n\n${next.draft.comment}\n`);
    } catch (e) {
      if (!e.gemini && !(e instanceof cf.CandidateError)) throw e;
      if (/HTTP 40[13]/.test(e.message)) throw e; // a bad key should turn the run red
      failed++; console.log(`  ! ${c.id}: ${e.message}`);
    }
  }
  if (!DRY && made) fs.writeFileSync(file, cf.serializeCandidates(cands));
  console.log(`Drafted ${made}${failed ? `, ${failed} failed and will be tried again when you press the button` : ''}.`);
  if (failed && !made) console.log('::warning::Gemini gave no usable draft this time.');
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
