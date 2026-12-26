'use strict';
const { cfg } = require('./config');
const { ApiError } = require('./http');

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function send(c, token, method, url, body) {
  let r;
  try {
    r = await fetch(url, {
      method, signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(502, 'github_unreachable', 'Could not reach GitHub.'); }
  let data = null; try { data = await r.json(); } catch { /* empty body */ }
  return { status: r.status, data };
}
const call = (c, token, method, target, path, body, query = '') => send(c, token, method, `${c.ghApi}/repos/${target.owner}/${target.repo}/contents/${enc(path)}${query}`, body);
function mapError(status, ctx) {
  if (status === 401) return new ApiError(401, 'session_expired', 'GitHub no longer accepts this session. Sign in again.');
  if (status === 409 || status === 422) return new ApiError(409, 'conflict', 'This file changed on GitHub since you opened it (or already exists). Nothing was overwritten.');
  if (status === 403 || status === 404) return new ApiError(502, 'github_denied', `GitHub refused ${ctx}. Is the app installed on both repositories with Contents read and write?`);
  if (status === 429) return new ApiError(502, 'github_rate_limited', 'GitHub is rate limiting. Try again in a minute.');
  return new ApiError(502, 'github_error', `GitHub returned an error (${status}).`);
}
const ref = (t) => (t.branch ? `?ref=${encodeURIComponent(t.branch)}` : '');

async function getFile(c, token, target, path) {
  const r = await call(c, token, 'GET', target, path, null, ref(target));
  if (r.status === 404 && r.data && /not found/i.test(r.data.message || '')) return null;
  if (r.status !== 200 || Array.isArray(r.data) || r.data.type !== 'file') throw mapError(r.status, 'a read');
  const buf = Buffer.from(r.data.content || '', 'base64');
  return { sha: r.data.sha, buf, text: buf.toString('utf8') };
}
async function listDir(c, token, target, dir, allowMissing = false) {
  const r = await call(c, token, 'GET', target, dir, null, ref(target));
  if (allowMissing && r.status === 404) return []; // drafts/ does not exist until the first draft
  if (r.status !== 200 || !Array.isArray(r.data)) throw mapError(r.status, 'a listing');
  return r.data.filter((f) => f.type === 'file').map((f) => ({ name: f.name, sha: f.sha }));
}
async function putFile(c, token, target, path, content, message, sha) { // content: text or a Buffer
  const r = await call(c, token, 'PUT', target, path, { message, content: (Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')).toString('base64'), ...(target.branch ? { branch: target.branch } : {}), ...(sha ? { sha } : {}) });
  if (r.status !== 200 && r.status !== 201) throw mapError(r.status, 'a write');
  return r.data.content.sha;
}
async function deleteFile(c, token, target, path, message, sha) {
  const r = await call(c, token, 'DELETE', target, path, { message, sha, ...(target.branch ? { branch: target.branch } : {}) });
  if (r.status !== 200) throw mapError(r.status, 'a delete');
}

// GitHub Actions: only ever the workflows named in config.js, on the configured branch, with no inputs.
function actionsError(status, w) {
  if (status === 401) return new ApiError(401, 'session_expired', 'GitHub no longer accepts this session. Sign in again.');
  if (status === 403 || status === 404) return new ApiError(502, 'actions_denied', `GitHub would not let the admin page use Actions on ${w.owner}/${w.repo}. In the GitHub App's settings set Actions to Read and write and install the app on ${w.owner}/${w.repo}, then sign out and back in here.`);
  if (status === 429) return new ApiError(502, 'github_rate_limited', 'GitHub is rate limiting. Try again in a minute.');
  return new ApiError(502, 'github_error', `GitHub returned an error (${status}).`);
}
const workflowUrl = (c, w) => `${c.ghApi}/repos/${w.owner}/${w.repo}/actions/workflows/${w.file}`;
async function listRuns(c, token, w, count) { // newest first
  const r = await send(c, token, 'GET', `${workflowUrl(c, w)}/runs?branch=${encodeURIComponent(c.workflowRef)}&per_page=${count}`);
  if (r.status !== 200 || !r.data || !Array.isArray(r.data.workflow_runs)) throw actionsError(r.status, w);
  return r.data.workflow_runs.map((x) => ({ id: x.id, status: x.status, conclusion: x.conclusion }));
}
async function dispatch(c, token, w) {
  const r = await send(c, token, 'POST', `${workflowUrl(c, w)}/dispatches`, { ref: c.workflowRef });
  if (r.status !== 204) throw actionsError(r.status, w);
}
module.exports = { getFile, listDir, putFile, deleteFile, listRuns, dispatch };
