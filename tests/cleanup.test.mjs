// Run: node --test tests/cleanup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './support.mjs';

const read = (f) => fs.readFileSync(path.join(repoRoot, f), 'utf8');
const vercel = JSON.parse(read('vercel.json'));

test('old pages are permanent redirects in vercel.json, and the files are gone', () => {
  const want = { '/books.html': '/', '/movies.html': '/', '/thoughts.html': '/notes.html' };
  assert.equal(vercel.redirects.length, 3);
  for (const r of vercel.redirects) { assert.equal(r.destination, want[r.source], r.source); assert.equal(r.permanent, true); }
  for (const f of ['books.html', 'movies.html', 'thoughts.html']) assert.ok(!fs.existsSync(path.join(repoRoot, f)), f);
});

test('nothing on the site still links to the old pages', () => {
  for (const f of fs.readdirSync(repoRoot).filter((f) => /\.(html|xml|js|mjs)$/.test(f))) assert.doesNotMatch(read(f), /\b(books|movies|thoughts)\.html/, f);
  assert.doesNotMatch(read('sitemap.xml'), /books|movies|thoughts/);
});
