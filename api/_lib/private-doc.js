'use strict';
// A private list kept as one file in the drafts repo (project ideas, the pipeline): read it, and replace it whole with a version check.
const gh = require('./github');
const { ApiError } = require('./http');

const SHA = /^[0-9a-f]{40}$/;
// fmt: { parse(text) -> items, clean(list) -> items, serialize(items), Invalid }; field: what the page calls the list in a save.
function privateDoc({ file, fmt, field, what, message }) {
  // A damaged file is reported, never a reason for the page around it not to open.
  async function load(c, token) {
    const f = await gh.getFile(c, token, c.drafts, file);
    if (!f) return { sha: null, items: [] };
    try { return { sha: f.sha, items: fmt.parse(f.text) }; } catch (e) { if (e instanceof fmt.Invalid) return { sha: f.sha, items: [], problem: `${e.message} Fix ${file} on GitHub.` }; throw e; }
  }
  async function save(c, token, b) {
    const now = await load(c, token); if (now.problem) throw new ApiError(422, 'unreadable', now.problem);
    if (b.sha !== null && (typeof b.sha !== 'string' || !SHA.test(b.sha))) throw new ApiError(400, 'bad_request', 'Missing file version.');
    if (now.sha !== b.sha) throw new ApiError(409, 'conflict', `Your ${what} changed on GitHub since you opened them. Nothing was overwritten.`);
    let items; try { items = fmt.clean(b[field]); } catch (e) { if (e instanceof fmt.Invalid) throw new ApiError(400, 'invalid', e.message); throw e; }
    return { sha: await gh.putFile(c, token, c.drafts, file, fmt.serialize(items), message, now.sha), items };
  }
  return { load, save };
}
module.exports = { privateDoc };
