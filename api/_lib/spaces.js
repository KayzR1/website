'use strict';
// The editor writes two kinds of pages with the same code: notes (notes/<slug>.md, drafts in drafts/) and project pages
// (projects/<slug>.md, drafts in drafts/projects/). A project page belongs to a project in projects.json and has the same
// address as the project. forSpace returns the config with the folders switched, so nothing else needs to know the difference.
const fmt = require('./note-format');
const gh = require('./github');
const { ApiError } = require('./http');

const SPACES = ['notes', 'projects'];
const BLANK = /^\s*(#{1,6}\s.*)?$/; // a line with nothing, or only a heading

async function projectFor(c, token, slug) {
  const file = await gh.getFile(c, token, c.site, 'projects.json');
  if (!file) throw new ApiError(404, 'not_found', 'projects.json was not found.');
  let data; try { data = JSON.parse(file.text); } catch { throw new ApiError(422, 'unreadable', 'projects.json is not valid JSON. Fix it on GitHub.'); }
  return (data.projects || []).find((p) => p.slug === slug) || null;
}
// a project page needs its project: drafts for any project, publishing only for one that is shown, and never an empty scaffold
async function gate(c, token, slug, action, f) {
  const p = await projectFor(c, token, slug);
  if (!p) throw new ApiError(400, 'no_such_project', 'There is no project with this address. A project page has the same address as its project.');
  if (action !== 'publish') return;
  if (p.hidden) throw new ApiError(400, 'project_hidden', 'This project is hidden. Unhide it in the Projects tab and save, then publish its page.');
  if (f.body.split('\n').every((l) => BLANK.test(l))) throw new ApiError(400, 'invalid', 'Write something under the headings first. Only the headings are there.');
}
function forSpace(c, name) {
  if (!SPACES.includes(name)) throw new ApiError(400, 'bad_request', 'Unknown kind of page.');
  if (name === 'notes') return c;
  const d = { ...c, site: { ...c.site, dir: 'projects' }, drafts: { ...c.drafts, dir: 'drafts/projects' } };
  d.foldersMayBeMissing = true; // projects/ and drafts/projects/ do not exist until the first page
  d.gate = (token, slug, action, f) => gate(d, token, slug, action, f);
  return d;
}
module.exports = { SPACES, forSpace, projectFor };
