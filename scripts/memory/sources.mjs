// Two more places the "is there a story worth a post?" check can read, turned into the same kind of entry as the daily log.
// Nothing is saved here: they are rebuilt each run, and only a story that is picked keeps a copy of its facts in candidates.json.
//   Notes:    the published notes in CODE/notes. Each note's own sentences are its facts.
//   Pipeline: your Google Sheet (only when GOOGLE_SERVICE_ACCOUNT_JSON and PIPELINE_SHEET_ID are set). Never contacts, emails, notes,
//             travel or "check this" text: a hackathon you are in (past "Sent"), an application that has moved past "Sent", and one line of totals.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mf = require('../../api/_lib/memory-format.js');
const sheet = require('../../api/_lib/pipeline-sheet.js');

const NEVER = new Set(['Not started', 'Not confirmed', 'Rejected', 'Withdrawn']);
const QUIET = new Set([...NEVER, 'Sent']);
const OLD = '1970-01-01T00:00:00Z'; // these only add context: on their own they never make the check run

const plain = (s) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_>#]/g, '').replace(/\s+/g, ' ').trim();
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const make = (o) => { try { return mf.cleanEntry({ type: 'event', source: 'manual', facts: [], links: [], detail: '', created: OLD, ...o }); } catch { return null; } };

export function noteEntries(code) {
  const dir = path.join(code, 'notes'); if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const md = fs.readFileSync(path.join(dir, f), 'utf8'), m = /^---\n([\s\S]*?)\n---\n?/.exec(md), head = m ? m[1] : '', body = m ? md.slice(m[0].length) : md;
    const title = plain((/^title:\s*(.+)$/m.exec(head) || [])[1] || ''), when = ((/^date:\s*(.+)$/m.exec(head) || [])[1] || '').trim();
    const date = /^\d{4}-\d{2}$/.test(when) ? `${when}-01` : when; if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const facts = plain(body).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 20).slice(0, 8).map((s) => (s.length > 300 ? `${s.slice(0, 299)}…` : s));
    const e = make({ id: `note:${f.replace(/\.md$/, '')}`, date, type: 'note', title, facts, created: `${date}T12:00:00Z` }); if (e) out.push(e);
  }
  return out;
}

export function pipelineEntries(items, today) {
  const out = [];
  for (const i of items) {
    if (i.group === 'hackathons' && !QUIET.has(i.status) && i.starts) {
      const e = make({ id: `pipeline:${i.id}:${slug(i.status)}`, date: i.starts, type: 'hackathon', title: `Hackathon: ${i.name}`, facts: [`Status: ${i.status}`, `Dates: ${i.starts}${i.ends && i.ends !== i.starts ? ` to ${i.ends}` : ''}`, i.role && `Host and location: ${i.role}`].filter(Boolean) });
      if (e) out.push(e);
    } else if (i.group !== 'hackathons' && !QUIET.has(i.status)) {
      const e = make({ id: `pipeline:${i.id}:${slug(i.status)}`, date: i.sent || today, title: `${i.group === 'funding' ? 'Funding' : 'Application'}: ${i.name}`, facts: [`Status: ${i.status}`, i.role && `Role or program: ${i.role}`, i.via && `Applied via: ${i.via}`, i.sent && `Sent: ${i.sent}`].filter(Boolean) });
      if (e) out.push(e);
    }
  }
  const jobs = items.filter((i) => i.group === 'jobs'); // one line of totals, as a story of its own ("I sent 15 applications")
  if (jobs.length) {
    const n = {}; for (const i of jobs) n[i.status] = (n[i.status] || 0) + 1;
    const e = make({ id: `pipeline:totals:${Object.entries(n).sort().map(([k, v]) => `${slug(k)}-${v}`).join('-')}`.slice(0, 120), date: today, title: 'Internship and job applications so far',
      facts: [`${jobs.length} applications tracked`, ...Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`)].slice(0, 8) });
    if (e) out.push(e);
  }
  return out;
}

// everything extra, as entries; a failure here is a warning, never a failed run
export async function extraEntries({ code, today, env = process.env }) {
  const out = [];
  try { if (code) out.push(...noteEntries(code)); } catch (e) { console.log(`::warning::Could not read the notes: ${e.message}`); }
  const c = { sheetKey: env.GOOGLE_SERVICE_ACCOUNT_JSON, sheetId: env.PIPELINE_SHEET_ID, googleApi: env.ADMIN_GOOGLE_API || 'https://sheets.googleapis.com', googleToken: env.ADMIN_GOOGLE_TOKEN || 'https://oauth2.googleapis.com/token' };
  if (!sheet.setup(c).length) {
    try { out.push(...pipelineEntries((await sheet.read(c)).items, today)); } catch (e) { console.log(`::warning::Could not read the Pipeline sheet (${e.message || 'unknown'}); the check went ahead without it.`); }
  }
  return out;
}
