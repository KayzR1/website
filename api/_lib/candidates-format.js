'use strict';
// Stories the memory thinks are worth a LinkedIn post, and when it last looked (memory/candidates.json, memory/review.json).
// Shared by the review script and the admin API. A candidate keeps a copy of the facts it is based on, taken from your
// entries, so what you see on a card is what you logged, never something the model added.
const mf = require('./memory-format');

const STATUSES = ['new', 'answered', 'drafted', 'posted', 'skipped'];
const FORMATS = ['project', 'hackathon', 'result', 'lesson'];
const LIMITS = { title: 140, why: 3, whyItem: 200, question: 200, answer: 800, entries: 6, id: 60, post: 3000, comment: 600 };
const ID = /^cand-\d{4}-\d{2}-\d{2}-[a-z0-9]{1,8}$/;

class CandidateError extends Error {}
const bad = (m) => { throw new CandidateError(m); };
const one = (v, max, label, empty = false) => {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  const t = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!t && !empty) bad(`${label} cannot be empty.`);
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/.test(t)) bad(`${label} has characters that are not allowed.`);
  return t;
};
const snapshot = (e) => ({ id: e.id, date: e.date, type: e.type, repo: e.repo ?? null, title: e.title, facts: e.facts, links: e.links });

function cleanCandidate(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) bad('Not a candidate.');
  if (typeof c.id !== 'string' || !ID.test(c.id)) bad('Bad candidate id.');
  if (!STATUSES.includes(c.status)) bad('Unknown status.');
  if (!Array.isArray(c.why) || c.why.length > LIMITS.why) bad('Bad reasons.');
  if (!Array.isArray(c.entries) || !c.entries.length || c.entries.length > LIMITS.entries) bad('A candidate needs 1 to 6 entries.');
  for (const k of ['created', 'updated']) if (typeof c[k] !== 'string' || Number.isNaN(Date.parse(c[k]))) bad(`Bad ${k} time.`);
  if (['drafted', 'posted'].includes(c.status) && !c.draft) bad('A drafted or posted story needs its draft.');
  if (c.status === 'posted' && !c.postedAt) bad('A posted story needs the time it was posted.');
  return {
    id: c.id, status: c.status, created: new Date(c.created).toISOString(), updated: new Date(c.updated).toISOString(),
    title: one(c.title, LIMITS.title, 'The title'), why: c.why.map((w) => one(w, LIMITS.whyItem, 'A reason')), question: one(c.question, LIMITS.question, 'The question'),
    answer: typeof c.answer === 'string' && c.answer.trim() ? mfText(c.answer, LIMITS.answer, 'The answer') : '',
    ...(c.draft ? { draft: cleanDraft(c.draft) } : {}),
    ...(c.postedAt ? { postedAt: typeof c.postedAt === 'string' && !Number.isNaN(Date.parse(c.postedAt)) ? new Date(c.postedAt).toISOString() : bad('Bad posted time.') } : {}),
    score: Number.isInteger(c.score) && c.score >= 1 && c.score <= 10 ? c.score : bad('Bad score.'),
    entries: c.entries.map((e) => { const x = mf.cleanEntry({ ...e, source: 'manual', created: '2026-01-01T00:00:00Z', detail: '' }); return snapshot(x); }),
  };
}
// plain text that may have line breaks: the answer, the post and the first comment
function mfText(v, max, label) {
  if (typeof v !== 'string') bad(`${label} must be text.`);
  let t = v.normalize('NFC').replace(/\r\n?/g, '\n');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029<>]/.test(t)) bad(`${label} has characters that are not allowed.`);
  t = t.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) bad(`${label} can be up to ${max} characters.`);
  return t;
}
const cleanAnswer = (v) => mfText(v, LIMITS.answer, 'The answer');
const cleanPost = (v) => { const t = mfText(v, LIMITS.post, 'The post'); if (!t) bad('The post cannot be empty.'); return t; };
const cleanComment = (v) => mfText(v, LIMITS.comment, 'The first comment');
// the drafted post: written by the draft script, edited by you. The first comment is built in code from known links, never by the model.
function cleanDraft(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) bad('Bad draft.');
  if (!FORMATS.includes(d.format)) bad('Unknown post format.');
  if (typeof d.created !== 'string' || Number.isNaN(Date.parse(d.created))) bad('Bad draft time.');
  return { text: cleanPost(d.text), comment: cleanComment(d.comment ?? ''), format: d.format, created: new Date(d.created).toISOString(), ...(d.edited === true ? { edited: true } : {}) };
}

function parseCandidates(raw) {
  let d; try { d = JSON.parse(raw); } catch { bad('candidates.json is not valid JSON.'); }
  if (!d || !Array.isArray(d.candidates)) bad('candidates.json has no candidates list.');
  return d.candidates.map(cleanCandidate);
}
const serializeCandidates = (list) => `${JSON.stringify({ candidates: [...list].sort((a, b) => (a.created < b.created ? -1 : 1)) }, null, 2)}\n`;

// when the review last looked and what it found
const RESULT = ['candidate', 'none', 'below-bar'];
function parseReview(raw) {
  let d; try { d = JSON.parse(raw); } catch { bad('review.json is not valid JSON.'); }
  const r = d && d.result;
  if (!d || (d.lastReviewed !== null && Number.isNaN(Date.parse(d.lastReviewed)))) bad('Bad review file.');
  if (r === null || r === undefined) return { lastReviewed: d.lastReviewed, result: null };
  if (!RESULT.includes(r.kind) || Number.isNaN(Date.parse(r.at))) bad('Bad review result.');
  return { lastReviewed: d.lastReviewed, result: { kind: r.kind, at: new Date(r.at).toISOString(), reason: one(r.reason, 400, 'The reason', true) } };
}
const serializeReview = (r) => `${JSON.stringify(r, null, 2)}\n`;
const EMPTY_REVIEW = { lastReviewed: null, result: null };

module.exports = { STATUSES, FORMATS, LIMITS, CandidateError, cleanCandidate, cleanAnswer, cleanPost, cleanComment, cleanDraft, snapshot, parseCandidates, serializeCandidates, parseReview, serializeReview, EMPTY_REVIEW, one };
