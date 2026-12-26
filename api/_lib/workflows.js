'use strict';
const gh = require('./github');

// Where a workflow's runs stand now, so the page can tell the run it starts from the ones before it.
async function start(c, token, wf) {
  const [latest] = await gh.listRuns(c, token, wf, 1);
  await gh.dispatch(c, token, wf);
  return { after: latest ? latest.id : 0 };
}
// What the page may see of a run. The link is built here from the numeric id, never taken from GitHub's reply.
function view(c, wf, run) {
  const state = run.status === 'completed'
    ? (run.conclusion === 'success' ? 'success' : run.conclusion === 'cancelled' ? 'cancelled' : 'failed')
    : run.status === 'in_progress' ? 'running' : 'queued';
  return { id: run.id, state, url: `${c.ghWeb}/${wf.owner}/${wf.repo}/actions/runs/${run.id}` };
}
module.exports = { start, view };
