'use strict';
// What you tell the memory about your own LinkedIn (memory/linkedin.json): your profile text and the posts you already made, each
// with the story behind it. LinkedIn cannot be read from here, so you paste it once. The review reads it so it does not suggest
// what you already posted and suggests what your profile is missing; the draft reads it so a new post fits the ones before it.
const crypto = require('node:crypto');

const LIMITS = { profile: 3000, text: 3000, note: 600, posts: 80 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
class LinkedinError extends Error {}
const bad = (m) => { throw new LinkedinError(m); };
const text = (v, max, label, empty) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  const t = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!t && !empty) bad(`${label} cannot be empty.`);
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029<>]/.test(t)) bad(`${label} has characters that are not allowed.`);
  return t;
};
const EMPTY = { profile: '', posts: [] };

function cleanPost(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) bad('Not a post.');
  if (typeof p.date !== 'string' || !DATE.test(p.date) || Number.isNaN(Date.parse(p.date))) bad('Each post needs a date.');
  const t = text(p.text, LIMITS.text, 'A post', false), note = text(p.note ?? '', LIMITS.note, 'The story behind a post', true);
  return { id: `li-${crypto.createHash('sha1').update(`${p.date}\n${t}`).digest('hex').slice(0, 8)}`, date: p.date, text: t, note };
}
function clean(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) bad('Not a LinkedIn record.');
  if (!Array.isArray(d.posts) || d.posts.length > LIMITS.posts) bad(`Keep up to ${LIMITS.posts} posts.`);
  const posts = d.posts.map(cleanPost);
  if (new Set(posts.map((p) => p.id)).size !== posts.length) bad('The same post is listed twice.');
  return { profile: text(d.profile ?? '', LIMITS.profile, 'The profile', true), posts: posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) };
}
function parse(raw) { let d; try { d = JSON.parse(raw); } catch { bad('linkedin.json is not valid JSON.'); } return clean(d); }
const serialize = (d) => `${JSON.stringify(clean(d), null, 2)}\n`;

const clip = (t, n) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
// For a prompt: the profile, and the posts as one line each (newest first), with the story behind each when you gave it.
const forPrompt = (li, n = 40, width = 160) => ({ profile: li.profile, posts: li.posts.slice(0, n).map((p) => `${p.date}: ${clip(p.text, width)}${p.note ? ` (story: ${clip(p.note, 160)})` : ''}`) });

// For the scripts: what a memory folder holds, ready for a prompt. A missing or damaged file just means no extra context.
function fromDir(dir) {
  try { return forPrompt(parse(require('node:fs').readFileSync(require('node:path').join(dir, 'linkedin.json'), 'utf8'))); } catch (e) { if (e.code !== 'ENOENT') console.log(`::warning::linkedin.json was not used: ${e.message}`); return forPrompt(EMPTY); }
}

module.exports = { LIMITS, EMPTY, LinkedinError, clean, parse, serialize, forPrompt, fromDir };
