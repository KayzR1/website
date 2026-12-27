'use strict';
// What a note editor does with GitHub: list, read, save a draft, publish, unpublish, delete. api/notes.js is the HTTP
// front of it; api/projects.js uses the same functions to take a project's page down when you hide or delete the project.
const fmt = require('./note-format');
const { ApiError } = require('./http');
const gh = require('./github');
const images = require('./images');

const SHA = /^[0-9a-f]{40}$/;
const sha = (v, required) => {
  if (v === undefined || v === null || v === '') { if (required) throw new ApiError(400, 'bad_request', 'Missing file version.'); return undefined; }
  if (typeof v !== 'string' || !SHA.test(v)) throw new ApiError(400, 'bad_request', 'Invalid file version.');
  return v;
};
const invalid = (e) => { if (e instanceof fmt.NoteError) throw new ApiError(400, 'invalid', e.message); throw e; };
const guard = (fn) => { try { return fn(); } catch (e) { return invalid(e); } };

const kindTarget = (c, kind) => (kind === 'note' ? c.site : kind === 'draft' ? c.drafts : null);
const pathOf = (t, slug) => `${t.dir}/${slug}.md`;
function targetFor(c, kind) {
  const t = kindTarget(c, kind);
  if (!t) throw new ApiError(400, 'bad_request', 'Unknown kind.');
  return t;
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
async function entries(c, token, target) {
  // Git does not keep an empty folder: after your last note is deleted the folder is gone, and that is an empty list, not an error.
  const files = (await gh.listDir(c, token, target, target.dir, true)).filter((f) => /\.md$/.test(f.name));
  const rows = await pool(files, 5, async (f) => {
    const slug = f.name.replace(/\.md$/, '');
    try {
      fmt.slug(slug);
      const file = await gh.getFile(c, token, target, `${target.dir}/${f.name}`);
      const n = fmt.parse(file.text);
      return { slug, title: n.title, date: n.date, sha: file.sha };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      return { slug, title: slug, date: '', sha: f.sha, invalid: true };
    }
  });
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}
const view = (kind, slug, n, fileSha) => ({ kind, slug, title: n.title, date: n.date, body: n.body, sha: fileSha });

async function readOne(c, token, q) {
  const kind = q.get('kind'); const t = targetFor(c, kind);
  const slug = guard(() => fmt.slug(q.get('slug')));
  const file = await gh.getFile(c, token, t, pathOf(t, slug));
  if (!file) throw new ApiError(404, 'not_found', 'That note no longer exists.');
  let n; try { n = fmt.parse(file.text); } catch (e) { throw new ApiError(422, 'unreadable', `This file can't be opened here: ${e.message} Delete it, or fix it on GitHub.`); }
  return { note: view(kind, slug, n, file.sha) };
}

const fields = (b, requireBody) => guard(() => ({ slug: fmt.slug(b.slug), title: fmt.title(b.title), date: fmt.date(b.date), body: fmt.body(b.body, { required: requireBody }) }));

async function write(c, token, b) {
  switch (b.action) {
    case 'save': { // always a draft in the private repo
      const f = fields(b, false); const s = sha(b.sha);
      if (c.gate) await c.gate(token, f.slug, 'save', f);
      if (!s && await gh.getFile(c, token, c.site, pathOf(c.site, f.slug))) throw new ApiError(409, 'slug_taken', 'A published note already uses this slug.');
      const newSha = await gh.putFile(c, token, c.drafts, pathOf(c.drafts, f.slug), fmt.serialize(f), `Save draft: ${f.slug}`, s);
      return { saved: view('draft', f.slug, f, newSha) };
    }
    case 'publish': {
      const f = fields(b, true); const s = sha(b.sha);
      if (c.gate) await c.gate(token, f.slug, 'publish', f);
      if (!['new', 'draft', 'note'].includes(b.from)) throw new ApiError(400, 'bad_request', 'Unknown source.');
      await images.promote(c, token, f.slug, f.body); // the pictures go public first; if one is missing, nothing is published
      if (b.from === 'note') {
        const newSha = await gh.putFile(c, token, c.site, pathOf(c.site, f.slug), fmt.serialize(f), `Update note: ${f.slug}`, sha(b.sha, true));
        return { saved: view('note', f.slug, f, newSha), draftRemoved: false, warning: await images.afterPublish(c, token, f.slug, f.body) };
      }
      let newSha;
      try { newSha = await gh.putFile(c, token, c.site, pathOf(c.site, f.slug), fmt.serialize(f), `Publish note: ${f.slug}`); }
      catch (e) { if (e instanceof ApiError && e.code === 'conflict') throw new ApiError(409, 'slug_taken', 'A published note already uses this slug.'); throw e; }
      let draftRemoved = false, warning;
      if (b.from === 'draft' && s) {
        try { await gh.deleteFile(c, token, c.drafts, pathOf(c.drafts, f.slug), `Remove draft after publish: ${f.slug}`, s); draftRemoved = true; }
        catch { warning = 'Published, but the old draft could not be removed (it changed or GitHub refused). Delete it from the list.'; }
      }
      warning = [warning, await images.afterPublish(c, token, f.slug, f.body)].filter(Boolean).join(' ') || undefined;
      return { saved: view('note', f.slug, f, newSha), draftRemoved, warning };
    }
    case 'unpublish': { // note becomes a draft; the build removes the page, list entry and sitemap entry
      const slug = guard(() => fmt.slug(b.slug)); const s = sha(b.sha, true);
      const file = await gh.getFile(c, token, c.site, pathOf(c.site, slug));
      if (!file) throw new ApiError(404, 'not_found', 'That note no longer exists.');
      if (file.sha !== s) throw new ApiError(409, 'conflict', 'This note changed on GitHub since you opened it. Nothing was changed.');
      if (await gh.getFile(c, token, c.drafts, pathOf(c.drafts, slug))) throw new ApiError(409, 'draft_exists', 'A draft with this slug already exists. Delete or publish it first.');
      await images.stageFromPublic(c, token, slug); // its pictures go back to the private repo with it
      const draftSha = await gh.putFile(c, token, c.drafts, pathOf(c.drafts, slug), file.text, `Unpublished note kept as draft: ${slug}`);
      try { await gh.deleteFile(c, token, c.site, pathOf(c.site, slug), `Unpublish note: ${slug}`, s); }
      catch (e) { throw new ApiError(502, 'partial', 'A draft copy was saved, but the note is still published. Try Unpublish again.'); }
      return { draftSha, warning: await images.removePublic(c, token, slug) };
    }
    case 'delete': {
      const slug = guard(() => fmt.slug(b.slug)); const t = targetFor(c, b.kind);
      await gh.deleteFile(c, token, t, pathOf(t, slug), `Delete ${b.kind}: ${slug}`, sha(b.sha, true));
      return { deleted: true, warning: await images.removeEverything(c, token, slug, { publicToo: b.kind === 'note' }) };
    }
    default: throw new ApiError(400, 'bad_request', 'Unknown action.');
  }
}

module.exports = { sha, guard, entries, readOne, write, pathOf };
