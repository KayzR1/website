'use strict';
// Rules for projects.json, shared by the admin API, the hourly sync and the build.
// The admin can change a project's name, links and blurbs, its order, and whether it is hidden or new.
// It can never change a project's repo or add one; deleting one also adds its repo to "known", so the sync never re-adds it.

const LIMITS = { projects: 100, name: 60, url: 300, website: 1000, readme: 500 };
class ProjectError extends Error {}

const text = (v, label, max, min = 1) => {
  if (typeof v !== 'string') throw new ProjectError(`${label} must be text.`);
  const s = v.replace(/\s+/g, ' ').trim();
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new ProjectError(`${label} has a control character.`);
  if (s.length < min) throw new ProjectError(`${label} is required.`);
  if (s.length > max) throw new ProjectError(`${label} is too long (max ${max} characters).`);
  if (/[<>`*\[\]]/.test(s)) throw new ProjectError(`${label} can't contain < > [ ] * or backticks (it is copied into the GitHub README).`);
  return s;
};
const link = (v, label, required) => {
  const s = typeof v === 'string' ? v.trim() : v;
  if (s === '' || s === null || s === undefined) { if (required) throw new ProjectError(`${label} is required.`); return null; }
  if (typeof s !== 'string' || s.length > LIMITS.url || !/^https?:\/\/[^\s<>"'`()\[\]\\]+$/.test(s)) throw new ProjectError(`${label} must be a web address starting with http:// or https://, without spaces or brackets.`);
  try { new URL(s); } catch { throw new ProjectError(`${label} is not a valid web address.`); }
  return s;
};

const fields = (it) => ({
  name: text(it.name, 'Name', LIMITS.name),
  url: link(it.url, 'Link', true),
  live: link(it.live, 'Live link', false),
  website: text(it.website, 'Website blurb', LIMITS.website, 10),
  readme: text(it.readme, 'README line', LIMITS.readme, 10),
});

// the order of keys is the order in the file
const make = (base, f, hidden, isNew) => ({ slug: base.slug, name: f.name, repo: base.repo ?? null, url: f.url, live: f.live, website: f.website, readme: f.readme, ...(hidden ? { hidden: true } : {}), ...(isNew ? { new: true } : {}) });

function applyEdit(data, items) {
  if (!Array.isArray(items)) throw new ProjectError('Projects must be a list.');
  if (items.length > LIMITS.projects) throw new ProjectError('Too many projects.');
  const bySlug = new Map(data.projects.map((p) => [p.slug, p]));
  const seen = new Set();
  const projects = items.map((it) => {
    if (!it || typeof it !== 'object' || typeof it.slug !== 'string' || !bySlug.has(it.slug)) throw new ProjectError('Unknown project. Reload the list.');
    if (seen.has(it.slug)) throw new ProjectError('A project appears twice.');
    seen.add(it.slug);
    const base = bySlug.get(it.slug);
    return make(base, fields(it), it.hidden === true, base.new === true && it.new !== false); // "new" can only be cleared
  });
  const gone = data.projects.filter((p) => !seen.has(p.slug));
  const known = [...(data.known || [])];
  for (const p of gone) if (p.repo && !known.some((k) => k.toLowerCase() === p.repo.toLowerCase())) known.push(p.repo);
  const goneSlugs = new Set(gone.map((p) => p.slug));
  return { ...data, readme_order: (data.readme_order || []).filter((s) => !goneSlugs.has(s)), known, projects };
}

// What the sync adds: new entries at the end, marked "new". Skips anything already present, known or hidden.
function addEntries(data, entries) {
  const known = new Set((data.known || []).map((s) => s.toLowerCase()));
  const projects = [...data.projects], added = [];
  for (const e of entries) {
    if (e.repo && (known.has(e.repo.toLowerCase()) || projects.some((p) => p.repo && p.repo.toLowerCase() === e.repo.toLowerCase()))) continue;
    let slug = e.slug; while (projects.some((p) => p.slug === slug)) slug += '-2';
    const entry = { ...e, slug, new: true }; projects.push(entry); added.push(entry);
  }
  return { data: { ...data, known: [...(data.known || []), ...added.map((e) => e.repo).filter(Boolean)], projects }, added };
}

const visible = (data) => data.projects.filter((p) => !p.hidden);
const view = (p) => ({ slug: p.slug, name: p.name, repo: p.repo ?? null, url: p.url, live: p.live ?? null, website: p.website, readme: p.readme, hidden: p.hidden === true, new: p.new === true });
const serialize = (data) => JSON.stringify(data, null, 2) + '\n';

module.exports = { LIMITS, ProjectError, applyEdit, addEntries, visible, view, serialize };
