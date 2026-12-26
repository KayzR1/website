// Run: node --test tests/brain-file.test.mjs
// The 3D brain is built once by scripts/build-brain.mjs and saved as admin/brain.bin. These tests keep the saved file in step with the
// generator and check that the page's reader accepts it and refuses damaged copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './support.mjs';
import { buildFile, OUT } from '../scripts/build-brain.mjs';
import { parseMesh, REGION_KEYS, lobeOf, placeNodes } from '../admin/brain3d.mjs';

const saved = fs.readFileSync(OUT), ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

test('the saved brain is exactly what the generator makes now (run: node scripts/build-brain.mjs)', () => {
  assert.ok(buildFile().equals(saved), 'admin/brain.bin is out of date');
  assert.ok(saved.length < 2600 * 1024, 'the file should stay small');
});

test('the reader accepts it: finite points inside the head, every region has places for memories', () => {
  const m = parseMesh(ab(saved)); assert.ok(m.count > 80000);
  assert.ok(m.pos.every(Number.isFinite)); for (let i = 0; i < m.count; i++) { assert.ok(Math.abs(m.pos[i * 3]) < 1.3 && Math.abs(m.pos[i * 3 + 1]) < 1.2 && Math.abs(m.pos[i * 3 + 2]) < 1.0); }
  assert.ok(m.reg.every((r) => r >= 0 && r <= 6)); assert.ok(m.fold.every((f) => f >= 0 && f <= 1));
  for (const k of REGION_KEYS) assert.ok(m.anchors[k].length >= 3, k);
  const placed = placeNodes(['frontal', 'frontal', 'temporal', 'hippocampus', 'cerebellum', 'occipital', 'parietal'], m.anchors); assert.equal(placed.length, 7); assert.ok(placed.every((q) => q.p.every(Number.isFinite)));
});

test('damaged or foreign files are refused', () => {
  assert.throws(() => parseMesh(ab(saved.subarray(0, saved.length - 5))), /Damaged/);
  const wrong = Buffer.from(saved); wrong.write('XXXX', 0); assert.throws(() => parseMesh(ab(wrong)), /Not a brain/);
  assert.throws(() => parseMesh(new ArrayBuffer(3)), /Not a brain/);
});

test('the lobes sit where a brain has them (front is +1)', () => {
  assert.equal(lobeOf(0.8, 0.3), 0); assert.equal(lobeOf(-0.2, 0.45), 1); assert.equal(lobeOf(-0.85, 0.1), 2); assert.equal(lobeOf(0.0, -0.35), 3);
});

test('the page code has no network call besides the brain file and no eval', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'admin', 'brain3d.mjs'), 'utf8');
  assert.deepEqual([...src.matchAll(/fetch\(([^)]*)\)/g)].map((x) => x[1].split(',')[0]), ["'/admin/brain.bin'"]); assert.doesNotMatch(src, /\beval\(|new Function|innerHTML/);
});
