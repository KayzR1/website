// A 3D brain for the memory map, drawn with plain WebGL (no library). The shape is built here, in code, once: two hemispheres
// with folds, a lateral and a central groove, a cerebellum, a brain stem and two hippocampi, each part coloured by the lobe it
// belongs to. Memories are dots on the surface of the lobe that stores that kind of thing; connections are arcs over the
// surface. Drag to turn it, pinch or scroll to zoom, tap a dot or a lobe. "Cut open" removes the near half so the
// hippocampus shows. Nothing here touches the network or the page except the canvas it is given.

// ---------- the regions ----------
export const REGION_KEYS = ['frontal', 'parietal', 'occipital', 'temporal', 'hippocampus', 'cerebellum'];
const COLORS = { frontal: [0.87, 0.64, 0.36], parietal: [0.45, 0.62, 0.82], occipital: [0.74, 0.43, 0.64], temporal: [0.47, 0.70, 0.50], hippocampus: [0.93, 0.44, 0.38], cerebellum: [0.58, 0.57, 0.74] };
const REG_ID = { frontal: 0, parietal: 1, occipital: 2, temporal: 3, hippocampus: 4, cerebellum: 5, stem: 6 };

// a is the front-to-back position (front +1), y is up. Which lobe a point of the cortex belongs to.
const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const sylvianY = (a) => -0.14 + 0.10 * a;
const centralA = (y) => 0.12 - 0.30 * (y - 0.1);
export function lobeWeights(a, y) { // soft weights of [frontal, parietal, occipital, temporal] that sum to 1
  const below = sm(-0.045, 0.045, sylvianY(a) - y) * sm(-0.7, -0.55, a) * (1 - sm(0.5, 0.62, a) * 0.0) * (1 - sm(0.52, 0.66, a)); // under the lateral groove, behind the pole
  const front = sm(-0.04, 0.04, a - centralA(y));
  const occ = 1 - sm(-0.60, -0.46, a);
  const t = below, rest = 1 - t;
  const f = rest * front * (1 - occ), o = rest * occ, p = rest * (1 - front) * (1 - occ);
  return [f, p, o, t];
}
export function lobeOf(a, y) { const w = lobeWeights(a, y); return w.indexOf(Math.max(...w)); }

// ---------- a little noise ----------
function hash(x, y, z) { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
function noise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10), u = fade(xf), v = fade(yf), w = fade(zf), L = (a, b, t) => a + (b - a) * t;
  return L(L(L(hash(xi, yi, zi), hash(xi + 1, yi, zi), u), L(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u), v), L(L(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u), L(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u), v), w);
}
const ridge = (x, y, z) => 1 - Math.abs(noise(x, y, z) * 2 - 1); // 1 on a crest, 0 in a groove

// ---------- the shape ----------
const A_HALF = 1.0, RY = 0.66, RZ = 0.40, ZC = 0.41;
const spow = (v, e) => Math.sign(v) * Math.abs(v) ** e;
function hemiPoint(theta, phi, s) { // side s = +1 / -1; returns { p: [x,y,z] (x is minus a), a, y, folds, groove }
  const dx = Math.cos(theta), dy = Math.sin(theta) * Math.cos(phi), dz = Math.sin(theta) * Math.sin(phi);
  let a = A_HALF * spow(dx, 0.88), y = RY * spow(dy, 0.82), zl = RZ * spow(dz, 0.72);
  if (y < 0) y *= 0.62;
  const tb = Math.exp(-(((a - 0.1) / 0.45) ** 2) - ((y + 0.30) / 0.22) ** 2); y -= 0.12 * tb; zl += 0.05 * tb * Math.sign(dz);
  if (a < -0.4) { const k = 0.8 + 0.2 * sm(-1.0, -0.4, a); y *= k; zl *= k; }
  if (a > 0.6) y -= 0.08 * ((a - 0.6) / 0.4) ** 2;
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
  const g1 = furrow(3.3, 3, 0.9, 0.09), g2 = furrow(6.2, 40, 0.5, 0.13) * 0.55;
  const groove = Math.max(g1, g2), folds = 1 - groove, d = (-0.07 * g1 - 0.025 * g2 + 0.02 - 0.09 * syl - 0.06 * cen) * (0.3 + 0.7 * lat);
  // push along the outward direction of the ellipsoid (a good enough normal before the mesh normals are computed)
  const nx = (a / (A_HALF * A_HALF)), ny = (y / (RY * RY)), nz = ((z - s * ZC) / (RZ * RZ)), nl = Math.hypot(nx, ny, nz) || 1;
  return { p: [-(a + (nx / nl) * d), y + (ny / nl) * d, z + (nz / nl) * d], a, y, folds, groove: Math.max(syl, cen) };
}

function grid(nu, nv, fn, flip = false) { // vertices from fn(u in [0,1], v in [0,1]) -> {p, color, reg}; returns indexed triangles
  const pos = [], col = [], reg = [], idx = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { const r = fn(i / nu, j === nv ? 0 : j / nv); pos.push(...r.p); col.push(...r.color); reg.push(r.reg); }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * (nv + 1) + j, b = a + 1, c = a + nv + 1, d = c + 1; if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d); }
  return { pos, col, reg, idx };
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
  const pos = [], col = [], reg = [], idx = [], n = path.length;
  for (let i = 0; i < n; i++) {
    const p = path[i], q = path[Math.min(n - 1, i + 1)], o = path[Math.max(0, i - 1)]; let tx = q[0] - o[0], ty = q[1] - o[1], tz = q[2] - o[2]; const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    let ux = 0, uy = 0, uz = 1; if (Math.abs(tz) > 0.9) { ux = 1; uz = 0; }
    let bx = ty * uz - tz * uy, by = tz * ux - tx * uz, bz = tx * uy - ty * ux; const bl = Math.hypot(bx, by, bz) || 1; bx /= bl; by /= bl; bz /= bl;
    const cx = by * tz - bz * ty, cy = bz * tx - bx * tz, cz = bx * ty - by * tx;
    for (let j = 0; j <= around; j++) { const ang = (j % around) / around * Math.PI * 2, r = radii[i]; pos.push(p[0] + (bx * Math.cos(ang) + cx * Math.sin(ang)) * r, p[1] + (by * Math.cos(ang) + cy * Math.sin(ang)) * r, p[2] + (bz * Math.cos(ang) + cz * Math.sin(ang)) * r); col.push(...steps.color(i / (n - 1))); reg.push(steps.reg); }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < around; j++) { const a = i * (around + 1) + j, b = a + 1, c = a + around + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  return { pos, col, reg, idx };
}
const catmull = (pts, per) => { const out = []; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)]; for (let k = 0; k < per; k++) { const t = k / per, t2 = t * t, t3 = t2 * t; out.push([0, 1, 2].map((m) => 0.5 * ((2 * p1[m]) + (-p0[m] + p2[m]) * t + (2 * p0[m] - 5 * p1[m] + 4 * p2[m] - p3[m]) * t2 + (-p0[m] + 3 * p1[m] - 3 * p2[m] + p3[m]) * t3))); } } out.push(pts.at(-1)); return out; };

// Everything that is drawn as a solid, in one list of parts, plus where memories can sit.
export function buildGeometry(detail = 1.35) {
  const nu = Math.round(128 * detail), nv = Math.round(176 * detail), parts = [], anchors = Object.fromEntries(REGION_KEYS.map((k) => [k, []]));
  for (const s of [1, -1]) {
    const gm = grid(nu, nv, (u, v) => {
      const h = hemiPoint(u * Math.PI, v * Math.PI * 2, s), base = lobeColor(h.a, h.y), shade = (0.42 + 0.66 * sm(0.05, 0.6, h.folds)) * (1 - 0.35 * h.groove);
      return { p: h.p, color: base.map((c) => c * shade), reg: lobeOf(h.a, h.y) };
    }, s > 0);
    // the grid gives its own a and y per vertex; recompute them from the points for region lookups
    parts.push({ name: s > 0 ? 'left' : 'right', ...gm, nrm: normals(gm.pos, gm.idx) });
    const regIdx = [[], [], [], []];
    for (let i = 0; i < gm.reg.length; i += 3) { const k = i * 3; if (Math.abs(gm.pos[k + 2]) > 0.3 && gm.pos[k + 1] > -0.5) regIdx[gm.reg[i]].push(i); }
    parts[parts.length - 1].regionVerts = regIdx;
  }
  // cerebellum: a flattened ellipsoid with fine parallel ridges
  const cb = grid(40, 56, (u, v) => { const th = u * Math.PI, ph = v * Math.PI * 2, dx = Math.cos(th), dy = Math.sin(th) * Math.cos(ph), dz = Math.sin(th) * Math.sin(ph); const rid = 0.014 * Math.sin(64 * (dy * 0.17 + dx * 0.06)), r = 1 + rid;
    return { p: [-(-0.60 + 0.32 * dx * r), -0.50 + 0.18 * dy * r, 0.44 * dz * r], color: COLORS.cerebellum.map((c) => c * (0.78 + 0.22 * Math.sin(64 * (dy * 0.17 + dx * 0.06)) ** 2)), reg: REG_ID.cerebellum }; }, true);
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

// where each memory goes: nodes spread over the lobe that stores them
export function placeNodes(regionsOfNodes, anchors) {
  const out = new Array(regionsOfNodes.length), taken = Object.fromEntries(REGION_KEYS.map((k) => [k, []]));
  regionsOfNodes.forEach((key, i) => {
    const list = anchors[key]; if (!list || !list.length) { out[i] = { p: [0, 0, 0], n: [0, 1, 0] }; return; }
    const mine = taken[key]; let best = list[(i * 7919) % list.length], bestD = -1;
    const pool = key === 'hippocampus' ? list : list.filter((a, k) => k % 3 === (i % 3));
    for (const c of (pool.length ? pool : list)) {
      const side = (mine.length % 2 ? -1 : 1); if (key !== 'hippocampus' && Math.sign(c.p[2] || 1) !== side) continue;
      const d = mine.length ? Math.min(...mine.map((m) => Math.hypot(m.p[0] - c.p[0], m.p[1] - c.p[1], m.p[2] - c.p[2]))) : 1; if (d > bestD) { bestD = d; best = c; }
    }
    mine.push(best); out[i] = { p: best.p, n: best.n || [0, 0, 1], key };
  });
  return out;
}

// ---------- matrices ----------
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
const persp = (fov, asp, n, f) => { const t = 1 / Math.tan(fov / 2), o = new Float32Array(16); o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = (2 * f * n) / (n - f); return o; };
const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); };
const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); };
const trans = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const xform = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14], m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]];

// ---------- shaders ----------
const MESH_VS = `attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aCol; attribute float aReg;
uniform mat4 uMVP; uniform mat4 uRot; varying vec3 vN; varying vec3 vCol; varying float vReg; varying vec3 vModel;
void main(){ vN = mat3(uRot) * aNrm; vCol = aCol; vReg = aReg; vModel = aPos; gl_Position = uMVP * vec4(aPos, 1.0); }`;
const MESH_FS = `precision mediump float; varying vec3 vN; varying vec3 vCol; varying float vReg; varying vec3 vModel;
uniform float uCut; uniform float uFocus;
void main(){
  if (uCut > 0.5 && vModel.z > -0.10 && vReg < 4.5) discard;
  vec3 n = normalize(vN); vec3 col = vCol; bool front = gl_FrontFacing; if (!front) { n = -n; col = vec3(0.36, 0.22, 0.22) * (0.8 + 0.4 * (vCol.r + vCol.g + vCol.b) / 3.0); }
  vec3 L = normalize(vec3(-0.35, 0.65, 0.75)); float d = dot(n, L) * 0.5 + 0.5; d = d * d * 0.95 + 0.18;
  float rim = pow(1.0 - clamp(n.z, 0.0, 1.0), 3.0) * 0.28;
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0)); float spec = pow(max(dot(n, H), 0.0), 40.0) * 0.18;
  if (uFocus > -0.5) { float on = 1.0 - min(1.0, abs(vReg - uFocus)); float g = dot(col, vec3(0.33)); col = mix(vec3(g * 0.92 + 0.08), col * 1.12, on); }
  gl_FragColor = vec4(col * d + rim * vec3(0.85, 0.92, 1.0) + spec, 1.0);
}`;
const EDGE_VS = `attribute vec3 aPos; attribute vec3 aOther; attribute float aSide; attribute float aT; attribute float aKind; attribute float aState;
uniform mat4 uMVP; uniform vec2 uRes; uniform float uWidth; varying float vT; varying float vKind; varying float vState; varying vec3 vModel;
void main(){
  vec4 p = uMVP * vec4(aPos, 1.0); vec4 q = uMVP * vec4(aOther, 1.0); vec2 a = p.xy / p.w, b = q.xy / q.w;
  vec2 dir = (b - a) * uRes; dir = dir / (length(dir) + 0.0001); vec2 nrm = vec2(-dir.y, dir.x);
  float w = uWidth * (aState > 0.5 && aState < 1.5 ? 2.0 : 1.0);
  p.xy += nrm * aSide * (w / uRes) * p.w; gl_Position = p; vT = aT; vKind = aKind; vState = aState; vModel = aPos; }`;
const EDGE_FS = `precision mediump float; varying float vT; varying float vKind; varying float vState; varying vec3 vModel; uniform float uTime; uniform float uCut;
void main(){
  if (uCut > 0.5 && vModel.z > -0.10) discard;
  vec3 col = vKind > 0.5 ? vec3(0.22, 0.52, 0.98) : vec3(0.16, 0.14, 0.12); float a = vKind > 0.5 ? 0.85 : 0.55;
  if (vKind > 0.5) { float dash = step(fract(vT * 7.0 - uTime * 1.6), 0.58); a *= 0.35 + 0.65 * dash; }
  if (vState > 1.5) a *= 0.12; if (vState > 0.5 && vState < 1.5) { a = 1.0; if (vKind < 0.5) col = vec3(0.05); }
  gl_FragColor = vec4(col, a); }`;
const PT_VS = `attribute vec3 aPos; attribute vec3 aCol; attribute float aSize; attribute float aState;
uniform mat4 uMVP; uniform float uDpr; uniform float uTime; varying vec3 vCol; varying float vState; varying vec3 vModel;
void main(){ vec4 p = uMVP * vec4(aPos, 1.0); float s = aSize * uDpr * (3.3 / p.w); if (aState > 0.5 && aState < 1.5) s *= 1.5 + 0.12 * sin(uTime * 5.0);
  gl_PointSize = s; gl_Position = p; vCol = aCol; vState = aState; vModel = aPos; }`;
const PT_FS = `precision mediump float; varying vec3 vCol; varying float vState; varying vec3 vModel; uniform float uCut;
void main(){
  if (uCut > 0.5 && vModel.z > -0.10) discard;
  vec2 c = gl_PointCoord - 0.5; float r = length(c); if (r > 0.5) discard;
  float ring = smoothstep(0.30, 0.38, r); vec3 col = mix(vCol, vec3(1.0), ring * 0.95); float a = vState > 1.5 ? 0.25 : 1.0;
  if (vState > 0.5 && vState < 1.5) col = mix(col, vec3(1.0, 0.95, 0.5), 0.35);
  gl_FragColor = vec4(col, a); }`;

function program(gl, vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader'); return s; };
  const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link'); return p;
}
const buf = (gl, data, target = gl.ARRAY_BUFFER, usage = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; };

// ---------- the scene ----------
// nodes: [{ region, kind, size, degree }], edges: [{ a, b, kind }]. Returns null when WebGL is not available.
export function createBrain(canvas, { nodes, edges, onNode, onRegion, onClear }) {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: false });
  if (!gl) return null;
  let geo, progMesh, progEdge, progPt;
  try { geo = buildGeometry(); progMesh = program(gl, MESH_VS, MESH_FS); progEdge = program(gl, EDGE_VS, EDGE_FS); progPt = program(gl, PT_VS, PT_FS); } catch { return null; }
  const U = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])), A = (p, n) => gl.getAttribLocation(p, n);
  const uM = U(progMesh, ['uMVP', 'uRot', 'uCut', 'uFocus']), uE = U(progEdge, ['uMVP', 'uRes', 'uWidth', 'uTime', 'uCut']), uP = U(progPt, ['uMVP', 'uDpr', 'uTime', 'uCut']);
  const meshes = geo.parts.map((p) => ({ pos: buf(gl, new Float32Array(p.pos)), nrm: buf(gl, p.nrm), col: buf(gl, new Float32Array(p.col)), reg: buf(gl, new Float32Array(p.reg)), idx: buf(gl, new Uint32Array(p.idx), gl.ELEMENT_ARRAY_BUFFER), n: p.idx.length }));
  const uint = gl.getExtension('OES_element_index_uint'); if (!uint) return null;

  // memories sit on the surface, lifted a little so the folds do not hide them
  const place = placeNodes(nodes.map((n) => n.region), geo.anchors);
  const at = place.map((q, i) => (nodes[i].region === 'hippocampus' ? q.p : q.p.map((v, k) => v + q.n[k] * 0.045)));
  const ptCol = nodes.map((n) => COLORS[n.region] || [0.5, 0.5, 0.5]), ptSize = nodes.map((n) => (n.kind === 'project' ? 17 : n.kind === 'note' ? 13 : n.week ? 13 : 9 + Math.min(n.degree || 0, 4)));
  const state = new Float32Array(nodes.length);
  const ptPos = buf(gl, new Float32Array(at.flat())), ptC = buf(gl, new Float32Array(ptCol.flat())), ptS = buf(gl, new Float32Array(ptSize)), ptState = buf(gl, state, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);

  // connections: arcs over the surface, drawn as thin ribbons so they have a real width on any screen
  const SEG = 22, ev = [], eRange = [];
  edges.forEach((e, k) => {
    const P = at[e.a], Q = at[e.b], mid = P.map((v, i) => (v + Q[i]) / 2), dist = Math.hypot(...P.map((v, i) => v - Q[i])), ml = Math.hypot(...mid) || 1;
    const C = mid.map((v, i) => v + (v / ml) * (0.12 + 0.35 * dist)), pts = Array.from({ length: SEG + 1 }, (_, i) => { const t = i / SEG; return P.map((v, m) => (1 - t) * (1 - t) * v + 2 * (1 - t) * t * C[m] + t * t * Q[m]); });
    eRange.push([ev.length / 10, 0]);
    for (let i = 0; i < SEG; i++) for (const [ai, bi, side] of [[i, i + 1, -1], [i, i + 1, 1], [i + 1, i, -1], [i, i + 1, 1], [i + 1, i, 1], [i + 1, i, -1]]) ev.push(...pts[ai], ...pts[bi], side, (ai) / SEG, e.kind === 'similar' ? 1 : 0, 0);
    eRange.at(-1)[1] = ev.length / 10;
  });
  // the vertex layout above stores state in the last float: keep a copy to rewrite it
  const eData = new Float32Array(ev), eBuf = buf(gl, eData, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW), eCount = eData.length / 10;

  // ---------- camera and interaction ----------
  let yaw = 0, pitch = 0.1, dist = 3.35, cut = 0, focus = -1, selNode = -1, time = 0, auto = !matchMedia('(prefers-reduced-motion: reduce)').matches, alive = true, tween = null;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let W = 1, H = 1, mvp = new Float32Array(16), rot = new Float32Array(16);
  const resize = () => { const r = canvas.getBoundingClientRect(); W = Math.max(1, Math.round(r.width * dpr)); H = Math.max(1, Math.round(r.height * dpr)); if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } };
  const camera = () => { rot = mul(rotX(pitch), rotY(yaw)); mvp = mul(persp(0.72, W / H, 0.5, 12), mul(trans(0, 0.02, -dist), rot)); };
  const project = (p) => { const c = xform(mvp, p); return [(c[0] / c[3] * 0.5 + 0.5) * W / dpr, (1 - (c[1] / c[3] * 0.5 + 0.5)) * H / dpr, c[2] / c[3]]; };
  const faces = (i) => { const q = place[i], n = q.n, r = xform(rot, [n[0], n[1], n[2]]), o = xform(rot, [0, 0, 0]); return nodes[i].region === 'hippocampus' ? !!cut : (r[2] - o[2]) > 0.02; };

  function setStates() {
    for (let i = 0; i < nodes.length; i++) state[i] = selNode < 0 ? (focus < 0 || REG_ID[nodes[i].region] === focus ? 0 : 2) : (i === selNode ? 1 : near.has(i) ? 0 : 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, ptState); gl.bufferSubData(gl.ARRAY_BUFFER, 0, state);
    edges.forEach((e, k) => { const s = selNode >= 0 ? (e.a === selNode || e.b === selNode ? 1 : 2) : focus >= 0 ? (REG_ID[nodes[e.a].region] === focus || REG_ID[nodes[e.b].region] === focus ? 1 : 2) : 0; for (let v = eRange[k][0]; v < eRange[k][1]; v++) eData[v * 10 + 9] = s; });
    gl.bindBuffer(gl.ARRAY_BUFFER, eBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, eData);
  }
  let near = new Set();
  const api = {
    select(i) { selNode = i; near = new Set(i < 0 ? [] : [i, ...edges.filter((e) => e.a === i || e.b === i).map((e) => (e.a === i ? e.b : e.a))]); if (i >= 0) focus = -1; setStates(); },
    focus(key) { focus = key ? REG_ID[key] : -1; if (key) { selNode = -1; near = new Set(); turnTo(key); } setStates(); },
    clear() { selNode = -1; focus = -1; near = new Set(); setStates(); },
    cut(on) { cut = on ? 1 : 0; },
    reset() { tween = { y: 0, p: 0.1, d: 3.35, t: 0 }; api.clear(); },
    destroy() { alive = false; ro.disconnect(); },
  };
  function turnTo(key) { // swing the brain so the region faces the viewer
    const c = key === 'hippocampus' ? [0, -0.3, 0.3] : key === 'cerebellum' ? [0.60, -0.50, 0.3] : (() => { const l = geo.anchors[key].filter((a) => a.p[2] > 0); const m = [0, 0, 0]; l.forEach((a) => a.p.forEach((v, k) => { m[k] += v / l.length; })); return m; })();
    tween = { y: Math.atan2(c[0], c[2]), p: Math.max(-0.5, Math.min(0.6, Math.asin(Math.max(-1, Math.min(1, -c[1] / (Math.hypot(...c) || 1)))) * 0.9 + 0.08)), d: 3.0, t: 0 };
    if (key === 'hippocampus') api.cut(true);
  }

  let down = null;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0, px: e.clientX, py: e.clientY }; auto = false; tween = null; pointers.set(e.pointerId, [e.clientX, e.clientY]); });
  const pointers = new Map(); let pinch = 0;
  canvas.addEventListener('pointermove', (e) => {
    if (!down) return; pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2) { const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) dist = Math.min(5, Math.max(2.2, dist * (pinch / d))); pinch = d; down.moved = 99; return; }
    const dx = e.clientX - down.px, dy = e.clientY - down.py; down.px = e.clientX; down.py = e.clientY; down.moved += Math.abs(dx) + Math.abs(dy);
    yaw += dx * 0.008; pitch = Math.max(-1.2, Math.min(1.2, pitch + dy * 0.008));
  });
  const up = (e) => {
    pointers.delete(e.pointerId); pinch = 0; if (!down || pointers.size) return; const d = down; down = null;
    if (d.moved < 8 && performance.now() - d.t < 500) tap(e.clientX, e.clientY);
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', () => { pointers.clear(); down = null; pinch = 0; });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); dist = Math.min(5, Math.max(2.2, dist * (1 + e.deltaY * 0.001))); auto = false; }, { passive: false });
  canvas.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') yaw -= 0.15; else if (e.key === 'ArrowRight') yaw += 0.15; else if (e.key === 'ArrowUp') pitch = Math.max(-1.2, pitch - 0.1); else if (e.key === 'ArrowDown') pitch = Math.min(1.2, pitch + 0.1); else return; e.preventDefault(); auto = false; });

  function tap(cx, cy) {
    const r = canvas.getBoundingClientRect(), x = cx - r.left, y = cy - r.top; let best = -1, bd = 26;
    for (let i = 0; i < nodes.length; i++) { if (!faces(i)) continue; const s = project(at[i]), d = Math.hypot(s[0] - x, s[1] - y); if (d < bd) { bd = d; best = i; } }
    if (best >= 0) return onNode(best);
    // otherwise find the lobe under the finger: march a ray through the brain and look at where it first touches the surface
    const ndcX = (x / r.width) * 2 - 1, ndcY = 1 - (y / r.height) * 2, inv = (p) => p; void inv;
    const hit = rayHit(ndcX, ndcY); if (hit) return onRegion(hit); onClear();
  }
  function rayHit(nx, ny) { // approximate: step along the ray and test against the brain's bounding shape and lobe lookup
    const t = Math.tan(0.36), asp = W / H, d = [nx * t * asp, ny * t, -1], l = Math.hypot(...d), dirv = d.map((v) => v / l), o = [0, 0.02, dist];
    // into model space: invert the rotation (it is orthonormal, so the transpose)
    const R = rot, back = (v, w) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[4] * v[0] + R[5] * v[1] + R[6] * v[2], R[8] * v[0] + R[9] * v[1] + R[10] * v[2]].map((q, k) => q);
    const cam = back([0, -0.02, dist], 1), dm = back(dirv, 0);
    for (let s = dist - 1.4; s < dist + 1.4; s += 0.02) {
      const p = [cam[0] + dm[0] * s, cam[1] + dm[1] * s, cam[2] + dm[2] * s], ex = p[0] / 1.05, ey = p[1] / 0.7, ez = p[2] / 0.82;
      if (cut && p[2] > -0.1) continue;
      const hc = [-(p[0] + 0.60) / 0.34, (p[1] + 0.50) / 0.2, p[2] / 0.45]; if (hc[0] ** 2 + hc[1] ** 2 + hc[2] ** 2 < 1) return 'cerebellum';
      if (cut && Math.abs(p[2]) > 0.1 && Math.abs(p[1] + 0.25) < 0.2 && Math.abs(p[2]) < 0.35 && p[0] > -0.5 && p[0] < 0.4) return 'hippocampus';
      if (ex * ex + ey * ey + ez * ez < 1) { const a = -p[0], k = lobeOf(a, p[1]); return ['frontal', 'parietal', 'occipital', 'temporal'][k]; }
    }
    return null;
  }

  // ---------- drawing ----------
  const ro = new ResizeObserver(() => resize()); ro.observe(canvas); resize();
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
  const attr = (p, name, b, size) => { const l = A(p, name); if (l < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0); };
  let last = performance.now();
  function frame(now) {
    if (!alive || !canvas.isConnected) return; requestAnimationFrame(frame);
    if (document.hidden) return; const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt; resize();
    if (auto) yaw += dt * 0.25;
    if (tween) { tween.t = Math.min(1, tween.t + dt * 2.2); const k = tween.t * tween.t * (3 - 2 * tween.t), shortest = ((tween.y - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI; yaw += shortest * (tween.t < 1 ? 0.14 : 1); pitch += (tween.p - pitch) * 0.14 * (k + 0.2); dist += (tween.d - dist) * 0.14; if (tween.t >= 1 && Math.abs(shortest) < 0.01) tween = null; }
    camera(); gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(progMesh); gl.uniformMatrix4fv(uM.uMVP, false, mvp); gl.uniformMatrix4fv(uM.uRot, false, rot); gl.uniform1f(uM.uCut, cut); gl.uniform1f(uM.uFocus, focus);
    for (const m of meshes) { attr(progMesh, 'aPos', m.pos, 3); attr(progMesh, 'aNrm', m.nrm, 3); attr(progMesh, 'aCol', m.col, 3); attr(progMesh, 'aReg', m.reg, 1); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0); }
    gl.depthMask(false);
    if (eCount) {
      gl.useProgram(progEdge); gl.uniformMatrix4fv(uE.uMVP, false, mvp); gl.uniform2f(uE.uRes, W / dpr, H / dpr); gl.uniform1f(uE.uWidth, 1.1); gl.uniform1f(uE.uTime, time); gl.uniform1f(uE.uCut, cut);
      gl.bindBuffer(gl.ARRAY_BUFFER, eBuf); const stride = 40; const set = (n, size, off) => { const l = A(progEdge, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, off); };
      set('aPos', 3, 0); set('aOther', 3, 12); set('aSide', 1, 24); set('aT', 1, 28); set('aKind', 1, 32); set('aState', 1, 36); gl.drawArrays(gl.TRIANGLES, 0, eCount);
    }
    gl.depthMask(true);
    if (nodes.length) { gl.useProgram(progPt); gl.uniformMatrix4fv(uP.uMVP, false, mvp); gl.uniform1f(uP.uDpr, dpr); gl.uniform1f(uP.uTime, time); gl.uniform1f(uP.uCut, cut); attr(progPt, 'aPos', ptPos, 3); attr(progPt, 'aCol', ptC, 3); attr(progPt, 'aSize', ptS, 1); attr(progPt, 'aState', ptState, 1); gl.drawArrays(gl.POINTS, 0, nodes.length); }
  }
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); alive = false; });
  requestAnimationFrame(frame);
  return api;
}
