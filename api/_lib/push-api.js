'use strict';
// Which phones Cortex may notify, behind /api/projects (the 12-function limit leaves no room for a file of its own). The list lives in
// memory/push.json in the private drafts repo; the hourly job (notify.yml) sends to it.
const pf = require('./push-format');
const { ApiError } = require('./http');
const gh = require('./github');

const FILE = 'memory/push.json';
async function load(c, token) {
  const f = await gh.getFile(c, token, c.drafts, FILE);
  if (!f) return { sha: null, devices: [] };
  try { return { sha: f.sha, devices: pf.parse(f.text) }; } catch (e) { if (e instanceof pf.PushError) throw new ApiError(422, 'unreadable', `${e.message} Fix ${FILE} on GitHub.`); throw e; }
}
// the key for the phone to subscribe with, and which phones are on (as short ids, never the addresses)
const reply = (c, devices) => ({ push: { key: c.pushKey || null, devices: devices.map((d) => pf.idOf(d.endpoint)), limit: pf.LIMITS.devices } });

const read = async (c, token) => reply(c, (await load(c, token)).devices);
async function change(c, token, b) {
  if (!c.pushKey) throw new ApiError(400, 'not_set_up', 'Notifications are not set up: PUSH_PUBLIC_KEY is missing in Vercel.');
  const now = await load(c, token); let devices;
  if (b.op === 'subscribe') {
    try { devices = pf.add(now.devices, pf.clean(b.subscription, c.pushHosts)); } catch (e) { if (e instanceof pf.PushError) throw new ApiError(400, 'invalid', e.message); throw e; }
  } else if (b.op === 'unsubscribe') {
    if (typeof b.endpoint !== 'string' || b.endpoint.length > pf.LIMITS.endpoint) throw new ApiError(400, 'invalid', 'Which phone?');
    devices = pf.remove(now.devices, b.endpoint);
  } else throw new ApiError(400, 'bad_request', 'Unknown action.');
  if (JSON.stringify(devices) !== JSON.stringify(now.devices)) await gh.putFile(c, token, c.drafts, FILE, pf.serialize(devices), 'Update notification devices', now.sha);
  return reply(c, devices);
}

module.exports = { read, change };
