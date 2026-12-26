'use strict';
// Looking things up in your memory: your log entries, your notes and your project descriptions, together. Plain word matching
// (every word of the question must appear somewhere), ranked by where the words are. The same pieces are what "Ask" reads later.
const mf = require('./memory-format');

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

// a piece of memory: { kind: 'entry'|'note'|'project', id, title, text, date?, ref } -> score, or 0 when a word is missing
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
  const at = Math.max(0, Math.min(...ws.map((w) => low.indexOf(w)).filter((i) => i >= 0)) - 40);
  const out = flat.slice(at, at + LIMITS.snippet);
  return `${at > 0 ? '…' : ''}${out}${at + LIMITS.snippet < flat.length ? '…' : ''}`;
}

const fromEntry = (e) => ({ kind: 'entry', id: e.id, title: e.title, text: [e.facts.join(' '), e.detail, e.repo || '', e.type].join(' '), date: e.date, type: e.type, repo: e.repo });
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

// The pieces most likely to answer a question: any word may match (a question is not a search), ranked by how many words
// and where, topped up with the newest log entries so "what did I do lately" works. Each is trimmed for the prompt.
function related(pieces, question, { top = 20, recent = 8, text = 700 } = {}) {
  let ws = []; try { ws = words(question.slice(0, LIMITS.query * 3)); } catch (e) { if (!(e instanceof SearchError)) throw e; }
  const hit = (p) => { const t = p.title.toLowerCase(), x = p.text.toLowerCase(); return ws.reduce((n, w) => n + (t.includes(w) ? 3 : 0) + (x.includes(w) ? 1 : 0), 0); };
  const ranked = pieces.map((p) => ({ p, s: hit(p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, top).map((x) => x.p);
  const newest = pieces.filter((p) => p.kind === 'entry' && !ranked.includes(p)).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, recent);
  return [...ranked, ...newest].map((p) => ({ ...p, text: p.text.replace(/\s+/g, ' ').trim().slice(0, text) }));
}

module.exports = { related, LIMITS, SearchError, words, find, fromEntry, fromNote, fromProject, visible: mf.visible };
