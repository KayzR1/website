// Which Pipeline group a row belongs in, and the order inside a group. Pure: no page, no network, so tests import it directly.
// (The browser cannot load the CommonJS api/_lib files, so APPLYING is repeated here: keep it the same as in api/_lib/pipeline-format.js.)
export const APPLYING = ['Not started', 'Not confirmed']; // a hackathon's apply-by date is only a deadline until you have applied
export const CLOSED = ['Rejected', 'Withdrawn'];
export const ACTIVE = ['Interview', 'Offer', 'In talks']; // a conversation is going on: your move
export const SOON = 7; // days

const DAY = 86400000;
export const daysBetween = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);

// The date that can be late: a follow-up date, or a hackathon's apply-by date while you have not applied. '' when there is none.
export const deadlineOf = (it) => (it.group === 'hackathons' ? (APPLYING.includes(it.status) ? it.due || '' : '') : it.due || '');
// The date the row is sorted and shown by: the deadline if there is one, else when a hackathon starts. '' sorts last.
export const nextDateOf = (it) => deadlineOf(it) || (it.group === 'hackathons' ? it.starts || '' : '');
export const isOverdue = (it, today, closed = CLOSED) => !closed.includes(it.status) && !!deadlineOf(it) && deadlineOf(it) < today;

// 'needs' | 'waiting' | 'closed'
export function groupOf(it, today, closed = CLOSED) {
  if (closed.includes(it.status)) return 'closed';
  const d = deadlineOf(it);
  if (d && daysBetween(d, today) <= SOON) return 'needs'; // overdue, today, or within 7 days
  if (ACTIVE.includes(it.status)) return 'needs';
  if (it.status === 'Not started' && d) return 'needs';
  if (it.group === 'hackathons' && it.starts) { const n = daysBetween(it.starts, today); if (n >= 0 && n <= SOON) return 'needs'; }
  return 'waiting';
}
const byDate = (a, b) => { const x = nextDateOf(a) || '9999', y = nextDateOf(b) || '9999'; return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0; };
export function groupItems(items, today, closed = CLOSED) {
  const out = { needs: [], waiting: [], closed: [] };
  for (const it of items) out[groupOf(it, today, closed)].push(it);
  for (const k of Object.keys(out)) out[k].sort(byDate);
  return out;
}
