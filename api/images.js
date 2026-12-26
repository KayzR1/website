'use strict';
const crypto = require('node:crypto');
const fmt = require('./_lib/note-format');
const imgfmt = require('./_lib/image-format');
const images = require('./_lib/images');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkUpload, readRaw } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const { forSpace } = require('./_lib/spaces');

const spaceOf = (q) => q.get('space') || 'notes';
const slugOf = (q) => { try { return fmt.slug(q.get('slug')); } catch (e) { if (e instanceof fmt.NoteError) throw new ApiError(400, 'invalid', e.message); throw e; } };

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const base = cfg();
    if (missing(base).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkUpload(req, imgfmt.MAX_BYTES + 1000);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, base);
    const q = new URL(req.url, 'http://x').searchParams; const slug = slugOf(q); const space = spaceOf(q); const c = forSpace(base, space);

    if (req.method === 'GET') { // a picture for the editor's preview: still waiting in drafts, or already public
      const name = q.get('name'); if (!imgfmt.NAME_RE.test(name || '')) throw new ApiError(400, 'invalid', 'Bad picture name.');
      const f = (await gh.getFile(c, s.at, c.drafts, images.file(c.drafts, slug, name))) || (await gh.getFile(c, s.at, c.site, images.file(c.site, slug, name)));
      if (!f) throw new ApiError(404, 'not_found', 'That picture does not exist.');
      const info = imgfmt.inspect(f.buf);
      res.statusCode = 200; res.setHeader('Content-Type', info.type); res.setHeader('Content-Length', f.buf.length); return res.end(f.buf);
    }

    const buf = await readRaw(req, imgfmt.MAX_BYTES);
    let info; try { info = imgfmt.inspect(buf); } catch (e) { if (e instanceof imgfmt.ImageError) throw new ApiError(400, 'invalid_image', e.message); throw e; }
    const note = (await gh.getFile(c, s.at, c.drafts, `${c.drafts.dir}/${slug}.md`)) || (await gh.getFile(c, s.at, c.site, `${c.site.dir}/${slug}.md`));
    if (!note) throw new ApiError(404, 'not_found', 'Save the page first, then add pictures.');
    const count = (await images.list(c, s.at, c.drafts, slug)).length + (await images.list(c, s.at, c.site, slug)).length;
    if (count >= imgfmt.MAX_PER_NOTE) throw new ApiError(400, 'too_many', `A note can have ${imgfmt.MAX_PER_NOTE} pictures at most.`);
    const name = `${crypto.randomBytes(8).toString('hex')}.${info.ext}`;
    await gh.putFile(c, s.at, c.drafts, images.file(c.drafts, slug, name), buf, `Add image: ${slug}`);
    return json(res, 200, { name, path: `/${space}/img/${slug}/${name}`, bytes: buf.length, width: info.width, height: info.height });
  } catch (e) { fail(res, e); }
};
