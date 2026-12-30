'use strict';
const pf = require('./_lib/projects-format');
const { cfg, missing } = require('./_lib/config');
const { ApiError, json, fail, applySecurity, checkRead, checkWrite, readJson } = require('./_lib/http');
const { requireSession } = require('./_lib/session');
const gh = require('./_lib/github');
const wfs = require('./_lib/workflows');
const core = require('./_lib/notes-core');
const { forSpace } = require('./_lib/spaces');
const ideasFmt = require('./_lib/ideas-format');
const pushApi = require('./_lib/push-api');
const oppsApi = require('./_lib/opps-api');
const sheet = require('./_lib/pipeline-sheet');
const calendar = require('./_lib/calendar');
const { lookup } = require('./_lib/lookup');
const pipelineFmt = require('./_lib/pipeline-format');
const followups = require('./_lib/followups');

const FILE = 'projects.json';
const SHA = /^[0-9a-f]{40}$/;
const IDEAS = 'memory/ideas.json'; // in the private drafts repo

// Project ideas. A damaged file is reported, never a reason for the Projects tab not to open.
async function loadIdeas(c, token) {
  const f = await gh.getFile(c, token, c.drafts, IDEAS);
  if (!f) return { sha: null, items: [] };
  try { return { sha: f.sha, items: ideasFmt.parse(f.text) }; } catch (e) { if (e instanceof ideasFmt.IdeaError) return { sha: f.sha, items: [], problem: `${e.message} Fix ${IDEAS} on GitHub.` }; throw e; }
}
// The pipeline is read from your Google Sheet, never stored here. Its own tab asks for it with ?pipeline=1.
const pipelineReply = (r, c, extra = {}) => ({ pipeline: { ...extra, calendar: !calendar.setup(c).length, items: r.items, lists: r.lists, events: pipelineFmt.events(r.items), closed: pipelineFmt.CLOSED, limits: pipelineFmt.LIMITS, groups: pipelineFmt.GROUPS } });
const ideasReply = (i) => ({ ideas: { ...i, statuses: ideasFmt.STATUSES, limits: ideasFmt.LIMITS } });

async function load(c, token) {
  const file = await gh.getFile(c, token, c.site, FILE);
  if (!file) throw new ApiError(404, 'not_found', 'projects.json was not found.');
  try { return { sha: file.sha, data: JSON.parse(file.text) }; } catch { throw new ApiError(422, 'unreadable', 'projects.json is not valid JSON. Fix it on GitHub.'); }
}

// slug -> 'published' | 'draft', for the project pages that exist
async function pageStatus(c, token) {
  const cs = forSpace(c, 'projects');
  const names = async (t) => (await gh.listDir(cs, token, t, t.dir, true)).filter((f) => f.name.endsWith('.md')).map((f) => f.name.slice(0, -3));
  const out = {};
  for (const slug of await names(cs.drafts)) out[slug] = 'draft';
  for (const slug of await names(cs.site)) out[slug] = 'published';
  return out;
}
const reply = (c, sha, data, pages) => ({ sha, origin: c.origin, projects: data.projects.map((p) => ({ ...pf.view(p), page: pages[p.slug] || null })) });

// Hiding a project takes its page down (the text is kept as a draft); deleting it removes the page, its draft and its pictures.
// The build also skips the page of a hidden or missing project, so a failure here never leaves it on the site.
async function takeDownPages(c, token, before, after) {
  const cs = forSpace(c, 'projects'); const now = new Map(after.projects.map((p) => [p.slug, p]));
  const down = [], warnings = [];
  for (const p of before.projects) {
    const n = now.get(p.slug); const how = !n ? 'deleted' : n.hidden && !p.hidden ? 'hidden' : null;
    if (!how) continue;
    const at = (t) => gh.getFile(cs, token, t, core.pathOf(t, p.slug));
    try {
      const [pub, draft] = [await at(cs.site), await at(cs.drafts)];
      if (how === 'hidden' && pub) { const r = await core.write(cs, token, { action: 'unpublish', slug: p.slug, sha: pub.sha }); if (r.warning) warnings.push(r.warning); }
      if (how === 'deleted') {
        for (const [kind, f] of [['note', pub], ['draft', draft]]) if (f) { const r = await core.write(cs, token, { action: 'delete', kind, slug: p.slug, sha: f.sha }); if (r.warning) warnings.push(r.warning); }
      }
      if (how === 'deleted' ? pub || draft : pub) down.push({ slug: p.slug, name: p.name, how });
    } catch (e) {
      warnings.push(`The page of "${p.name}" could not be ${how === 'hidden' ? 'moved to drafts' : 'deleted'}${e instanceof ApiError ? ` (${e.message})` : ''}. The site will not show it anyway.`);
    }
  }
  return { down, warnings };
}

module.exports = async function handler(req, res) {
  try {
    applySecurity(res);
    const c = cfg();
    if (missing(c).length) throw new ApiError(503, 'not_configured', 'The admin page is not configured.');
    if (req.method === 'GET') checkRead(req);
    else if (req.method === 'POST') checkWrite(req);
    else throw new ApiError(405, 'method', 'Method not allowed.');
    const s = await requireSession(req, res, c);
    if (req.method === 'GET' && new URL(req.url, 'http://x').searchParams.has('push')) return json(res, 200, await pushApi.read(c, s.at));
    if (req.method === 'GET' && new URL(req.url, 'http://x').searchParams.has('opps')) return json(res, 200, await oppsApi.read(c, s.at));
    if (req.method === 'GET' && new URL(req.url, 'http://x').searchParams.has('pipeline')) {
      const need = sheet.setup(c); return json(res, 200, need.length ? { pipeline: { setup: need } } : pipelineReply(await followups.overlaid(c, s.at, await sheet.read(c), pipelineFmt.CLOSED), c));
    }
    if (req.method === 'GET') { const [{ sha, data }, ideas] = await Promise.all([load(c, s.at), loadIdeas(c, s.at)]); return json(res, 200, { ...reply(c, sha, data, await pageStatus(c, s.at)), ...ideasReply(ideas) }); }

    const b = await readJson(req);
    if (b.action === 'push') return json(res, 200, await pushApi.change(c, s.at, b));
    if (b.action === 'opps') return json(res, 200, await oppsApi.change(c, s.at, b)); // Add, Dismiss and Undo on the New screen
    if (b.action === 'pipeline') { if (sheet.setup(c).length) throw new ApiError(400, 'not_set_up', 'The sheet is not connected yet.'); const r = await followups.overlaid(c, s.at, await sheet.change(c, b), pipelineFmt.CLOSED); let calendarFailed = false; // the calendar follows the sheet; if it cannot, the change is still saved
      if (!calendar.setup(c).length) { try { await calendar.sync(c, r.items); } catch { calendarFailed = true; } }
      return json(res, 200, pipelineReply(r, c, calendarFailed ? { calendarFailed } : {})); }
    if (b.action === 'calendar') { // put every date in the sheet on the calendar now
      if (calendar.setup(c).length) throw new ApiError(400, 'not_set_up', 'The calendar is not connected yet.'); if (sheet.setup(c).length) throw new ApiError(400, 'not_set_up', 'The sheet is not connected yet.');
      return json(res, 200, { calendar: await calendar.sync(c, (await followups.overlaid(c, s.at, await sheet.read(c), pipelineFmt.CLOSED)).items) });
    }
    if (b.action === 'followup') { // "I followed up" on Today, and its Undo: kept in the drafts repo, the sheet is not written
      if (sheet.setup(c).length) throw new ApiError(400, 'not_set_up', 'The sheet is not connected yet.');
      const out = await followups.change(c, s.at, b, async (id, was) => { const it = (await sheet.read(c)).items.find((i) => i.id === id); if (!it || it.name !== was || it.group === 'hackathons') throw new ApiError(409, 'conflict', 'That row changed in the sheet. Refresh and try again.'); return it; });
      let calendarFailed = false; if (!calendar.setup(c).length) { try { await calendar.sync(c, (await followups.overlaid(c, s.at, await sheet.read(c), pipelineFmt.CLOSED)).items); } catch { calendarFailed = true; } }
      return json(res, 200, { followup: out, ...(calendarFailed ? { calendarFailed } : {}) });
    }
    if (b.action === 'lookup') return json(res, 200, await lookup({ group: b.group, name: b.name, role: b.role }));
    if (b.action === 'ideas') { // your project ideas, saved as one file
      const now = await loadIdeas(c, s.at); if (now.problem) throw new ApiError(422, 'unreadable', now.problem);
      if (b.sha !== null && (typeof b.sha !== 'string' || !SHA.test(b.sha))) throw new ApiError(400, 'bad_request', 'Missing file version.');
      if (now.sha !== b.sha) throw new ApiError(409, 'conflict', 'Your ideas changed on GitHub since you opened them. Nothing was overwritten.');
      let items; try { items = ideasFmt.clean(b.ideas); } catch (e) { if (e instanceof ideasFmt.IdeaError) throw new ApiError(400, 'invalid', e.message); throw e; }
      const newSha = await gh.putFile(c, s.at, c.drafts, IDEAS, ideasFmt.serialize(items), 'Update project ideas', now.sha);
      return json(res, 200, ideasReply({ sha: newSha, items }));
    }
    if (b.action !== 'save') throw new ApiError(400, 'bad_request', 'Unknown action.');
    if (typeof b.sha !== 'string' || !SHA.test(b.sha)) throw new ApiError(400, 'bad_request', 'Missing file version.');
    const { sha, data } = await load(c, s.at);
    if (sha !== b.sha) throw new ApiError(409, 'conflict', 'projects.json changed on GitHub since you opened it. Nothing was overwritten.');
    let next;
    try { next = pf.applyEdit(data, b.projects); } catch (e) { if (e instanceof pf.ProjectError) throw new ApiError(400, 'invalid', e.message); throw e; }
    if (JSON.stringify(next) === JSON.stringify(data)) return json(res, 200, { ...reply(c, sha, data, await pageStatus(c, s.at)), changed: false });
    const newSha = await gh.putFile(c, s.at, c.site, FILE, pf.serialize(next), 'Edit projects', sha); // GitHub checks the version again here
    // The README in KayzR1/KayzR1 follows projects.json. A refusal here (say, Actions not allowed yet) never undoes the save.
    let readme;
    try { readme = await wfs.start(c, s.at, c.workflows.readme); } catch (e) { readme = { problem: e instanceof ApiError ? e.message : 'The README update could not be started.' }; }
    const pages = await takeDownPages(c, s.at, data, next);
    return json(res, 200, { ...reply(c, newSha, next, await pageStatus(c, s.at)), changed: true, readme, pagesDown: pages.down, warnings: pages.warnings });
  } catch (e) { fail(res, e); }
};
