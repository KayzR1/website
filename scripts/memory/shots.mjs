// Takes a picture of the live demo for each drafted story, to use as the post's image. Headless Chrome opens the project's
// "live" link from projects.json (never any other address, never a hidden project) with no login and no cookies, and the
// result is saved in memory/images/<story id>.jpg|png of this private repo. It is checked like every other picture in the
// site (a plain JPEG or PNG, no metadata, under the size limit) and a blank or failed page is skipped. A missing picture
// never fails the run: you can still post without one.
//
// Env: MEMORY_DIR=memory, CODE=. (website checkout), CHROME=google-chrome, DRY_RUN=1, SHOT_WAIT=8000 (ms the page may run),
//      MAX_SHOTS=3 per run, ALLOW_HTTP=1 (tests only: lets the demo be a local http address)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile, execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const cf = require('../../api/_lib/candidates-format.js');
const imgfmt = require('../../api/_lib/image-format.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = process.env.MEMORY_DIR || 'memory';
const code = process.env.CODE || root;
const chrome = process.env.CHROME || 'google-chrome';
const wait = Number(process.env.SHOT_WAIT || 8000);
const imagesDir = path.join(dir, 'images');
const have = (id) => ['jpg', 'png'].some((e) => fs.existsSync(path.join(imagesDir, `${id}.${e}`)));
const run = (cmd, args, timeout) => new Promise((done, fail) => execFile(cmd, args, { timeout }, (e) => (e ? fail(e) : done())));

function demoFor(c, projects) {
  for (const repo of c.entries.map((e) => e.repo).filter(Boolean)) {
    const p = projects.projects.find((x) => x.repo && x.repo.toLowerCase() === repo.toLowerCase() && !x.hidden);
    if (p && typeof p.live === 'string' && (p.live.startsWith('https://') || (process.env.ALLOW_HTTP && p.live.startsWith('http://')))) return p.live;
  }
  return null;
}

async function shoot(url, tmp) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`the page answered ${res.status}`);
  const png = path.join(tmp, 'shot.png');
  await run(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--incognito', `--user-data-dir=${path.join(tmp, 'profile')}`, '--window-size=1200,630', `--virtual-time-budget=${wait}`, `--screenshot=${png}`, url], wait + 60000);
  if (!fs.existsSync(png) || fs.statSync(png).size < 4000) throw new Error('the page came out blank');
  let out = png;
  try { execFileSync('convert', [png, '-strip', '-quality', '85', path.join(tmp, 'shot.jpg')], { timeout: 30000 }); out = path.join(tmp, 'shot.jpg'); } catch { /* no ImageMagick: keep the PNG */ }
  let buf = fs.readFileSync(out), info = imgfmt.inspect(buf);
  if (buf.length > imgfmt.MAX_BYTES) throw new Error('the picture is too large');
  return { buf, ext: info.ext };
}

async function main() {
  const file = path.join(dir, 'candidates.json');
  const cands = fs.existsSync(file) ? cf.parseCandidates(fs.readFileSync(file, 'utf8')) : [];
  const todo = cands.filter((c) => c.status === 'drafted' && !have(c.id)).slice(0, Number(process.env.MAX_SHOTS || 3));
  if (!todo.length) return console.log('No drafted story needs a picture.');
  const projects = JSON.parse(fs.readFileSync(path.join(code, 'projects.json'), 'utf8'));
  let made = 0;
  for (const c of todo) {
    const url = demoFor(c, projects);
    if (!url) { console.log(`  - ${c.id}: no live demo for this story`); continue; }
    const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || process.env.TMPDIR || '/tmp', 'shot-'));
    try {
      const { buf, ext } = await shoot(url, tmp);
      if (!process.env.DRY_RUN) { fs.mkdirSync(imagesDir, { recursive: true }); fs.writeFileSync(path.join(imagesDir, `${c.id}.${ext}`), buf); }
      made++; console.log(`  + ${c.id}: ${url}, ${ext}, ${buf.length} bytes`);
    } catch (e) { console.log(`  ! ${c.id}: no picture (${String(e.message).slice(0, 120)})`); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  console.log(`Took ${made} picture${made === 1 ? '' : 's'}.`);
}
main().catch((e) => { console.log(`::warning::Pictures skipped: ${e.message}`); });
