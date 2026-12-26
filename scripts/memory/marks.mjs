// Pulls the decisions, blockers, lessons and to-dos out of daily recaps the admin page could not do when they were saved (Gemini
// was slow or down) or that you have edited since. Results go to memory/marks/YYYY-MM.json, never into your entries. Only recaps you
// typed yourself (type "daily", source "manual") are read, and only their own text goes to Gemini. Items with a number that is not
// in the recap are dropped. A recap that already has marks for its current text (even empty ones) is left alone.
//
// Env: GEMINI_API_KEY (required), MEMORY_DIR=memory, DRY_RUN=1, MAX_ENTRIES=10 per run
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GeminiError, generateJson, replyJson } from '../gemini.mjs';

const require = createRequire(import.meta.url);
const fmt = require('../../api/_lib/memory-format.js');
const mk = require('../../api/_lib/marks-format.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const dir = process.env.MEMORY_DIR || 'memory';
const DRY = !!process.env.DRY_RUN;

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set.');
  const files = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort().reverse();
  let made = 0; const max = Number(process.env.MAX_ENTRIES || 10);
  for (const f of files) {
    if (made >= max) break;
    const entries = fmt.parseMonth(fs.readFileSync(path.join(dir, f), 'utf8')), file = path.join(dir, 'marks', f);
    let items; try { items = fs.existsSync(file) ? mk.parseFile(fs.readFileSync(file, 'utf8')) : new Map(); } catch (x) { if (!(x instanceof mk.MarksError)) throw x; console.log(`::warning::${path.join('marks', f)} is damaged, so ${f} is skipped. Fix it on GitHub.`); continue; }
    let changed = false;
    for (const e of mk.missing(entries, items).reverse()) {
      if (made >= max) break;
      try {
        const { value } = await generateJson({
          models: cfg.geminiModels, what: 'marks', prompt: mk.prompt(e.detail), schema: mk.SCHEMA,
          parse: (json) => { try { return mk.fromModel(replyJson(json), e.detail); } catch (x) { if (x instanceof mk.MarksError) throw new GeminiError(x.message); throw x; } },
        });
        items.set(e.id, { h: mk.hashOf(e.detail), marks: value }); changed = true; made++;
        console.log(`  + ${e.date} ${e.id}: ${value.decisions.length} decisions, ${value.blockers.length} blockers, ${value.lessons.length} lessons, ${value.todos.length} to-dos`);
      } catch (x) {
        if (!x.gemini && !(x instanceof GeminiError)) throw x;
        if (/HTTP 40[13]/.test(x.message)) throw x;
        console.log(`  ! ${e.id}: ${x.message}`);
        console.log('::warning::Gemini gave no decisions and to-dos for a recap this time. It is tried again on the next run.');
      }
    }
    if (changed && !DRY) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, mk.serializeFile(items)); }
  }
  console.log(made ? `Read ${made} recap${made === 1 ? '' : 's'}.` : 'No recap to read.');
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
