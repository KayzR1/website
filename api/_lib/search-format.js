'use strict';
// Looking things up in your memory: your log entries, your notes and your project descriptions, together. Plain word matching
// (every word of the question must appear somewhere), ranked by where the words are. The same pieces are what "Ask" reads later.
const mf = require('./memory-format');
const marks = require('./marks-format');

const LIMITS = { query: 80, words: 6, results: 40, snippet: 220, notes: 60 };
class SearchError extends Error {}
const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'on', 'for', 'is', 'it', 'my', 'i', 'did', 'do', 'what', 'was', 'with']);

function words(q) {
  if (typeof q !== 'string') throw new SearchError('Type something to look for.');
  const t = q.normalize('NFC').toLowerCase().replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').trim();
  if (t.length > LIMITS.query) throw new SearchError(`Search for up to ${LIMITS.query} characters.`);
  const w = [...new Set(t.split(/[^\p{L}\p{N}#+.-]+/u).map((x) => x.replace(/^[.-]+|[.-]+$/g, '')).filter((x) => x && !STOP.has(x)))];
  if (!w.length || w.every((x) => x.length < 2)) throw new SearchError('Search for a word of at least two letters.');
  if (w.length > LIMITS.words) throw new SearchError(`Search for at most ${LIMITS.words} words.`);
  return w;
}

// a piece of memory: { kind: 'entry'|'note'|'project'|'pipeline', id, title, text, date?, ref } -> score, or 0 when a word is missing
function score(piece, ws) {
  const title = piece.title.toLowerCase(), text = piece.text.toLowerCase();
  let s = 0;
  for (const w of ws) {
    const inTitle = title.includes(w), inText = text.includes(w);
    if (!inTitle && !inText) return 0;
    s += (inTitle ? 3 : 0) + (inText ? 1 : 0);
  }
  return s;
}
function snippet(text, ws) {
  const flat = text.replace(/\s+/g, ' ').trim(); const low = flat.toLowerCase();
  const found = ws.map((w) => low.indexOf(w)).filter((i) => i >= 0); // a meaning-match may contain none of the words: then it starts at the beginning
  const at = found.length ? Math.max(0, Math.min(...found) - 40) : 0;
  const out = flat.slice(at, at + LIMITS.snippet);
  return `${at > 0 ? '…' : ''}${out}${at + LIMITS.snippet < flat.length ? '…' : ''}`;
}

const fromEntry = (e) => ({ kind: 'entry', id: e.id, title: e.title, text: [e.facts.join(' '), e.detail, marks.forText(e.marks), e.repo || '', e.type].join(' '), date: e.date, type: e.type, repo: e.repo });
function fromNote(slug, md) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md); const head = m ? m[1] : '', body = m ? md.slice(m[0].length) : md;
  const title = (/^title:\s*(.+)$/m.exec(head) || [])[1] || slug, date = (/^date:\s*(.+)$/m.exec(head) || [])[1] || '';
  return { kind: 'note', id: slug, title: title.trim(), text: body, date: date.trim() };
}
const fromProject = (p) => ({ kind: 'project', id: p.slug, title: p.name, text: [p.website, p.readme, p.repo].filter(Boolean).join(' '), repo: p.repo, hidden: !!p.hidden });

function find(pieces, q) {
  const ws = words(q);
  const hits = pieces.map((p) => ({ p, s: score(p, ws) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || ((b.p.date || '') < (a.p.date || '') ? -1 : 1)).slice(0, LIMITS.results);
  return hits.map(({ p }) => ({ kind: p.kind, id: p.id, title: p.title, date: p.date || null, type: p.type || null, repo: p.repo || null, snippet: snippet(p.text || p.title, ws) }));
}

// What Ask reads: all of it. Your whole memory is small, so nothing is left out for not matching a word: project descriptions and
// notes first, then log entries newest first, each trimmed, until the budget is used. Only the oldest entries could ever be cut.
function forAsk(pieces, { budget = 150000, text = 1500 } = {}) {
  const rank = { project: 0, note: 1, pipeline: 2, entry: 3 };
  const ordered = [...pieces].sort((a, b) => rank[a.kind] - rank[b.kind] || ((b.date || '') < (a.date || '') ? -1 : (b.date || '') > (a.date || '') ? 1 : 0));
  const out = []; let used = 0;
  for (const p of ordered) {
    const t = p.text.replace(/\s+/g, ' ').trim().slice(0, text), size = t.length + p.title.length + 80;
    if (used + size > budget) break;
    used += size; out.push({ ...p, text: t });
  }
  return out;
}

module.exports = { forAsk, LIMITS, SearchError, words, find, snippetFor: snippet, fromEntry, fromNote, fromProject, visible: mf.visible };
