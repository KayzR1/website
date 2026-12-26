'use strict';
const { cfg } = require('./config');

class ApiError extends Error {
  constructor(status, code, message, extra) { super(message || code); this.status = status; this.code = code; this.extra = extra; }
}

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SECURITY = {
  'Content-Security-Policy': CSP,
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const applySecurity = (res) => { for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v); };

function addCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, cookie) : [cookie]);
}
function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}
function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
  return out;
}

function send(res, status, type, body) {
  applySecurity(res);
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.end(body);
}
const json = (res, status, obj) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj));
function fail(res, e) {
  if (e instanceof ApiError) return json(res, e.status, { ...e.extra, error: e.code, message: e.message });
  console.error('admin: unexpected error:', e && e.name); // name only: messages can echo request data
  return json(res, 500, { error: 'server_error', message: 'Something went wrong on the server.' });
}

// Reads: same-origin fetches or a direct visit, never cross-site.
function checkRead(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw new ApiError(403, 'forbidden', 'Cross-site request refused.');
}
// Writes: exact Origin, JSON only (forces a CORS preflight cross-site), custom header, size cap.
function checkWrite(req) {
  const c = cfg();
  if (req.headers.origin !== c.origin) throw new ApiError(403, 'bad_origin', 'Request origin not allowed.');
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new ApiError(403, 'bad_origin', 'Cross-site request refused.');
  if (!/^application\/json(;|$)/i.test(req.headers['content-type'] || '')) throw new ApiError(415, 'bad_content_type', 'JSON only.');
  if (req.headers['x-admin'] !== '1') throw new ApiError(403, 'forbidden', 'Missing admin header.');
  if (Number(req.headers['content-length'] || 0) > 100000) throw new ApiError(413, 'too_large', 'Request too large.');
}
// Image uploads: the raw bytes, as application/octet-stream, same Origin and header rules as every other write.
function checkUpload(req, maxBytes) {
  const c = cfg();
  if (req.headers.origin !== c.origin) throw new ApiError(403, 'bad_origin', 'Request origin not allowed.');
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new ApiError(403, 'bad_origin', 'Cross-site request refused.');
  if (!/^application\/octet-stream(;|$)/i.test(req.headers['content-type'] || '')) throw new ApiError(415, 'bad_content_type', 'Send the picture as application/octet-stream.');
  if (req.headers['x-admin'] !== '1') throw new ApiError(403, 'forbidden', 'Missing admin header.');
  if (Number(req.headers['content-length'] || 0) > maxBytes) throw new ApiError(413, 'too_large', 'That picture is too big.');
}
async function readRaw(req, maxBytes) {
  if (req.body !== undefined && req.body !== null) { // Vercel may have read it already
    if (Buffer.isBuffer(req.body) && req.body.length <= maxBytes) return req.body;
    throw new ApiError(413, 'too_large', 'That picture is too big.');
  }
  const chunks = []; let n = 0;
  for await (const ch of req) { n += ch.length; if (n > maxBytes) throw new ApiError(413, 'too_large', 'That picture is too big.'); chunks.push(ch); }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  let raw;
  if (req.body !== undefined && req.body !== null) { // Vercel may have parsed it already
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  } else {
    const chunks = []; let n = 0;
    for await (const ch of req) { n += ch.length; if (n > 100000) throw new ApiError(413, 'too_large', 'Request too large.'); chunks.push(ch); }
    raw = Buffer.concat(chunks).toString('utf8');
  }
  if (raw.length > 100000) throw new ApiError(413, 'too_large', 'Request too large.');
  try { const v = JSON.parse(raw || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* fall through */ }
  throw new ApiError(400, 'bad_json', 'Request body must be a JSON object.');
}
module.exports = { ApiError, applySecurity, addCookie, cookie, parseCookies, send, json, fail, checkRead, checkWrite, checkUpload, readJson, readRaw };
