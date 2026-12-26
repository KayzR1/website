// Re-applies the projects the sync added onto the current projects.json. Used when the push was rejected
// because someone saved in /admin first. Safe to run twice: anything already there, or known, is skipped.
// Run: node scripts/apply-added.mjs added.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { addEntries, serialize } = createRequire(import.meta.url)('../api/_lib/projects-format.js');
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'projects.json');
const { data, added } = addEntries(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
if (added.length) fs.writeFileSync(file, serialize(data));
console.log(added.length ? `Re-applied: ${added.map((p) => p.name).join(', ')}` : 'Nothing to re-apply (already there, or hidden or deleted since).');
