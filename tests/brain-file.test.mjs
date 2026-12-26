// Run: node --test tests/brain-file.test.mjs
// The 3D brain is built once by scripts/build-brain.mjs from a real brain scan and saved as admin/brain.bin. These tests check the saved
// file is anatomically sensible and that the page's reader accepts it and refuses damaged copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './support.mjs';
import { buildFile, OUT } from '../scripts/build-brain.mjs';
import { parseMesh, REGION_KEYS, placeNodes } from '../admin/brain3d.mjs';

const saved = fs.readFileSync(OUT), ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

test('the saved file stays small, and the generator is told where the scan meshes are (they are not kept in the repo)', () => {
  assert.ok(saved.length < 2600 * 1024, 'the file should stay small');
  assert.throws(() => buildFile(path.join(repoRoot, 'no-such-folder')), /Missing/);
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

test('the lobes sit where a real brain has them (front is -x, up is +y, left is +z)', () => {
  const m = parseMesh(ab(saved)), mean = (id, k) => { let s = 0, n = 0; for (let i = 0; i < m.count; i++) if (m.reg[i] === id) { s += m.pos[i * 3 + k]; n++; } assert.ok(n > 1000, `region ${id} has particles`); return s / n; };
  const [F, P, O, T, H, C] = [0, 1, 2, 3, 4, 5].map((id) => [mean(id, 0), mean(id, 1), mean(id, 2)]);
  assert.ok(F[0] < P[0] && P[0] < O[0], 'frontal is in front of parietal, parietal in front of occipital');
  assert.ok(T[1] < P[1] && T[1] < F[1], 'temporal hangs below the frontal and parietal lobes');
  assert.ok(C[0] > 0.3 && C[1] < T[1], 'the cerebellum is at the back and bottom');
  assert.ok(Math.abs(H[1] - T[1]) < 0.25 && Math.abs(F[2]) < 0.1, 'the hippocampus is tucked under the temporal lobe; both halves are filled');
  let left = 0; for (let i = 0; i < m.count; i++) if (m.pos[i * 3 + 2] > 0) left++; assert.ok(Math.abs(left / m.count - 0.5) < 0.1, 'left and right halves are balanced');
});

test('the page code has no network call besides the brain file and no eval', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'admin', 'brain3d.mjs'), 'utf8');
  assert.deepEqual([...src.matchAll(/fetch\(([^)]*)\)/g)].map((x) => x[1].split(',')[0]), ["'/admin/brain.bin'"]); assert.doesNotMatch(src, /\beval\(|new Function|innerHTML/);
});
