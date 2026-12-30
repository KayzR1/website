// Sends Cortex's notifications to your phone. Run every 30 minutes (waking hours only) by notify.yml in the private drafts repo, in two steps so a message is never sent twice:
//   plan  works out what is worth a notification right now and records it in memory/notified.json (which the workflow commits)
//   send  sends what the plan holds, then forgets any phone that has unsubscribed
// What is worth one: a Pipeline follow-up due, a deadline or hackathon starting today or tomorrow, a daily log you did not write, a post story
// waiting for your answer, and the weekly opportunity search having found something new (memory/opportunities.json, set only by a scheduled run; never after "Find now"). Each goes the first time it is true (within minutes), never at a fixed time of day; only the hours you are awake
// (scripts/config.json, notify.awakeFrom and awakeUntil) are skipped.
// A third step, calendar, keeps the Google Calendar in step with the sheet (GOOGLE_CALENDAR_ID, optional).
// Env: MEMORY_DIR, CODE (this repo's scripts), PUSH_PUBLIC_KEY + PUSH_PRIVATE_KEY, GOOGLE_SERVICE_ACCOUNT_JSON + PIPELINE_SHEET_ID (optional),
//      NOW=ISO (tests), PLAN_FILE (where plan leaves the messages)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const mf = require('../../api/_lib/memory-format.js'), cf = require('../../api/_lib/candidates-format.js'), pf = require('../../api/_lib/pipeline-format.js');
const store = require('../../api/_lib/opps-store.js'), fu = require('../../api/_lib/followups.js');
const pushf = require('../../api/_lib/push-format.js'), wp = require('../../api/_lib/webpush.js'), sheet = require('../../api/_lib/pipeline-sheet.js'), cal = require('../../api/_lib/calendar.js'), localday = require('../../api/_lib/localday.js');

const MAX = 4, KEEP_DAYS = 60;
const dirOf = () => process.env.MEMORY_DIR || 'memory'; // read when used, so a test can run it more than once
const read = (f) => { try { return fs.readFileSync(path.join(dirOf(), f), 'utf8'); } catch { return null; } };
const write = (f, t) => { fs.mkdirSync(dirOf(), { recursive: true }); fs.writeFileSync(path.join(dirOf(), f), t); };
const shift = (d, n) => pf.addDays(d, n);
const hourIn = (tz, d) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(d));
const place = (id) => `pipeline:${id.split('-')[0]}`; // jobs-2 -> the Jobs list, hackathons-3 -> the Hackathons list
const when = (date, today) => (date === today ? 'today' : date === shift(today, 1) ? 'tomorrow' : date < today ? `${Math.round((Date.parse(today) - Date.parse(date)) / 864e5)} days ago` : date);

// everything that could be sent now: [{ key, title, body }]
export async function due({ today, hour, items, entries, candidates, opps }) {
  const out = [];
  for (const e of pf.events(items || [])) {
    if (e.kind === 'followup' && e.date <= today && e.date >= shift(today, -7)) out.push({ key: `followup:${e.id}:${e.date}`, title: 'Follow up', go: place(e.id), body: `Follow up with ${e.name} (${e.date === today ? 'due today' : `was due ${when(e.date, today)}`})` });
    else if (e.kind === 'deadline' && (e.date === today || e.date === shift(today, 1))) out.push({ key: `deadline:${e.id}:${e.date}`, title: 'Deadline', go: place(e.id), body: `${e.name}: apply by ${when(e.date, today)}` });
    else if (e.kind === 'hackathon' && e.day === 1 && (e.date === today || e.date === shift(today, 1))) out.push({ key: `hackathon:${e.id}:${e.date}`, title: 'Hackathon', go: place(e.id), body: `${e.name} starts ${when(e.date, today)}` });
  }
  if (opps && opps.notify && opps.notify.date >= shift(today, -2)) out.push({ key: opps.notify.key, title: 'New', go: 'new', body: `${opps.notify.count} new ${opps.notify.count === 1 ? 'opportunity' : 'opportunities'}` });
  const yesterday = shift(today, -1), logged = (d) => entries.some((e) => !e.deleted && e.type === 'daily' && e.date === d);
  if (hour >= 9 && !logged(yesterday) && [2, 3, 4, 5, 6, 7].some((n) => logged(shift(today, -n)))) out.push({ key: `log:${yesterday}`, title: 'Daily log', go: 'capture', body: "You didn't write yesterday's log." }); // only while you are in the habit
  for (const c of candidates.filter((x) => x.status === 'new')) out.push({ key: `draft:${c.id}`, title: 'Post story', go: 'posts', body: `Waiting for your answer: ${c.title}` });
  return out; // the title is the kind of thing, because the phone already adds "from Cortex"
}

// the follow-ups done on Today (memory/followups.json) put on top of the sheet's dates; a missing or damaged file leaves the sheet's own
const withFollowups = (items) => { try { return fu.overlay(items, fu.parse(read('followups.json')), pf.CLOSED); } catch { return items; } };
const google = () => ({ sheetKey: process.env.GOOGLE_SERVICE_ACCOUNT_JSON, sheetId: process.env.PIPELINE_SHEET_ID, calendarId: process.env.GOOGLE_CALENDAR_ID || '', googleApi: process.env.ADMIN_GOOGLE_API || 'https://sheets.googleapis.com', googleToken: process.env.ADMIN_GOOGLE_TOKEN || 'https://oauth2.googleapis.com/token', calendarApi: process.env.ADMIN_CALENDAR_API || 'https://www.googleapis.com/calendar/v3' });

// Keeps the Google Calendar in step with the sheet, so a date typed straight into the sheet reaches the calendar within minutes too. Never fails the run.
export async function calendar() {
  const c = google(); if (c.calendarId === '' || sheet.setup(c).length) return console.log('The calendar is not set up; nothing to keep in step.');
  try { const r = await cal.sync(c, withFollowups((await sheet.read(c)).items)); console.log(`Calendar: ${r.created} added, ${r.updated} changed, ${r.removed} removed.`); } catch (e) { console.log(`::warning::Could not update the calendar (${e.message || 'unknown'}).`); }
}

export async function plan() {
  const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
  const devices = pushf.parse(read('push.json')), planFile = process.env.PLAN_FILE; if (!planFile) throw new Error('PLAN_FILE is not set.');
  const finish = (msgs) => fs.writeFileSync(planFile, JSON.stringify(msgs));
  if (!devices.length) { console.log('No phone has turned notifications on.'); return finish([]); }
  const today = localday.dayIn(cfg.timezone, now), hour = hourIn(cfg.timezone, now);
  const { awakeFrom, awakeUntil } = cfg.notify; // the only clock in here: nothing is sent while you are likely asleep. Everything else goes the moment it is true.
  if (hour < awakeFrom || hour >= awakeUntil) { console.log(`It is ${hour}:00 for you; messages wait until ${awakeFrom}:00.`); return finish([]); }
  let items = [];
  const c = google();
  if (!sheet.setup(c).length) { try { items = withFollowups((await sheet.read(c)).items); } catch (e) { console.log(`::warning::Could not read the Pipeline sheet (${e.message || 'unknown'}); no Pipeline notifications this time.`); } }
  const entries = fs.existsSync(dirOf()) ? fs.readdirSync(dirOf()).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).flatMap((f) => mf.parseMonth(read(f))) : [];
  const candidates = read('candidates.json') ? cf.parseCandidates(read('candidates.json')) : [];
  let opps = null; try { opps = store.parse(read('opportunities.json')); } catch (e) { if (!(e instanceof store.OppsError)) throw e; console.log('::warning::memory/opportunities.json is damaged, so there is no opportunities notification this time. Fix it on GitHub.'); }
  let sent = {}; try { sent = JSON.parse(read('notified.json') || '{}'); } catch { sent = {}; }
  const fresh = (await due({ today, hour, items, entries, candidates, opps })).filter((m) => !sent[m.key]).slice(0, MAX);
  const keep = Object.fromEntries(Object.entries(sent).filter(([, d]) => d >= shift(today, -KEEP_DAYS)));
  for (const m of fresh) keep[m.key] = today;
  write('notified.json', `${JSON.stringify(keep, null, 2)}\n`); finish(fresh); console.log(`${fresh.length} message(s) to send.`);
}

export async function send() {
  const msgs = JSON.parse(fs.readFileSync(process.env.PLAN_FILE, 'utf8')); if (!msgs.length) return console.log('Nothing to send.');
  const keys = { publicKey: process.env.PUSH_PUBLIC_KEY, privateKey: process.env.PUSH_PRIVATE_KEY, subject: cfg.origin };
  if (!keys.publicKey || !keys.privateKey) throw new Error('PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY are not set as secrets.');
  let devices = pushf.parse(read('push.json')); const gone = new Set(); let ok = 0;
  for (const m of msgs) for (const d of devices) {
    const r = await wp.send(d, JSON.stringify({ title: m.title, body: m.body, tag: m.key, go: m.go }), keys);
    if (r === 'sent') ok++; else if (r === 'gone') gone.add(d.endpoint); else console.log('::warning::A notification could not be delivered to one phone.');
  }
  console.log(`Sent ${ok} message(s).`);
  if (gone.size) { devices = devices.filter((d) => !gone.has(d.endpoint)); write('push.json', pushf.serialize(devices)); console.log(`Forgot ${gone.size} phone(s) that unsubscribed.`); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const step = process.argv[2];
  (step === 'plan' ? plan() : step === 'send' ? send() : step === 'calendar' ? calendar() : Promise.reject(new Error('Say plan, send or calendar.'))).catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
