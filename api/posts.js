'use strict';
const cf = require('./_lib/candidates-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const imgfmt = require('./_lib/image-format');
const li = require('./_lib/linkedin-format');

const ID = /^cand-\d{4}-\d{2}-\d{2}-[a-z0-9]{1,8}$/;

const SHA = /^[0-9a-f]{40}$/;
const ACTIONS = ['answer', 'skip', 'restore', 'edit-draft', 'posted', 'unpost', 'redraft'];
const FILES = { candidates: 'memory/candidates.json', review: 'memory/review.json', linkedin: 'memory/linkedin.json' };
const sha = (v) => { if (v !== null && (typeof v !== 'string' || !SHA.test(v))) throw new ApiError(400, 'bad_request', 'Missing file version.'); return v; };
const guard = (fn) => { try { return fn(); } catch (e) { if (e instanceof cf.CandidateError) throw new ApiError(400, 'invalid', e.message); throw e; } };
const guard2 = (fn) => { try { return fn(); } catch (e) { if (e instanceof li.LinkedinError) throw new ApiError(400, 'invalid', e.message); throw e; } };
const unreadable = (e, file) => { if (e instanceof cf.CandidateError) throw new ApiError(422, 'unreadable', `${e.message} Fix ${file} on GitHub.`); throw e; };

async function loadCandidates(c, token) {
  const f = await gh.getFile(c, token, c.drafts, FILES.candidates);
  if (!f) return { sha: null, list: [] };
  try { return { sha: f.sha, list: cf.parseCandidates(f.text) }; } catch (e) { return unreadable(e, FILES.candidates); }
}
async function loadLinkedin(c, token) {
  const f = await gh.getFile(c, token, c.drafts, FILES.linkedin);
  if (!f) return { sha: null, ...li.EMPTY };
  try { return { sha: f.sha, ...li.parse(f.text) }; } catch (e) { if (e instanceof li.LinkedinError) throw new ApiError(422, 'unreadable', `${e.message} Fix ${FILES.linkedin} on GitHub.`); throw e; }
}
async function loadReview(c, token) {
  const f = await gh.getFile(c, token, c.drafts, FILES.review);
  if (!f) return cf.EMPTY_REVIEW;
  try { return cf.parseReview(f.text); } catch (e) { return unreadable(e, FILES.review); }
}
const view = (x) => ({ id: x.id, status: x.status, title: x.title, why: x.why, question: x.question, answer: x.answer, score: x.score, created: x.created, entries: x.entries, draft: x.draft || null, postedAt: x.postedAt || null });
const newestFirst = (list) => [...list].sort((a, b) => (a.created < b.created ? 1 : -1)).map(view);

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);

    if (req.method === 'GET') {
      const want = new URL(req.url, 'http://x').searchParams.get('image');
      if (want !== null) { // the picture of a drafted story's demo, for the preview and the download
        if (!ID.test(want)) throw new ApiError(400, 'invalid', 'Bad story id.');
        for (const ext of ['jpg', 'png']) {
          const f = await gh.getFile(c, s.at, c.drafts, `memory/images/${want}.${ext}`); if (!f) continue;
          let info; try { info = imgfmt.inspect(f.buf); } catch (e) { if (e instanceof imgfmt.ImageError) throw new ApiError(422, 'unreadable', 'That picture is not a plain image.'); throw e; }
          res.statusCode = 200; res.setHeader('Content-Type', info.type); res.setHeader('Content-Length', f.buf.length); res.setHeader('Content-Disposition', `inline; filename="${want}.${info.ext}"`); return res.end(f.buf);
        }
        throw new ApiError(404, 'not_found', 'That story has no picture.');
      }
      const [cands, review, pics, linkedin] = await Promise.all([loadCandidates(c, s.at), loadReview(c, s.at), gh.listDir(c, s.at, c.drafts, 'memory/images', true), loadLinkedin(c, s.at)]);
      return json(res, 200, { limits: cf.LIMITS, linkedinLimits: li.LIMITS, linkedin, sha: cands.sha, review, pictures: pics.map((f) => f.name.replace(/\.(jpg|png)$/, '')), candidates: newestFirst(cands.list) });
    }

    const b = await readJson(req);
    if (b.action === 'linkedin') { // your profile and past posts, saved as one file
      const now = await loadLinkedin(c, s.at); if (now.sha !== sha(b.sha ?? null)) throw new ApiError(409, 'conflict', 'Your LinkedIn notes changed on GitHub since you opened them. Nothing was overwritten.');
      const data = guard2(() => li.clean({ profile: b.profile, posts: b.posts })); const newSha = await gh.putFile(c, s.at, c.drafts, FILES.linkedin, li.serialize(data), 'Update LinkedIn notes', now.sha);
      return json(res, 200, { linkedin: { sha: newSha, ...data } });
    }
    if (!ACTIONS.includes(b.action)) throw new ApiError(400, 'bad_request', 'Unknown action.');
    const expected = sha(b.sha);
    if (typeof b.id !== 'string') throw new ApiError(400, 'bad_request', 'Missing id.');
    const answer = b.action === 'answer' ? guard(() => cf.cleanAnswer(typeof b.answer === 'string' ? b.answer : bad())) : null;
    const cur = await loadCandidates(c, s.at);
    if (cur.sha !== expected) throw new ApiError(409, 'conflict', 'The posts changed on GitHub since you opened them. Nothing was overwritten.');
    const at = cur.list.findIndex((x) => x.id === b.id);
    if (at < 0) throw new ApiError(404, 'not_found', 'That story no longer exists.');
    const next = [...cur.list], x = next[at], now = new Date().toISOString();
    const need = (...ok) => { if (!ok.includes(x.status)) throw new ApiError(409, 'state', 'That story is not in the right state for this. Refresh and try again.'); };
    if (b.action === 'answer') { need('new', 'answered'); next[at] = { ...x, answer, status: answer ? 'answered' : 'new', updated: now }; }
    else if (b.action === 'skip') { need('new', 'answered', 'drafted'); next[at] = { ...x, status: 'skipped', updated: now }; }
    else if (b.action === 'restore') { need('skipped'); next[at] = { ...x, status: x.draft ? 'drafted' : x.answer ? 'answered' : 'new', updated: now }; }
    else if (b.action === 'edit-draft') {
      need('drafted'); const text = guard(() => cf.cleanPost(typeof b.text === 'string' ? b.text : bad('The post must be text.'))), comment = guard(() => cf.cleanComment(typeof b.comment === 'string' ? b.comment : bad('The first comment must be text.')));
      next[at] = { ...x, draft: { ...x.draft, text, comment, ...(text !== x.draft.text || comment !== x.draft.comment ? { edited: true } : {}) }, updated: now };
    }
    else if (b.action === 'posted') { need('drafted'); next[at] = { ...x, status: 'posted', postedAt: now, updated: now }; }
    else if (b.action === 'unpost') { need('posted'); const { postedAt, ...rest } = x; next[at] = { ...rest, status: 'drafted', updated: now }; }
    else { need('drafted'); const { draft, ...rest } = x; next[at] = { ...rest, status: 'answered', updated: now }; } // redraft: the next run writes a new draft
    const newSha = await gh.putFile(c, s.at, c.drafts, FILES.candidates, cf.serializeCandidates(next), 'Update post candidate', cur.sha);
    if (b.action === 'redraft') for (const ext of ['jpg', 'png']) { // the next daily run takes a new picture along with the new draft
      const pic = await gh.getFile(c, s.at, c.drafts, `memory/images/${x.id}.${ext}`); if (pic) await gh.deleteFile(c, s.at, c.drafts, `memory/images/${x.id}.${ext}`, 'Remove demo picture so it is retaken', pic.sha);
    }
    return json(res, 200, { sha: newSha, candidates: newestFirst(next) });
  } catch (e) { fail(res, e); }
};
function bad(m = 'The answer must be text.') { throw new ApiError(400, 'invalid', m); }
