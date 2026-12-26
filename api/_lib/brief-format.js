'use strict';
// The start-of-day brief: what you did the last day you logged, what is still open, what was blocking you, and where you left off
// on each project. Plain rules over your own entries, no model. entries: [{ ...entry, marks?, month, sha }] from the last two months,
// with their marks attached (api/_lib/marks-format.js) and sha the version of that month's marks file (needed to tick a to-do off).
const LIMITS = { yesterday: 5, open: 8, blocked: 4, left: 4, openDays: 14, blockedDays: 7, leftDays: 30 };
const DAY = 86400000;
const clip = (t, n) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const back = (today, n) => new Date(new Date(`${today}T00:00:00Z`).getTime() - n * DAY).toISOString().slice(0, 10);

function build(entries, today) {
  const live = entries.filter((e) => !e.deleted && e.type !== 'week' && e.date <= today);
  const newest = (a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1);
  const before = live.filter((e) => e.date < today), day = before.length ? before.reduce((m, e) => (e.date > m ? e.date : m), '') : null;
  const yesterday = day ? before.filter((e) => e.date === day).sort(newest).slice(0, LIMITS.yesterday).map((e) => ({ title: e.type === 'daily' && e.detail ? clip(e.detail, 90) : e.title, type: e.type, repo: e.repo ? e.repo.split('/')[1] : null })) : [];
  const open = live.filter((e) => e.marks && e.date >= back(today, LIMITS.openDays)).sort((a, b) => -newest(a, b))
    .flatMap((e) => e.marks.todos.map((t, i) => ({ t, i, e })).filter((x) => !x.t.done).map((x) => ({ id: x.e.id, month: x.e.month, sha: x.e.sha, i: x.i, text: x.t.text, date: x.e.date }))).slice(0, LIMITS.open);
  const blocked = live.filter((e) => e.marks && e.date >= back(today, LIMITS.blockedDays)).sort(newest).flatMap((e) => e.marks.blockers.map((text) => ({ text, date: e.date }))).slice(0, LIMITS.blocked);
  const seen = new Set(), left = [];
  for (const e of live.filter((x) => x.repo && x.date >= back(today, LIMITS.leftDays)).sort(newest)) { if (seen.has(e.repo)) continue; seen.add(e.repo); left.push({ repo: e.repo.split('/')[1], title: e.title, date: e.date }); }
  return { day, yesterday, open, blocked, left: left.slice(0, LIMITS.left) };
}

module.exports = { LIMITS, build };
