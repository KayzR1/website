'use strict';
// The homepage paragraphs (home.json) and the "Currently" line of the profile README. Plain text only.
// Shared by the admin API and scripts/build.mjs, so what the admin accepts is what the build can show.
const MAX_PARAGRAPHS = 5, MAX_PARAGRAPH = 280, MAX_CURRENTLY = 200;
const LIMITS = { maxParagraphs: MAX_PARAGRAPHS, maxParagraph: MAX_PARAGRAPH, maxCurrently: MAX_CURRENTLY };

class HomeError extends Error {}
const bad = (m) => { throw new HomeError(m); };

// one line of plain text. `forbidden` lists characters that would turn into markup somewhere.
function line(t, max, label, forbidden) {
  if (typeof t !== 'string') bad(`${label} must be text.`);
  const v = t.normalize('NFC').trim().replace(/[ \t]+/g, ' ');
  if (!v) bad(`${label} cannot be empty.`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) bad(`${label} must be plain text on one line.`);
  if (v.length > max) bad(`${label} can be up to ${max} characters.`);
  const hit = forbidden.exec(v); if (hit) bad(`${label} is plain text: please leave out ${hit[0]}`);
  return v;
}
const paragraph = (t, i) => line(t, MAX_PARAGRAPH, `Paragraph ${i + 1}`, /[<>]/);
function paragraphs(list) {
  if (!Array.isArray(list) || !list.length) bad('The home page needs at least one paragraph.');
  if (list.length > MAX_PARAGRAPHS) bad(`The home page can have up to ${MAX_PARAGRAPHS} paragraphs.`);
  return list.map(paragraph);
}
// the README is Markdown, so characters that would format or link are refused
const currently = (t) => line(t, MAX_CURRENTLY, 'The Currently line', /[<>`*[\]\\]/);

function parseHome(text) {
  let d; try { d = JSON.parse(text); } catch { bad('home.json is not valid JSON.'); }
  return { paragraphs: paragraphs(d && d.paragraphs) };
}
const serializeHome = (paragraphList) => `${JSON.stringify({ paragraphs: paragraphList }, null, 2)}\n`;

const CURRENTLY = /^(\*\*Currently:\*\* )(.*?)(\r?)$/gm;
function currentlyOf(readme) { // the text after "**Currently:** ", or null unless there is exactly one such line
  const all = [...String(readme).matchAll(CURRENTLY)];
  return all.length === 1 ? all[0][2] : null;
}
function withCurrently(readme, value) { // only that line's text changes
  if (currentlyOf(readme) === null) bad('The README has no single "**Currently:**" line to edit.');
  return String(readme).replace(CURRENTLY, (_, label, __, cr) => `${label}${value}${cr}`);
}
module.exports = { LIMITS, HomeError, paragraphs, currently, parseHome, serializeHome, currentlyOf, withCurrently };
