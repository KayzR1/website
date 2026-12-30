// The Opportunity finder. It reads two public listing feeds (SimplifyJobs internships, MLH hackathons), filters them, has Gemini rank the internships
// by how well each matches ONE interests line you typed (FINDER_INTERESTS), reads each pick's own page when it can, and then either
//   (default)  DRY RUN: prints the list with how many each filter removed and why. Writes nothing: not the Pipeline sheet, not the drafts repo, no notification, no file.
//   --live     the weekly run (finder.yml in the private drafts repo, or "Find now"): puts the new picks into memory/opportunities.json and prints a summary.
//              If a source, the Pipeline or Gemini fails, the old list stays and the file only gets one line saying what failed.
//   --apply f  puts the result a --live run saved in f onto the file as it is now (no network): what the workflow does again if its push is rejected.
// It never writes the Pipeline sheet and never sends a notification itself: the picks are suggestions, and notify.mjs sends the weekly "new opportunities" message.
// Run: node scripts/memory/find.mjs [--live | --apply file]
// Env: GEMINI_API_KEY; PIPELINE_NAMES_FILE (json) or GOOGLE_SERVICE_ACCOUNT_JSON + PIPELINE_SHEET_ID; MEMORY_DIR=memory (--live, --apply);
//      FINDER_GRAD_YEAR (required: your graduation year), FINDER_STANDING (optional: extra standings that count as yours, e.g. first-year,rising sophomore),
//      FINDER_INTERESTS (optional, up to 200 characters: what you want to find); these three are private settings of the workflow, never in this public repository;
//      FINDER_SCHEDULED=true (a weekly run: the only kind that may notify), RESULT_FILE (where --live saves its result for --apply);
//      SIMPLIFY_URL, MLH_URL, NOW=ISO (tests)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { generateJson, replyJson } from '../gemini.mjs';
import { fetchPage } from './opps-fetch.mjs';

const require = createRequire(import.meta.url);
const of = require('../../api/_lib/opps-format.js'), store = require('../../api/_lib/opps-store.js'), localday = require('../../api/_lib/localday.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8')), opt = cfg.opportunities;
// the graduation year is a setting of yours, kept out of this public repository: FINDER_GRAD_YEAR in the private workflow
const standingOf = () => { const gradYear = Number(process.env.FINDER_GRAD_YEAR); if (!Number.isInteger(gradYear)) throw new Error('Set FINDER_GRAD_YEAR (your graduation year) in the environment.'); // FINDER_STANDING (optional, private like the graduation year): extra standings that count as yours, e.g. "first-year,rising sophomore"
  const extra = (process.env.FINDER_STANDING || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => of.STANDINGS.includes(x));
  return { gradYear, seasonYear: Number(/\d{4}/.exec(opt.season)[0]), extra }; };
const SIMPLIFY = 'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json', MLH = 'https://www.mlh.com/seasons/2027/events';

const getText = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); };
// the public descriptions of the projects shown on the site: all that is ever sent to Gemini about you
const projectsOf = () => (JSON.parse(fs.readFileSync(path.join(root, 'projects.json'), 'utf8')).projects || []).filter((p) => !p.hidden && p.website).map((p) => ({ name: p.name, about: of.plain(p.website, 220) }));

// what is already in the Pipeline: { jobs: [names], hackathons: [{ name, year }] }
async function pipelineNames() {
  if (process.env.PIPELINE_NAMES_FILE) return JSON.parse(fs.readFileSync(process.env.PIPELINE_NAMES_FILE, 'utf8'));
  const c = { sheetKey: process.env.GOOGLE_SERVICE_ACCOUNT_JSON, sheetId: process.env.PIPELINE_SHEET_ID, googleApi: 'https://sheets.googleapis.com', googleToken: 'https://oauth2.googleapis.com/token' };
  const sheet = require('../../api/_lib/pipeline-sheet.js'), need = sheet.setup(c); if (need.length) throw new Error(`not set in this environment: ${need.join(', ')}`);
  const items = (await sheet.read(c)).items;
  return { jobs: items.filter((i) => i.group !== 'hackathons').map((i) => i.name), hackathons: items.filter((i) => i.group === 'hackathons').map((i) => ({ name: i.name, year: (i.starts || '').slice(0, 4) })) };
}

const rankSchema = { type: 'OBJECT', properties: { picks: { type: 'ARRAY', items: { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, project: { type: 'STRING' }, reason: { type: 'STRING' } }, required: ['n', 'project', 'reason'] } } }, required: ['picks'] };
const q = { type: 'OBJECT', properties: { value: { type: 'STRING' }, quote: { type: 'STRING' } } };
const one = { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, deadline: q, standing: { type: 'OBJECT', properties: { list: { type: 'ARRAY', items: { type: 'STRING' } }, gradYears: { type: 'ARRAY', items: { type: 'INTEGER' } }, quote: { type: 'STRING' } } } }, required: ['n'] };
const pagesSchema = { type: 'OBJECT', properties: { pages: { type: 'ARRAY', items: one } }, required: ['pages'] };
const BUDGET_MS = 8 * 60 * 1000, PER_REQUEST = 6; // pages are read for at most this long in all
const pause = () => new Promise((r) => { setTimeout(r, Number(process.env.FINDER_PAUSE_MS ?? 15000)); });
const ask = async (prompt, schema, what) => (await generateJson({ models: cfg.geminiModels, prompt, schema, what, parse: (j) => replyJson(j) })).value;

// -> the printed report as lines, and { list, problem }. Dry run: never any write. Live: still no write here (see main below); a source, the Pipeline or Gemini
// failing gives { list: [], problem } so the old list is kept, and a problem is one plain sentence.
export async function run({ get = getText, fetchP = fetchPage, gemini = ask, names = pipelineNames, projects = projectsOf, now = process.env.NOW ? new Date(process.env.NOW) : new Date(), out = console.log,
  live = false, record = {}, waiting = new Set(), interests = process.env.FINDER_INTERESTS || '' } = {}) {
  const standing = standingOf(), today = localday.dayIn(cfg.timezone, now), nowSec = Math.floor(now / 1000), say = (s = '') => out(s), line = of.interestsOf(interests);
  say(live ? 'LIVE RUN: the list is saved only if every source answers.' : 'DRY RUN: nothing is written, saved or sent.'); say();
  const [sRaw, mRaw] = await Promise.allSettled([get(process.env.SIMPLIFY_URL || SIMPLIFY).then(JSON.parse), get(process.env.MLH_URL || MLH)]);
  const failed = [sRaw.status === 'rejected' && 'SimplifyJobs', mRaw.status === 'rejected' && 'MLH'].filter(Boolean);
  const intern = sRaw.status === 'fulfilled' ? of.fromSimplify(sRaw.value) : [], hacks = mRaw.status === 'fulfilled' ? of.fromMlh(mRaw.value) : [];
  say(`Sources: SimplifyJobs ${intern.length} internships, MLH ${hacks.length} hackathons${failed.length ? `. COULD NOT READ: ${failed.join(', ')}` : ''}`);
  if (live && failed.length) return { list: [], problem: `${failed.join(' and ')} could not be read.` };
  if (failed.length === 2) throw new Error('Neither source could be read.');
  let known = null; try { known = await names(); } catch (e) { if (live) return { list: [], problem: `The Pipeline could not be read${e && e.message ? ` (${String(e.message).replace(/\s+/g, ' ').slice(0, 140)})` : ''}.` }; say(`(Could not read the Pipeline: ${e.message || 'unknown'}. Nothing was skipped for being already in it.)`); }
  if (!known) say('(The Pipeline was not read, so nothing is skipped for being already in it.)');
  const kj = known ? known.jobs : [], kh = known ? known.hackathons : [];

  const a = of.narrowInternships(intern, kj, opt, nowSec), b = of.narrowHackathons(hacks, kh, opt, today);
  if (live) for (const [r, kind] of [[a, 'internship'], [b, 'hackathon']]) { const kept = r.kept.filter((x) => !record[of.idOf(x)] || waiting.has(of.idOf(x))); r.steps.push({ why: 'suggested before (waiting, added or dismissed)', removed: r.kept.length - kept.length }); r.kept = kept; }
  say(); say(`Internships: ${intern.length} in the feed`); for (const s of a.steps) say(`  - ${String(s.removed).padStart(6)}  ${s.why}`); say(`  = ${a.kept.length} left`);
  say(); say(`Hackathons: ${hacks.length} on the page`); for (const s of b.steps) say(`  - ${String(s.removed).padStart(6)}  ${s.why}`); say(`  = ${b.kept.length} left`);
  const cand = a.kept.sort((x, y) => y.posted - x.posted).slice(0, opt.candidates); if (a.kept.length > cand.length) say(`  (only the ${cand.length} newest internships are sent to Gemini)`);
  if (!cand.length && !b.kept.length) { say(); say('Nothing left to rank.'); return { list: [], problem: '' }; }

  const proj = projects(), want = opt.rank;
  say(); say(`Ranking: ${cand.length} internships, ${proj.length} public project descriptions${line ? ` and your interests line (${line.length} characters)` : ''} go to Gemini, nothing else. Hackathons are not ranked (MLH gives only dates and places): the soonest ${want.hackathons} are taken.`);
  let picks = [], drops = [];
  if (cand.length) {
    try { const reply = await gemini(of.rankPrompt(proj, cand, want, line), rankSchema, 'ranking'); ({ picks, drops } = of.checkPicks(reply, proj, cand, want, line)); }
    catch (e) { if (!live) throw e; say(`  ! ${e.message || 'unknown'}`); picks = of.fallbackPicks(cand.filter((x) => !waiting.has(of.idOf(x))), want, line); drops = []; say(`  Gemini could not rank, so ${picks.length} were picked by the words in your interests line instead.`); if (!picks.length && !b.kept.length && !waiting.size) return { list: [], problem: 'Gemini could not rank the listings.' }; }
  }
  if (picks.length && !picks.some((p) => p.unranked)) say(`  Gemini picked ${picks.length}${drops.length ? `; rejected ${drops.length}: ${[...new Set(drops)].join('; ')}` : ''}`);
  picks = [...picks, ...of.soonest(b.kept, want.hackathons)];

  say(); say('Reading each pick\'s own page:');
  const read = [], dead = [], began = Date.now();
  for (const p of picks) {
    const x = p.item, label = `${x.kind === 'hackathon' ? 'Hackathon' : 'Internship'}: ${x.name}${x.role ? ` - ${x.role}` : ''}`;
    if (Date.now() - began > BUDGET_MS) { read.push({ ...p, label, page: { status: 'skipped' }, text: '', note: ' [not read: out of time]' }); continue; }
    const page = await fetchP(x.link), text = page.html ? of.pageText(page.html) : '';
    if (page.status === 404 || page.status === 410) { dead.push(`${label} (link dead, HTTP ${page.status})`); continue; }
    if (text && of.CLOSED.test(text)) { dead.push(`${label} (the page says it is closed)`); continue; }
    read.push({ ...p, label, page, text, html: page.html, note: text.length > 200 ? '' : typeof page.status === 'number' && page.status < 300 ? ' [page has no readable text]' : ` [page ${page.status}; kept because the feed still lists it]` });
  }
  // Best effort: many pages are drawn by scripts and have no text to read, and Gemini may be busy, so a deadline or class year that could not be read just stays unknown ("check the listing" in the app).
  // A few requests of six pages each, with a pause between: one huge request meets a busy or rate-limited model too often, many small ones too.
  const readable = read.filter((p) => p.item.kind === 'internship' && p.text.length > 200), facts = new Map(); let problem = '';
  for (let from = 0; from < readable.length; from += PER_REQUEST) {
    const part = readable.slice(from, from + PER_REQUEST); if (from) await pause();
    try { const r = await gemini(of.pagesPrompt(part.map((p) => of.pageText(p.html, 3500))), pagesSchema, 'page facts'); for (const e of Array.isArray(r.pages) ? r.pages : []) if (Number.isInteger(e.n) && part[e.n - 1] && !facts.has(part[e.n - 1])) facts.set(part[e.n - 1], e); }
    catch (e) { problem = e.message || 'unknown'; }
  }
  const final = read.map((p) => {
    const hack = p.item.kind === 'hackathon', f = facts.has(p) ? of.checkPage(facts.get(p), p.text, standing) : { deadline: 'not found', standing: 'not found', detail: '' };
    say(`  ${p.label}${p.note}`); if (!hack) say(`      deadline: ${f.deadline}    class year: ${f.standing}${f.detail ? ` (${f.detail})` : ''}`);
    return { item: p.item, project: p.project, reason: p.reason, unranked: p.unranked, facts: f, id: of.idOf(p.item) };
  });
  if (problem) say(`  ! Gemini could not read some pages this time (${problem}); those say "not found".`);
  if (dead.length) { say(); say('Dropped after reading the page:'); for (const d of dead) say(`  - ${d}`); }

  const cap = { internship: opt.perRun.internships, hackathon: opt.perRun.hackathons }, count = { internship: 0, hackathon: 0 }, list = [];
  for (const p of final) { if (count[p.item.kind] >= cap[p.item.kind]) continue; count[p.item.kind]++; list.push(p); }
  say(); say(`THE LIST (${list.length}: at most ${cap.internship} internships and ${cap.hackathon} hackathons a run; ${final.length - list.length} more passed but did not fit):`);
  list.forEach((p, i) => { const x = p.item; say(); say(`${i + 1}. ${x.kind === 'hackathon' ? 'HACKATHON' : 'INTERNSHIP'}  ${x.name}${x.role ? `: ${x.role}` : ''}`);
    say(`   ${x.kind === 'hackathon' ? `${x.starts} to ${x.ends}, ${x.place || x.mode}` : `${x.places.join(' / ') || 'place not stated'}, posted ${new Date(x.posted * 1000).toISOString().slice(0, 10)}`}`);
    say(`   why: ${p.reason}${p.project ? ` (${p.project})` : ''}`); if (x.kind === 'internship') say(`   deadline: ${p.facts.deadline}   class year: ${p.facts.standing}`); say(`   ${x.link}`); });
  return { list, problem: '' };
}

// ---- --live and --apply: the only code here that touches the file. The file is read again each time it is changed, never kept from earlier.
const dirOf = () => process.env.MEMORY_DIR || 'memory';
const fileOf = () => path.join(dirOf(), 'opportunities.json');
const readState = () => store.parse(fs.existsSync(fileOf()) ? fs.readFileSync(fileOf(), 'utf8') : null);
const today = () => localday.dayIn(cfg.timezone, process.env.NOW ? new Date(process.env.NOW) : new Date());
function apply(result) { // a result -> the file as it is now
  const next = store.merge(readState(), { ...result, items: result.items.map(store.cleanItem) }, today());
  fs.mkdirSync(dirOf(), { recursive: true }); fs.writeFileSync(fileOf(), store.serialize(next)); return next;
}
export async function live(deps = {}) {
  const state = readState(), now = deps.now || (process.env.NOW ? new Date(process.env.NOW) : new Date());
  const { list, problem } = await run({ ...deps, live: true, record: state.record, waiting: store.waitingForRank(state), now });
  const result = { at: now.toISOString(), kind: process.env.FINDER_SCHEDULED === 'true' ? 'scheduled' : 'manual', problem, items: list.map((p) => store.toItem(p, today())) };
  if (process.env.RESULT_FILE) fs.writeFileSync(process.env.RESULT_FILE, JSON.stringify(result));
  const next = apply(result), out = deps.out || console.log;
  out(''); out(problem ? `Nothing changed: ${problem} The old list stays.` : `Saved. ${next.run.added} new, ${store.undecided(next).length} waiting in all.`);
  if (problem) console.log(`::warning::The opportunity search did not finish: ${problem}`);
  return { result, state: next };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--apply');
  (at > 0 ? Promise.resolve(apply(JSON.parse(fs.readFileSync(process.argv[at + 1], 'utf8')))).then((n) => console.log(`Applied: ${n.run.added} new.`))
    : process.argv.includes('--live') ? live() : run()).catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
