// Builds the 3D brain ONCE and writes admin/brain.bin, the file the Cortex page loads. It is made from a real human brain: the
// surface of an MRI scan, run through FreeSurfer, published as "Brain for Blender" by Anderson Winkler (https://brainder.org/brain-for-blender,
// CC BY-SA 3.0). The meshes are not kept in this repository (about 40 MB); to rebuild, download pial_Full, pial_DK and subcortical
// (the .obj versions), unpack them side by side in one folder and run:   node scripts/build-brain.mjs <that folder>
// Particles are sampled evenly over the folded surface. Each carries its lobe (from the Desikan-Killiany atlas), its surface
// direction and how deep in a furrow it sits. Memories can sit on the frontal, parietal, occipital and temporal lobes, the hippocampus and the cerebellum.
// File: 'BRN4', u32 length of a JSON header, the header (padded to 4 bytes), then for all particles: positions (int16 x3,
// 1/16000 units), surface direction (int8 x3), region (uint8), fold (uint8: 255 = crown, low = furrow). No colour is saved: the page draws every particle in one ink.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGION_KEYS, REG_ID, sm } from '../admin/brain3d.mjs';

export const POS_SCALE = 16000, MAX_ANCHORS = 150;
const COUNTS = { cortex: 156000, cerebellum: 16000, stem: 4000, hippocampus: 5000 }; // particles per part (hippocampus: each side)
const LOBE = { // Desikan-Killiany region -> lobe
  frontal: ['caudalanteriorcingulate', 'caudalmiddlefrontal', 'frontalpole', 'lateralorbitofrontal', 'medialorbitofrontal', 'paracentral', 'parsopercularis', 'parsorbitalis', 'parstriangularis', 'precentral', 'rostralanteriorcingulate', 'rostralmiddlefrontal', 'superiorfrontal'],
  parietal: ['inferiorparietal', 'isthmuscingulate', 'postcentral', 'posteriorcingulate', 'precuneus', 'superiorparietal', 'supramarginal'],
  occipital: ['cuneus', 'lateraloccipital', 'lingual', 'pericalcarine'],
  temporal: ['bankssts', 'entorhinal', 'fusiform', 'inferiortemporal', 'insula', 'middletemporal', 'parahippocampal', 'superiortemporal', 'temporalpole', 'transversetemporal'],
};
const LOBE_OF = Object.fromEntries(Object.entries(LOBE).flatMap(([k, list]) => list.map((n) => [n, REG_ID[k]])));

// a small seeded random generator, so the same meshes always give the same file
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function readObj(file) {
  const v = [], f = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.charCodeAt(0) === 118 && line.charCodeAt(1) === 32) { const p = line.split(' '); v.push(+p[1], +p[2], +p[3]); }
    else if (line.charCodeAt(0) === 102 && line.charCodeAt(1) === 32) { const p = line.split(' '); f.push(parseInt(p[1], 10) - 1, parseInt(p[2], 10) - 1, parseInt(p[3], 10) - 1); }
  }
  return { v: Float64Array.from(v), f: Uint32Array.from(f) };
}
function vertexNormals(v, f) {
  const n = new Float64Array(v.length);
  for (let t = 0; t < f.length; t += 3) {
    const a = f[t] * 3, b = f[t + 1] * 3, c = f[t + 2] * 3, ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx;
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}
function neighbours(count, f) { // compressed lists of the vertices each vertex shares an edge with
  const deg = new Uint32Array(count + 1);
  for (let t = 0; t < f.length; t += 3) for (let k = 0; k < 3; k++) deg[f[t + k] + 1] += 2;
  for (let i = 0; i < count; i++) deg[i + 1] += deg[i];
  const at = deg.slice(0, count), list = new Uint32Array(deg[count]);
  for (let t = 0; t < f.length; t += 3) for (let k = 0; k < 3; k++) { const a = f[t + k], b = f[t + (k + 1) % 3], c = f[t + (k + 2) % 3]; list[at[a]++] = b; list[at[a]++] = c; }
  return { start: deg, list };
}
function smooth(v, nb, rounds) { // the surface with its folds ironed out a little
  let a = Float64Array.from(v), b = new Float64Array(v.length); const count = v.length / 3;
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < count; i++) {
      const s = nb.start[i], e = nb.start[i + 1], m = e - s; let x = 0, y = 0, z = 0;
      for (let k = s; k < e; k++) { const j = nb.list[k] * 3; x += a[j]; y += a[j + 1]; z += a[j + 2]; }
      b[i * 3] = a[i * 3] * 0.5 + (x / m) * 0.5; b[i * 3 + 1] = a[i * 3 + 1] * 0.5 + (y / m) * 0.5; b[i * 3 + 2] = a[i * 3 + 2] * 0.5 + (z / m) * 0.5;
    }
    [a, b] = [b, a];
  }
  return a;
}
// how deep in a furrow each vertex sits: how far the ironed-out surface lies outside it, at a coarse and a fine scale; 1 = crown, 0 = fundus
function foldValue(v, n, nb) {
  const count = v.length / 3, out = new Float32Array(count);
  const depth = (rounds) => { const s = smooth(v, nb, rounds), d = new Float32Array(count); for (let i = 0; i < count; i++) d[i] = (s[i * 3] - v[i * 3]) * n[i * 3] + (s[i * 3 + 1] - v[i * 3 + 1]) * n[i * 3 + 1] + (s[i * 3 + 2] - v[i * 3 + 2]) * n[i * 3 + 2]; return d; };
  const norm = (d) => { const s = Float32Array.from(d).sort(), lo = s[Math.floor(count * 0.08)], hi = s[Math.floor(count * 0.92)]; return Float32Array.from(d, (x) => sm(lo, hi, x)); };
  const coarse = norm(depth(90)), fine = norm(depth(8));
  for (let i = 0; i < count; i++) out[i] = 1 - (0.65 * coarse[i] + 0.35 * fine[i]);
  return out;
}

// one surface -> its vertices turned into the page's axes (x back-to-front, y up, z left-right), with normals, regions and folds
function surface(file, fit, regionOf, foldOf) {
  const m = readObj(file), n = vertexNormals(m.v, m.f), count = m.v.length / 3, nb = neighbours(count, m.f);
  let out = 0; const mid = [0, 0, 0]; for (let i = 0; i < m.v.length; i += 3) for (let k = 0; k < 3; k++) mid[k] += m.v[i + k] / count;
  for (let i = 0; i < m.v.length; i += 3) out += (m.v[i] - mid[0]) * n[i] + (m.v[i + 1] - mid[1]) * n[i + 1] + (m.v[i + 2] - mid[2]) * n[i + 2];
  if (out < 0) for (let i = 0; i < n.length; i++) n[i] = -n[i]; // normals point outwards
  const fold = foldOf ? foldOf(m.v, n, nb) : null, reg = regionOf ? regionOf(m.v, nb, count) : null;
  return { ...m, n, fold, reg, count, nb };
}
const turn = (x, y, z, fit) => [-(y - fit.cy) * fit.s, (z - fit.cz) * fit.s + fit.y0, -(x - fit.cx) * fit.s]; // scan axes (x right, y front, z up) -> page axes
const turnDir = (x, y, z) => [-y, z, -x];

function sample(surf, fit, count, rand, extra) { // points spread evenly over the area of the surface
  const { v, f, n } = surf, tri = f.length / 3, cum = new Float64Array(tri); let total = 0;
  for (let t = 0; t < tri; t++) {
    const a = f[t * 3] * 3, b = f[t * 3 + 1] * 3, c = f[t * 3 + 2] * 3, ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    total += 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx); cum[t] = total;
  }
  const out = [];
  for (let k = 0; k < count; k++) {
    const r = rand() * total; let lo = 0, hi = tri - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    let u = rand(), w = rand(); if (u + w > 1) { u = 1 - u; w = 1 - w; } const q = 1 - u - w, ids = [f[lo * 3], f[lo * 3 + 1], f[lo * 3 + 2]], ws = [q, u, w];
    const P = [0, 0, 0], N = [0, 0, 0]; let best = 0;
    ids.forEach((id, i) => { for (let d = 0; d < 3; d++) { P[d] += v[id * 3 + d] * ws[i]; N[d] += n[id * 3 + d] * ws[i]; } if (ws[i] > ws[best]) best = i; });
    const nl = Math.hypot(...N) || 1, vb = ids[best], p = turn(P[0], P[1], P[2], fit), nn = turnDir(N[0] / nl, N[1] / nl, N[2] / nl);
    out.push({ p, n: nn, ...extra(p, vb, ids, ws, nn) });
  }
  return out;
}

function farthest(list, count, rand) { // picks that spread out over the surface
  const pool = []; const step = Math.max(1, Math.floor(list.length / 4000)); for (let i = Math.floor(rand() * step); i < list.length; i += step) pool.push(list[i]);
  if (!pool.length) return [];
  const chosen = [pool[0]], dist = pool.map((q) => (q.p[0] - pool[0].p[0]) ** 2 + (q.p[1] - pool[0].p[1]) ** 2 + (q.p[2] - pool[0].p[2]) ** 2);
  while (chosen.length < Math.min(count, pool.length)) {
    let bi = 0; for (let i = 1; i < pool.length; i++) if (dist[i] > dist[bi]) bi = i;
    const c = pool[bi]; chosen.push(c);
    for (let i = 0; i < pool.length; i++) { const d = (pool[i].p[0] - c.p[0]) ** 2 + (pool[i].p[1] - c.p[1]) ** 2 + (pool[i].p[2] - c.p[2]) ** 2; if (d < dist[i]) dist[i] = d; }
  }
  return chosen;
}

export function buildFile(src) {
  const rand = rng(20260101), at = (...p) => path.join(src, ...p);
  const need = [at('pial_Full', 'pial_Full_obj', 'lh.pial.obj'), at('pial_DK', 'pial_DK_obj'), at('subcortical', 'subcortical_obj', 'Brain-Stem.obj')];
  for (const f of need) if (!fs.existsSync(f)) throw new Error(`Missing ${f}. See the top of scripts/build-brain.mjs.`);
  // fit: the whole cortex is scaled to the same length the page was built for (1.84) and centred
  const raw = ['lh', 'rh'].map((h) => readObj(at('pial_Full', 'pial_Full_obj', `${h}.pial.obj`)).v);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of raw) for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v[i + k]); hi[k] = Math.max(hi[k], v[i + k]); }
  const fit = { s: 1.84 / (hi[1] - lo[1]), cx: (lo[0] + hi[0]) / 2, cy: (lo[1] + hi[1]) / 2, cz: (lo[2] + hi[2]) / 2, y0: 0.08 };
  const parts = [], anchors = Object.fromEntries(REGION_KEYS.map((k) => [k, []]));
  const labels = (side) => (v, nb, count) => { // lobe of each vertex: the atlas files carry the same vertices as the full surface
    const key = (x, y, z) => `${x},${y},${z}`, where = new Map();
    for (let i = 0; i < count; i++) where.set(key(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]), i);
    const reg = new Int8Array(count).fill(-1), dir = at('pial_DK', 'pial_DK_obj');
    for (const name of fs.readdirSync(dir).filter((x) => x.startsWith(`${side}.pial.DK.`))) {
      const id = LOBE_OF[name.slice(`${side}.pial.DK.`.length, -4)]; if (id === undefined) continue;
      const m = readObj(path.join(dir, name)); for (let i = 0; i < m.v.length; i += 3) { const j = where.get(key(m.v[i], m.v[i + 1], m.v[i + 2])); if (j !== undefined) reg[j] = id; }
    }
    for (let todo = true; todo;) { // the inner wall has no atlas label: it takes the lobe of its nearest labelled neighbours
      todo = false; const next = Int8Array.from(reg);
      for (let i = 0; i < count; i++) if (reg[i] < 0) { const c = [0, 0, 0, 0]; for (let k = nb.start[i]; k < nb.start[i + 1]; k++) { const r = reg[nb.list[k]]; if (r >= 0) c[r]++; } const m = Math.max(...c); if (m) next[i] = c.indexOf(m); else todo = true; }
      reg.set(next);
    }
    return reg;
  };
  for (const side of ['lh', 'rh']) {
    const surf = surface(at('pial_Full', 'pial_Full_obj', `${side}.pial.obj`), fit, labels(side), foldValue);
    parts.push(...sample(surf, fit, COUNTS.cortex / 2, rand, (p, vb, ids, ws, nn) => ({ reg: surf.reg[vb], fold: surf.fold[vb] * (nn[2] * p[2] < -0.5 ? 0.55 : 1) }))); // the flat inner wall between the halves gets a mid tone
  }
  const sub = (name) => surface(at('subcortical', 'subcortical_obj', `${name}.obj`), fit);
  for (const side of ['Left', 'Right']) {
    const cb = sub(`${side}-Cerebellum-Cortex`); // the folia: fine ridges across the cerebellum
    parts.push(...sample(cb, fit, COUNTS.cerebellum / 2, rand, (p) => ({ reg: REG_ID.cerebellum, fold: 0.74 + 0.26 * Math.sin(70 * p[1] + 9 * p[0]) ** 2 })));
    parts.push(...sample(sub(`${side}-Hippocampus`), fit, COUNTS.hippocampus, rand, () => ({ reg: REG_ID.hippocampus, fold: 0.7 })));
  }
  parts.push(...sample(sub('Brain-Stem'), fit, COUNTS.stem, rand, () => ({ reg: REG_ID.stem, fold: 0.55 })));
  // places for memories: spread picks on the outer face of each lobe's crowns, on the hippocampus and on the cerebellum
  const pick = (key, test) => farthest(parts.filter((q) => q.reg === REG_ID[key] && test(q)), MAX_ANCHORS, rand);
  for (const key of ['frontal', 'parietal', 'occipital', 'temporal']) anchors[key] = pick(key, (q) => q.fold > 0.6 && q.n[2] * q.p[2] > 0 && Math.abs(q.n[2]) > 0.5);
  anchors.hippocampus = pick('hippocampus', () => true); anchors.cerebellum = pick('cerebellum', (q) => Math.abs(q.n[2]) > 0.3 || q.n[1] < -0.5);

  const V = parts.length, pos = new Int16Array(V * 3), nrm = new Int8Array(V * 3), reg = new Uint8Array(V), fold = new Uint8Array(V);
  parts.forEach((q, o) => { for (let k = 0; k < 3; k++) { pos[o * 3 + k] = Math.round(q.p[k] * POS_SCALE); nrm[o * 3 + k] = Math.round(q.n[k] * 127); } reg[o] = q.reg; fold[o] = Math.round(Math.min(1, Math.max(0, q.fold)) * 255); });
  const keep = (list) => list.map((a) => [...a.p, ...a.n].map((x) => Math.round(x * 1000) / 1000));
  const header = JSON.stringify({ vertices: V, scale: POS_SCALE, anchors: Object.fromEntries(REGION_KEYS.map((k) => [k, keep(anchors[k])])) });
  const hb = Buffer.from(header, 'utf8'), pad = (4 - (hb.length % 4)) % 4, head = Buffer.alloc(8 + hb.length + pad, 0x20);
  head.write('BRN4', 0, 'ascii'); head.writeUInt32LE(hb.length + pad, 4); hb.copy(head, 8);
  return Buffer.concat([head, Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(reg), Buffer.from(fold)]);
}
const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(here, '..', 'admin', 'brain.bin');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('Usage: node scripts/build-brain.mjs <folder with pial_Full, pial_DK and subcortical>'); process.exit(1); }
  const b = buildFile(process.argv[2]); fs.writeFileSync(OUT, b); console.log(`wrote admin/brain.bin, ${(b.length / 1024).toFixed(0)} KB`);
}
