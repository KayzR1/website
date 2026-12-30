'use strict';
// The phones that may be notified, saved in memory/push.json in the private drafts repo. Pure: no network.
const crypto = require('node:crypto');

const LIMITS = { devices: 5, endpoint: 600 };
const DEFAULT_HOSTS = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']; // plus *.notify.windows.com
class PushError extends Error {}
const bad = (m) => { throw new PushError(m); };

const idOf = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 12);
const b64u = (s, n) => typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s, 'base64url').length === n;

// a subscription from the browser -> { endpoint, keys: { p256dh, auth } }. The server later sends to this address, so it must be a real push service (hosts null: already checked).
function clean(s, hosts = DEFAULT_HOSTS) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) bad('That is not a subscription.');
  let u; try { u = new URL(s.endpoint); } catch { bad('That is not a push address.'); }
  if (typeof s.endpoint !== 'string' || s.endpoint.length > LIMITS.endpoint || u.protocol !== 'https:' || u.username || u.password || u.port) bad('That is not a push address.');
  if (hosts && !hosts.includes(u.hostname) && !u.hostname.endsWith('.notify.windows.com')) bad('That push service is not one Cortex sends to.');
  const k = s.keys; if (!k || !b64u(k.p256dh, 65) || !b64u(k.auth, 16)) bad('The subscription keys are not valid.');
  return { endpoint: s.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } };
}
function parse(text) {
  if (!text) return [];
  let o; try { o = JSON.parse(text); } catch { bad('memory/push.json is not valid JSON.'); }
  if (!o || !Array.isArray(o.devices)) bad('memory/push.json has no list of devices.');
  return o.devices.map((d) => clean(d, null)); // the address was checked when it was saved
}
const serialize = (devices) => `${JSON.stringify({ devices }, null, 2)}\n`;
function add(list, sub) {
  const rest = list.filter((d) => d.endpoint !== sub.endpoint);
  if (rest.length >= LIMITS.devices) bad(`Up to ${LIMITS.devices} phones. Turn one off first.`);
  return [...rest, sub];
}
const remove = (list, endpoint) => list.filter((d) => d.endpoint !== endpoint);

module.exports = { LIMITS, DEFAULT_HOSTS, PushError, idOf, clean, parse, serialize, add, remove };
