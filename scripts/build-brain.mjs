// Builds the 3D brain ONCE and writes admin/brain.bin, the file the Cortex page loads. Run: node scripts/build-brain.mjs
// (a test fails if the committed file is out of date). The shape is generated here, in code: two hemispheres with winding
// furrows, a cerebellum, a brain stem and two hippocampi. The page draws it as a cloud of glowing particles, so only a thinned
// set of surface points is saved (denser where the surface is crowded, so the cloud looks even).
// File: 'BRN3', u32 length of a JSON header, the header (padded to 4 bytes), then for all particles: positions (int16 x3,
// 1/16000 units), colour (uint8 x3), surface direction (int8 x3), region (uint8), fold (uint8: 255 = crown, low = furrow).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGION_KEYS, COLORS, REG_ID, lobeWeights, lobeOf, sm, sylvianY, centralA } from '../admin/brain3d.mjs';

// ---------- a little noise ----------
function hash(x, y, z) { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
function noise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10), u = fade(xf), v = fade(yf), w = fade(zf), L = (a, b, t) => a + (b - a) * t;
  return L(L(L(hash(xi, yi, zi), hash(xi + 1, yi, zi), u), L(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u), v), L(L(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u), L(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u), v), w);
}
const ridge = (x, y, z) => 1 - Math.abs(noise(x, y, z) * 2 - 1); // 1 on a crest, 0 in a groove

// ---------- the shape ----------
const A_HALF = 0.92, RZ = 0.40, ZC = 0.41;
const spow = (v, e) => Math.sign(v) * Math.abs(v) ** e;
// The side outline of a brain, front is +a: [a, top, bottom]. The temporal lobe hangs low in the middle and its pole points forward,
// the underside of the frontal lobe is lifted above it, and the back tapers to the occipital pole.
const OUTLINE = [[-0.92, 0.10, -0.10], [-0.84, 0.32, -0.22], [-0.66, 0.50, -0.32], [-0.40, 0.62, -0.38], [-0.10, 0.68, -0.44], [0.20, 0.67, -0.50], [0.45, 0.62, -0.48], [0.60, 0.57, -0.28], [0.74, 0.50, -0.18], [0.86, 0.36, -0.14], [0.92, 0.14, -0.08]];
function outlineAt(a) { // smooth interpolation along the outline
  const t = Math.min(0.9999, Math.max(0, (a + 0.92) / 1.84)) * (OUTLINE.length - 1), i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return [OUTLINE[i][1] + (OUTLINE[i + 1][1] - OUTLINE[i][1]) * u, OUTLINE[i][2] + (OUTLINE[i + 1][2] - OUTLINE[i][2]) * u];
}
function hemiPoint(theta, phi, s) { // side s = +1 / -1; returns { p: [x,y,z] (x is minus a), a, y, folds, groove }
  const dx = Math.cos(theta), dy = Math.sin(theta) * Math.cos(phi), dz = Math.sin(theta) * Math.sin(phi);
  const a = A_HALF * spow(dx, 0.88), [top, bot] = outlineAt(a), v = spow(dy, 0.82);
  let y = (top + bot) / 2 + ((top - bot) / 2) * v, zl = RZ * spow(dz, 0.72) * (0.7 + 0.3 * Math.min(1, (top - bot) / 0.95));
  let z = s * (ZC + zl);
  const lat = sm(0.25, 0.5, Math.abs(z)); // how far out on the side: grooves and folds show there, the middle wall stays smooth
  const sy = sylvianY(a), syl = Math.exp(-(((y - sy) / 0.035) ** 2)) * sm(-0.5, -0.36, a) * (1 - sm(0.52, 0.66, a)) * lat;
  const cen = Math.exp(-(((a - centralA(y)) / 0.03) ** 2)) * sm(0.02, 0.12, y) * (1 - sm(0.55, 0.68, y)) * lat;
  // Real gyri are broad smooth crowns separated by narrow, deep, winding furrows. A furrow here is the contour line (value 0.5) of
  // a warped noise field: contours wander, branch and close up the way sulci do. A second, finer field adds the small side furrows.
  // the sample point is turned a little so the folds do not line up with the noise grid
  const q = (k, o) => { const X = a * k + o, Y = y * k + o * 0.7, Z = z * k - o * 0.4; return [0.80 * X + 0.36 * Y - 0.48 * Z, -0.42 * X + 0.90 * Y - 0.12 * Z, 0.43 * X + 0.24 * Y + 0.87 * Z]; };
  const warp = (k, o, amt) => { const [x1, y1, z1] = q(k, o); return [(noise(x1 + 7, y1, z1) - 0.5) * amt, (noise(x1, y1 + 13, z1) - 0.5) * amt, (noise(x1, y1, z1 + 29) - 0.5) * amt]; };
  const furrow = (k, o, amt, w) => { const [dx, dy, dz] = warp(k * 0.55, o, amt), [x1, y1, z1] = q(k, o); const v = noise(x1 + dx * k, y1 + dy * k, z1 + dz * k); return 1 - sm(0, w, Math.abs(v - 0.5)); };
  const g1 = furrow(2.7, 3, 0.9, 0.17), g2 = furrow(5.4, 40, 0.5, 0.17) * 0.7, g3 = furrow(10.5, 71, 0.4, 0.18) * 0.4; // broad main furrows, narrower side furrows
  const groove = Math.max(g1, g2, g3), gw = furrow(2.7, 3, 0.9, 0.30), folds = 1 - Math.max(groove, gw * 0.7), // gw: a wide soft shadow around each furrow, so the crowns have shaded valleys
    d = (-0.15 * g1 - 0.06 * g2 - 0.02 * g3 + 0.03 - 0.09 * syl - 0.06 * cen) * (0.3 + 0.7 * lat);
  // push along the outward direction of the ellipsoid (a good enough normal before the mesh normals are computed)
  const nx = (a / (A_HALF * A_HALF)), ny = ((y - (top + bot) / 2) / (((top - bot) / 2) ** 2)), nz = ((z - s * ZC) / (RZ * RZ)), nl = Math.hypot(nx, ny, nz) || 1;
  return { p: [-(a + (nx / nl) * d), y + (ny / nl) * d, z + (nz / nl) * d], a, y, folds, lat, groove: Math.max(syl, cen) };
}

function grid(nu, nv, fn, flip = false) { // vertices from fn(u in [0,1], v in [0,1]) -> {p, color, reg, fold}; returns indexed triangles
  const pos = [], col = [], reg = [], fold = [], idx = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { const r = fn(i / nu, j === nv ? 0 : j / nv); pos.push(...r.p); col.push(...r.color); reg.push(r.reg); fold.push(r.fold ?? 1); }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * (nv + 1) + j, b = a + 1, c = a + nv + 1, d = c + 1; if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d); }
  return { pos, col, reg, fold, idx, nu, nv, flip };
}
function normals(pos, idx) {
  const n = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}

const lobeColor = (a, y) => { const w = lobeWeights(a, y); const c = [0, 0, 0]; ['frontal', 'parietal', 'occipital', 'temporal'].forEach((k, i) => { for (let m = 0; m < 3; m++) c[m] += COLORS[k][m] * w[i]; }); return c; };

function tube(path, radii, around, steps) { // a tube along a list of points
  const pos = [], col = [], reg = [], fold = [], idx = [], n = path.length;
  for (let i = 0; i < n; i++) {
    const p = path[i], q = path[Math.min(n - 1, i + 1)], o = path[Math.max(0, i - 1)]; let tx = q[0] - o[0], ty = q[1] - o[1], tz = q[2] - o[2]; const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    let ux = 0, uy = 0, uz = 1; if (Math.abs(tz) > 0.9) { ux = 1; uz = 0; }
    let bx = ty * uz - tz * uy, by = tz * ux - tx * uz, bz = tx * uy - ty * ux; const bl = Math.hypot(bx, by, bz) || 1; bx /= bl; by /= bl; bz /= bl;
    const cx = by * tz - bz * ty, cy = bz * tx - bx * tz, cz = bx * ty - by * tx;
    for (let j = 0; j <= around; j++) { const ang = (j % around) / around * Math.PI * 2, r = radii[i]; pos.push(p[0] + (bx * Math.cos(ang) + cx * Math.sin(ang)) * r, p[1] + (by * Math.cos(ang) + cy * Math.sin(ang)) * r, p[2] + (bz * Math.cos(ang) + cz * Math.sin(ang)) * r); col.push(...steps.color(i / (n - 1))); reg.push(steps.reg); fold.push(1); }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < around; j++) { const a = i * (around + 1) + j, b = a + 1, c = a + around + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  return { pos, col, reg, fold, idx, nu: n - 1, nv: around, flip: false };
}
const catmull = (pts, per) => { const out = []; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)]; for (let k = 0; k < per; k++) { const t = k / per, t2 = t * t, t3 = t2 * t; out.push([0, 1, 2].map((m) => 0.5 * ((2 * p1[m]) + (-p0[m] + p2[m]) * t + (2 * p0[m] - 5 * p1[m] + 4 * p2[m] - p3[m]) * t2 + (-p0[m] + 3 * p1[m] - 3 * p2[m] + p3[m]) * t3))); } } out.push(pts.at(-1)); return out; };

// Everything that is drawn as a solid, in one list of parts, plus where memories can sit.
export function buildGeometry(detail = 1.9) {
  const nu = Math.round(128 * detail), nv = Math.round(176 * detail), parts = [], anchors = Object.fromEntries(REGION_KEYS.map((k) => [k, []]));
  for (const s of [1, -1]) {
    const gm = grid(nu, nv, (u, v) => {
      const h = hemiPoint(u * Math.PI, v * Math.PI * 2, s), base = lobeColor(h.a, h.y), shade = (0.42 + 0.66 * sm(0.05, 0.6, h.folds)) * (1 - 0.35 * h.groove);
      return { p: h.p, color: base, reg: lobeOf(h.a, h.y), fold: (shade / 1.08) * (0.25 + 0.75 * h.lat) }; // the smooth inner wall between the hemispheres stays dim
    }, s > 0);
    // the grid gives its own a and y per vertex; recompute them from the points for region lookups
    parts.push({ name: s > 0 ? 'left' : 'right', ...gm, nrm: normals(gm.pos, gm.idx) });
    const regIdx = [[], [], [], []];
    for (let i = 0; i < gm.reg.length; i += 3) { const k = i * 3; if (Math.abs(gm.pos[k + 2]) > 0.3 && gm.pos[k + 1] > -0.5) regIdx[gm.reg[i]].push(i); }
    parts[parts.length - 1].regionVerts = regIdx;
  }
  // cerebellum: a flattened ellipsoid with fine parallel ridges
  const cb = grid(40, 56, (u, v) => { const th = u * Math.PI, ph = v * Math.PI * 2, dx = Math.cos(th), dy = Math.sin(th) * Math.cos(ph), dz = Math.sin(th) * Math.sin(ph); const rid = 0.014 * Math.sin(64 * (dy * 0.17 + dx * 0.06)), r = 1 + rid;
    return { p: [-(-0.60 + 0.32 * dx * r), -0.50 + 0.18 * dy * r, 0.44 * dz * r], color: COLORS.cerebellum, fold: 0.78 + 0.22 * Math.sin(64 * (dy * 0.17 + dx * 0.06)) ** 2, reg: REG_ID.cerebellum }; }, true);
  parts.push({ name: 'cerebellum', ...cb, nrm: normals(cb.pos, cb.idx) });
  for (let i = 0; i < cb.pos.length; i += 9) anchors.cerebellum.push({ p: [cb.pos[i], cb.pos[i + 1], cb.pos[i + 2]] });
  const stemPath = catmull([[0.12, -0.28, 0], [0.20, -0.42, 0], [0.30, -0.62, 0], [0.34, -0.9, 0]], 8), stemR = stemPath.map((_, i) => 0.105 - 0.04 * (i / stemPath.length));
  const st = tube(stemPath, stemR, 20, { color: () => [0.86, 0.80, 0.72], reg: REG_ID.stem }); parts.push({ name: 'stem', ...st, nrm: normals(st.pos, st.idx) });
  for (const s of [1, -1]) {
    const path = catmull([[-0.28, -0.30, s * 0.31], [-0.05, -0.37, s * 0.28], [0.20, -0.29, s * 0.26], [0.42, -0.08, s * 0.19], [0.50, 0.04, s * 0.14]], 10), r = path.map((_, i) => 0.058 - 0.026 * (i / path.length));
    const hp = tube(path, r, 14, { color: (t) => COLORS.hippocampus.map((c) => c * (0.85 + 0.15 * t)), reg: REG_ID.hippocampus }); parts.push({ name: 'hippocampus', ...hp, nrm: normals(hp.pos, hp.idx) });
    path.forEach((p, i) => { if (i % 4 === 0) anchors.hippocampus.push({ p }); });
  }
  // places for memories: farthest-point picks from each lobe's side surface, so dots spread out
  for (const [ki, key] of ['frontal', 'parietal', 'occipital', 'temporal'].entries()) {
    const list = [];
    for (const part of parts.filter((x) => x.regionVerts)) for (const v of part.regionVerts[ki]) { if (v % 5) continue; list.push({ p: [part.pos[v * 3], part.pos[v * 3 + 1], part.pos[v * 3 + 2]], n: [part.nrm[v * 3], part.nrm[v * 3 + 1], part.nrm[v * 3 + 2]] }); }
    anchors[key] = list;
  }
  for (const part of parts) if (part.name === 'cerebellum') anchors.cerebellum = anchors.cerebellum.map((a, i) => ({ p: a.p, n: [part.nrm[i * 9], part.nrm[i * 9 + 1], part.nrm[i * 9 + 2]] }));
  return { parts, anchors };
}


export const POS_SCALE = 16000, MAX_ANCHORS = 150;
const rand = (i, j, k) => { let h = Math.imul(i + 1, 374761393) ^ Math.imul(j + 1, 668265263) ^ Math.imul(k + 1, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
const KEEP = { left: 1, right: 1, cerebellum: 0.9 }; // share of grid points kept; the brain stem and hippocampi keep all
export function buildFile() {
  const { parts, anchors } = buildGeometry(), take = [];
  parts.forEach((p, k) => {
    const cols = p.nv + 1;
    for (let i = 0; i <= p.nu; i++) for (let j = 0; j < p.nv; j++) { // the last column repeats the first
      const keep = KEEP[p.name]; if (keep !== undefined && rand(i, j, k) > keep * Math.max(0.18, Math.sin(Math.PI * (i / p.nu))) * 1.25) continue;
      take.push([p, i * cols + j]);
    }
  });
  const V = take.length, pos = new Int16Array(V * 3), col = new Uint8Array(V * 3), nrm = new Int8Array(V * 3), reg = new Uint8Array(V), fold = new Uint8Array(V);
  take.forEach(([p, v], o) => { // a tiny jitter on each position hides the grid rows
    for (let k = 0; k < 3; k++) { pos[o * 3 + k] = Math.round((p.pos[v * 3 + k] + (rand(o, k, 99) - 0.5) * 0.016) * POS_SCALE);  col[o * 3 + k] = Math.round(Math.min(1, p.col[v * 3 + k]) * 255); nrm[o * 3 + k] = Math.round(p.nrm[v * 3 + k] * 127); }
    reg[o] = p.reg[v]; fold[o] = Math.round(Math.min(1, Math.max(0, p.fold[v])) * 255);
  });
  const keepAnchors = (list) => { const step = Math.max(1, Math.ceil(list.length / MAX_ANCHORS)); return list.filter((_, i) => i % step === 0).map((a) => [...a.p, ...(a.n || [0, 0, 1])].map((v) => Math.round(v * 1000) / 1000)); };
  const header = JSON.stringify({ vertices: V, scale: POS_SCALE, anchors: Object.fromEntries(REGION_KEYS.map((k) => [k, keepAnchors(anchors[k])])) });
  const hb = Buffer.from(header, 'utf8'), pad = (4 - (hb.length % 4)) % 4, head = Buffer.alloc(8 + hb.length + pad, 0x20);
  head.write('BRN3', 0, 'ascii'); head.writeUInt32LE(hb.length + pad, 4); hb.copy(head, 8);
  return Buffer.concat([head, Buffer.from(pos.buffer), Buffer.from(col), Buffer.from(nrm.buffer), Buffer.from(reg), Buffer.from(fold)]);
}
const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(here, '..', 'admin', 'brain.bin');
if (process.argv[1] === fileURLToPath(import.meta.url)) { const b = buildFile(); fs.writeFileSync(OUT, b); console.log(`wrote admin/brain.bin, ${(b.length / 1024).toFixed(0)} KB`); }
