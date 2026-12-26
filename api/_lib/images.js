'use strict';
// A note's pictures. New pictures wait in the private drafts repo (drafts/img/<note>/<name>) until the note is
// published; then the ones its text uses are copied to the public repo (notes/img/<note>/<name>).
const imgfmt = require('./image-format');
const gh = require('./github');
const { ApiError } = require('./http');

const dir = (t, slug) => `${t.dir}/img/${slug}`;
const file = (t, slug, name) => `${dir(t, slug)}/${name}`;
const list = async (c, token, t, slug) => (await gh.listDir(c, token, t, dir(t, slug), true)).filter((f) => imgfmt.NAME_RE.test(f.name));
const repos = (c) => ({ pub: c.site, priv: c.drafts }); // public repo, private repo

async function copy(c, token, from, to, slug, name, message) {
  const f = await gh.getFile(c, token, from, file(from, slug, name));
  if (!f) throw new ApiError(400, 'image_missing', 'A picture in this note is missing. Remove it from the text or add it again.');
  imgfmt.inspect(f.buf); // never copy anything that would not be accepted as an upload
  try { await gh.putFile(c, token, to, file(to, slug, name), f.buf, message); }
  catch (e) { if (!(e instanceof ApiError && e.code === 'conflict')) throw e; /* already there: names are random, so it is the same picture */ }
}
async function removeAll(c, token, t, slug, except = new Set()) { // -> how many could not be deleted
  let failed = 0;
  for (const f of await list(c, token, t, slug)) {
    if (except.has(f.name)) continue;
    try { await gh.deleteFile(c, token, t, file(t, slug, f.name), `Remove image: ${slug}`, f.sha); } catch { failed++; }
  }
  return failed;
}
const warn = (n, where, slug) => (n ? `${n} picture${n > 1 ? 's' : ''} could not be removed from ${where}. Delete the folder img/${slug} there by hand.` : undefined);

// before the note text is published: the pictures it uses must be public. Throws (and changes nothing public) if one is missing.
async function promote(c, token, slug, body) {
  if (imgfmt.foreign(body, slug, c.site.dir)) throw new ApiError(400, 'image_foreign', 'This page shows a picture that belongs to another page. Remove it, or add the picture to this page again.');
  const want = imgfmt.refs(body, slug, c.site.dir); if (!want.length) return;
  const { pub, priv } = repos(c);
  const have = new Set((await list(c, token, pub, slug)).map((f) => f.name)), staged = new Set((await list(c, token, priv, slug)).map((f) => f.name));
  const missing = want.filter((n) => !have.has(n) && !staged.has(n));
  if (missing.length) throw new ApiError(400, 'image_missing', `${missing.length === 1 ? 'A picture' : `${missing.length} pictures`} in this note ${missing.length === 1 ? 'is' : 'are'} missing. Remove ${missing.length === 1 ? 'it' : 'them'} from the text or add ${missing.length === 1 ? 'it' : 'them'} again.`);
  for (const n of want) if (!have.has(n)) await copy(c, token, priv, pub, slug, n, `Add image: ${slug}`);
}
// after it is published: nothing stays in the private repo, and the public repo keeps only what the text uses
async function afterPublish(c, token, slug, body) {
  const { pub, priv } = repos(c);
  const failed = (await removeAll(c, token, priv, slug)) + (await removeAll(c, token, pub, slug, new Set(imgfmt.refs(body, slug, c.site.dir))));
  return warn(failed, 'the repositories', slug);
}
// unpublish: the pictures go back to the private repo with the note, before anything is deleted
async function stageFromPublic(c, token, slug) {
  const { pub, priv } = repos(c);
  const staged = new Set((await list(c, token, priv, slug)).map((f) => f.name));
  for (const f of await list(c, token, pub, slug)) if (!staged.has(f.name)) await copy(c, token, pub, priv, slug, f.name, `Keep image with draft: ${slug}`);
}
const removePublic = async (c, token, slug) => warn(await removeAll(c, token, c.site, slug), 'the public repository', slug);
async function removeEverything(c, token, slug, { publicToo }) {
  const failed = (await removeAll(c, token, c.drafts, slug)) + (publicToo ? await removeAll(c, token, c.site, slug) : 0);
  return warn(failed, 'the repositories', slug);
}
module.exports = { list, promote, afterPublish, stageFromPublic, removePublic, removeEverything, file };
