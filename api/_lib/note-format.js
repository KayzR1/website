'use strict';
// Shared by the admin API and scripts/build.mjs, so a note the admin accepts is always one the build accepts.
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 60, MAX_TITLE = 120, MAX_BODY_BYTES = 50000;

class NoteError extends Error {}
const bad = (m) => { throw new NoteError(m); };

function slug(s) {
  if (typeof s !== 'string' || s.length > MAX_SLUG || !SLUG_RE.test(s)) bad('Slug must use lowercase letters, numbers and single hyphens, up to 60 characters.');
  return s;
}
function title(t) {
  if (typeof t !== 'string') bad('Title is required.');
  const v = t.normalize('NFC').trim().replace(/[ \t]+/g, ' ');
  if (!v) bad('Title is required.');
  if (v.length > MAX_TITLE) bad('Title can be up to 120 characters.');
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) bad('Title cannot contain line breaks or control characters.');
  return v;
}
// YYYY-MM or YYYY-MM-DD, a real calendar date, 1970 to 2100
function date(d) {
  const m = typeof d === 'string' && /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(d);
  if (!m) bad('Date must be YYYY-MM or YYYY-MM-DD.');
  const y = +m[1], mo = +m[2], da = m[3] === undefined ? 1 : +m[3];
  if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || da < 1 || da > new Date(Date.UTC(y, mo, 0)).getUTCDate()) bad('That date does not exist.');
  return d;
}
function body(b, { required = false } = {}) {
  if (typeof b !== 'string') bad('Body must be text.');
  const v = b.replace(/\r\n?/g, '\n');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) bad('Body contains control characters.');
  const t = v.trim();
  if (required && !t) bad('Write something in the body first.');
  if (Buffer.byteLength(t, 'utf8') > MAX_BODY_BYTES) bad('Body is too long (50 KB limit).');
  return t;
}
function serialize({ title: t, date: d, body: b }) {
  return `---\ntitle: ${t}\ndate: ${d}\n---\n\n${b}\n`;
}
function parse(raw) {
  const m = String(raw).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n+([\s\S]*)$/);
  if (!m) bad('Missing front matter (--- title and date ---).');
  const meta = {};
  for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return { title: title(meta.title), date: date(meta.date), body: body(m[2]) };
}
module.exports = { SLUG_RE, MAX_SLUG, MAX_TITLE, MAX_BODY_BYTES, NoteError, slug, title, date, body, serialize, parse };
