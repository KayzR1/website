// The 3D brain on the Cortex map, drawn as ink on the site's cream paper, a cloud of fine particles, with plain WebGL (no library). The shape is NOT made here: it was built once
// by scripts/build-brain.mjs and saved as admin/brain.bin, which this file loads and draws. Memories are glowing dots on the lobe
// that stores that kind of thing; connections are arcs over the surface with signals running along them. Drag to turn it, pinch
// or scroll to zoom, tap a dot or a lobe. "Cut open" removes the near half so the hippocampus shows. The only thing this file
// fetches is /admin/brain.bin from the same site.

// ---------- the regions (shared with scripts/build-brain.mjs) ----------
export const REGION_KEYS = ['frontal', 'parietal', 'occipital', 'temporal', 'hippocampus', 'cerebellum'];
export const REG_ID = { frontal: 0, parietal: 1, occipital: 2, temporal: 3, hippocampus: 4, cerebellum: 5, stem: 6 };

export const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// ---------- reading the saved brain ----------
export function parseMesh(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) !== 'BRN4') throw new Error('Not a brain file.');
  const hl = view.getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, hl))), V = head.vertices, base = 8 + hl;
  if (!Number.isInteger(V) || V < 1 || base + V * 11 !== buffer.byteLength) throw new Error('Damaged brain file.');
  const pos = new Int16Array(buffer, base, V * 3), nrm = new Int8Array(buffer, base + V * 6, V * 3), reg = new Uint8Array(buffer, base + V * 9, V), fold = new Uint8Array(buffer, base + V * 10, V);
  return { count: V, pos: Float32Array.from(pos, (v) => v / head.scale), nrm: Float32Array.from(nrm, (v) => v / 127), reg: Float32Array.from(reg), fold: Float32Array.from(fold, (v) => v / 255),
    anchors: Object.fromEntries(REGION_KEYS.map((k) => [k, (head.anchors[k] || []).map((a) => ({ p: a.slice(0, 3), n: a.slice(3, 6) }))])) };
}
let meshPromise = null; // the file is fetched once per visit
const loadMesh = () => (meshPromise ||= fetch('/admin/brain.bin', { credentials: 'same-origin' }).then((r) => { if (!r.ok) throw new Error('brain file'); return r.arrayBuffer(); }).then(parseMesh).catch((e) => { meshPromise = null; throw e; }));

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

// ---------- shaders: everything is added onto a dark screen, so it glows like a hologram ----------
const CUT = -0.005; // Cut open removes everything left of the middle, so the inner wall of the right half shows
const INK = 'vec3(0.102, 0.098, 0.086)', ACCENT = 'vec3(0.184, 0.373, 0.816)', PAPER = 'vec3(0.957, 0.945, 0.918)'; // the site's ink, blue accent and cream
const CLOUD_VS = `attribute vec3 aPos; attribute vec3 aNrm; attribute float aReg; attribute float aFold;
uniform mat4 uMVP; uniform mat4 uRot; uniform float uDpr; uniform float uK; uniform float uTime; uniform float uFocus; uniform float uDist; varying vec3 vCol; varying float vGlow; varying vec3 vModel; varying float vReg;
void main(){
  vec4 p = uMVP * vec4(aPos, 1.0);
  float sweep = exp(-pow((aPos.y - (-0.75 + 1.7 * fract(uTime * 0.2))) / 0.008, 2.0));
  float crown = pow(clamp((aFold - 0.35) / 0.65, 0.0, 1.0), 1.3), depthFade = clamp(0.5 - (p.w - uDist) * 1.6, 0.04, 1.0), on = 0.0;
  if (uFocus > -0.5) { on = 1.0 - min(1.0, abs(aReg - uFocus)); depthFade = mix(depthFade, 1.0, on); } // the picked part is shown clearly even when it is deep inside
  float facing = (mat3(uRot) * aNrm).z, seen = smoothstep(-0.12, 0.3, facing), rim = pow(1.0 - clamp(abs(facing), 0.0, 1.0), 2.0);
  float ink = ((0.26 + 0.60 * (1.0 - crown)) * (0.7 + 0.3 * facing) + 0.18 * rim) * depthFade * seen; // furrows are the dark engraved lines
  float s = (2.0 + 0.4 * sweep) * uK * uDpr * (3.4 / p.w);
  vec3 tint = ${INK};
  if (uFocus > -0.5) { ink *= mix(0.10, 1.25, on); tint = mix(tint, ${ACCENT}, on); s *= mix(0.6, 1.15, on); }
  vCol = mix(tint, ${ACCENT}, clamp(sweep, 0.0, 1.0)); vGlow = ink + 0.6 * sweep * seen; vModel = aPos; vReg = aReg; gl_PointSize = s; gl_Position = p; }`;
const CLOUD_FS = `precision mediump float; varying vec3 vCol; varying float vGlow; varying vec3 vModel; varying float vReg; uniform float uCut;
void main(){
  if (uCut > 0.5 && vModel.z > ${CUT} && vReg < 4.5) discard;
  float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard;
  gl_FragColor = vec4(vCol, clamp(smoothstep(1.0, 0.55, r) * vGlow, 0.0, 0.92)); }`;
const EDGE_VS = `attribute vec3 aPos; attribute vec3 aOther; attribute float aSide; attribute float aT; attribute float aKind; attribute float aState;
uniform mat4 uMVP; uniform vec2 uRes; uniform float uWidth; varying float vT; varying float vKind; varying float vState; varying vec3 vModel;
void main(){
  vec4 p = uMVP * vec4(aPos, 1.0); vec4 q = uMVP * vec4(aOther, 1.0); vec2 a = p.xy / p.w, b = q.xy / q.w;
  vec2 dir = (b - a) * uRes; dir = dir / (length(dir) + 0.0001); vec2 nrm = vec2(-dir.y, dir.x);
  float w = uWidth * (aState > 0.5 && aState < 1.5 ? 2.0 : 1.0);
  p.xy += nrm * aSide * (w / uRes) * p.w; gl_Position = p; vT = aT; vKind = aKind; vState = aState; vModel = aPos; }`;
const EDGE_FS = `precision mediump float; varying float vT; varying float vKind; varying float vState; varying vec3 vModel; uniform float uTime; uniform float uCut;
void main(){
  if (uCut > 0.5 && vModel.z > ${CUT}) discard;
  vec3 col = vKind > 0.5 ? ${ACCENT} : ${INK}; float a = vKind > 0.5 ? 0.75 : 0.38;
  float pulse = smoothstep(0.86, 1.0, fract(vT - uTime * 0.35 + vModel.x * 0.7)); col = mix(col, ${ACCENT}, pulse); a += pulse * 0.5;
  if (vKind > 0.5) { float dash = step(fract(vT * 7.0 - uTime * 1.6), 0.6); a *= 0.45 + 0.55 * dash; }
  if (vState > 2.5) discard; if (vState > 1.5) a *= 0.10; if (vState > 0.5 && vState < 1.5) a = min(1.0, a * 1.6 + 0.3);
  gl_FragColor = vec4(col, min(a, 1.0)); }`;
const PT_VS = `attribute vec3 aPos; attribute vec3 aCol; attribute float aSize; attribute float aState;
uniform mat4 uMVP; uniform float uDpr; uniform float uK; uniform float uTime; uniform float uDist; varying vec3 vCol; varying float vState; varying vec3 vModel; varying float vFar;
void main(){ vec4 p = uMVP * vec4(aPos, 1.0); vFar = clamp(1.25 - (p.w - uDist) * 0.5, 0.25, 1.0); float s = aSize * uK * uDpr * (3.6 / p.w) * (1.0 + 0.12 * sin(uTime * 2.2 + aPos.x * 23.0 + aPos.y * 17.0));
  if (aState > 0.5 && aState < 1.5) s *= 1.5 + 0.15 * sin(uTime * 5.0);
  gl_PointSize = s; gl_Position = p; vCol = aCol; vState = aState; vModel = aPos; }`;
const PT_FS = `precision mediump float; varying vec3 vCol; varying float vState; varying vec3 vModel; varying float vFar; uniform float uCut;
void main(){
  if (uCut > 0.5 && vModel.z > ${CUT}) discard;
  float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard;
  vec3 fill = (vState > 0.5 && vState < 1.5) ? ${ACCENT} : vCol; // a solid dot with a paper-coloured ring, like the dots on the site
  vec3 col = r > 0.72 ? ${PAPER} : fill; float a = smoothstep(1.0, 0.9, r) * vFar * (vState > 1.5 ? 0.22 : 1.0);
  gl_FragColor = vec4(col, a); }`;

function program(gl, vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader'); return s; };
  const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link'); return p;
}
const buf = (gl, data, target = gl.ARRAY_BUFFER, usage = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; };

// ---------- the scene ----------
// far: how far away the camera starts. zoom: false leaves the scroll wheel to the page. rest: after this many ms with no pointer movement or change it stops drawing (0: never).
// nodes: [{ region, kind, degree, week }], edges: [{ a, b, kind }]. Resolves to the controls, or null when WebGL or the file is not available.
export async function createBrain(canvas, { nodes, edges, onNode, onRegion, onClear, zoom = true, rest = 0, far = 3.35 }) {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
  if (!gl) return null;
  let geo, progCloud, progEdge, progPt;
  try { geo = await loadMesh(); progCloud = program(gl, CLOUD_VS, CLOUD_FS); progEdge = program(gl, EDGE_VS, EDGE_FS); progPt = program(gl, PT_VS, PT_FS); } catch { return null; }
  if (!canvas.isConnected) return null;
  const U = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])), A = (p, n) => gl.getAttribLocation(p, n);
  const uM = U(progCloud, ['uMVP', 'uRot', 'uDpr', 'uK', 'uCut', 'uFocus', 'uTime', 'uDist']), uE = U(progEdge, ['uMVP', 'uRes', 'uWidth', 'uTime', 'uCut']), uP = U(progPt, ['uMVP', 'uDpr', 'uK', 'uTime', 'uCut', 'uDist']);
  const cloud = { pos: buf(gl, geo.pos), nrm: buf(gl, geo.nrm), reg: buf(gl, geo.reg), fold: buf(gl, geo.fold) };

  // memories sit on the surface, lifted a little so the folds do not hide them
  const place = placeNodes(nodes.map((n) => n.region), geo.anchors);
  const at = place.map((q, i) => (nodes[i].region === 'hippocampus' ? q.p : q.p.map((v, k) => v + q.n[k] * 0.05)));
  const ptCol = nodes.map(() => [0.102, 0.098, 0.086]), ptSize = nodes.map((n) => (n.kind === 'project' ? 17 : n.kind === 'note' || n.week ? 13 : 9 + Math.min(n.degree || 0, 4)));
  const state = new Float32Array(nodes.length);
  const ptPos = buf(gl, new Float32Array(at.flat())), ptC = buf(gl, new Float32Array(ptCol.flat())), ptS = buf(gl, new Float32Array(ptSize)), ptState = buf(gl, state, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);

  // connections: arcs over the surface, drawn as thin ribbons so they have a real width on any screen; then a few rings under the brain
  const SEG = 22, ev = [], eRange = [];
  const ribbon = (pts, kind) => { for (let i = 0; i < pts.length - 1; i++) for (const [ai, bi, side] of [[i, i + 1, -1], [i, i + 1, 1], [i + 1, i, -1], [i, i + 1, 1], [i + 1, i, 1], [i + 1, i, -1]]) ev.push(...pts[ai], ...pts[bi], side, ai / (pts.length - 1), kind, 0); };
  edges.forEach((e) => {
    const P = at[e.a], Q = at[e.b], mid = P.map((v, i) => (v + Q[i]) / 2), dist = Math.hypot(...P.map((v, i) => v - Q[i])), ml = Math.hypot(...mid) || 1;
    const C = mid.map((v, i) => v + (v / ml) * (0.04 + 0.16 * dist)), pts = Array.from({ length: SEG + 1 }, (_, i) => { const t = i / SEG; return P.map((v, m) => (1 - t) * (1 - t) * v + 2 * (1 - t) * t * C[m] + t * t * Q[m]); });
    eRange.push([ev.length / 10, 0]); ribbon(pts, e.kind === 'similar' ? 1 : 0); eRange.at(-1)[1] = ev.length / 10;
  });
  const eData = new Float32Array(ev), eBuf = buf(gl, eData, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW), eCount = eData.length / 10;

  // ---------- camera and interaction ----------
  let yaw = 0, pitch = 0.1, dist = far, cut = 0, focus = -1, selNode = -1, time = 0, glow = new Set(), spins = !matchMedia('(prefers-reduced-motion: reduce)').matches, touched = -Infinity, alive = true, tween = null, near = new Set();
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let W = 1, H = 1, mvp = new Float32Array(16), rot = new Float32Array(16);
  const resize = () => { const r = canvas.getBoundingClientRect(); W = Math.max(1, Math.round(r.width * dpr)); H = Math.max(1, Math.round(r.height * dpr)); if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } };
  const camera = () => { rot = mul(rotX(pitch), rotY(yaw)); mvp = mul(persp(0.72, W / H, 0.5, 12), mul(trans(0, 0.02, -dist), rot)); };
  const project = (p) => { const c = xform(mvp, p); return [(c[0] / c[3] * 0.5 + 0.5) * W / dpr, (1 - (c[1] / c[3] * 0.5 + 0.5)) * H / dpr]; };
  const faces = (i) => { const n = place[i].n, r = xform(rot, n), o = xform(rot, [0, 0, 0]); return nodes[i].region === 'hippocampus' ? !!cut : (r[2] - o[2]) > 0.02; };

  let active = performance.now(); const wake = () => { active = performance.now(); };
  if (rest) document.addEventListener('pointermove', wake, { passive: true });
  function setStates() {
    wake();
    for (let i = 0; i < nodes.length; i++) state[i] = selNode < 0 ? (glow.size && focus < 0 ? (glow.has(i) ? 1 : 2) : focus < 0 || REG_ID[nodes[i].region] === focus ? 0 : 2) : (i === selNode ? 1 : near.has(i) ? 0 : 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, ptState); gl.bufferSubData(gl.ARRAY_BUFFER, 0, state);
    // only the main connections show until a dot or a region is picked; then everything touching it appears, and the main ones fade behind
    edges.forEach((e, k) => { const lit = selNode >= 0 ? e.a === selNode || e.b === selNode : focus >= 0 ? REG_ID[nodes[e.a].region] === focus || REG_ID[nodes[e.b].region] === focus : glow.has(e.a) && glow.has(e.b);
      const s = lit ? 1 : e.main ? (selNode >= 0 || focus >= 0 || glow.size ? 2 : 0) : 3; for (let v = eRange[k][0]; v < eRange[k][1]; v++) eData[v * 10 + 9] = s; });
    gl.bindBuffer(gl.ARRAY_BUFFER, eBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, eData);
  }
  const api = {
    select(i) { selNode = i; near = new Set(i < 0 ? [] : [i, ...edges.filter((e) => e.a === i || e.b === i).map((e) => (e.a === i ? e.b : e.a))]); if (i >= 0) focus = -1; setStates(); },
    focus(key) { focus = key ? REG_ID[key] : -1; if (key) { selNode = -1; near = new Set(); turnTo(key); } setStates(); },
    clear() { selNode = -1; focus = -1; near = new Set(); setStates(); },
    light(ids) { glow = new Set(ids); selNode = -1; focus = -1; near = new Set(); setStates(); }, // several dots at once: what an answer came from. They stay lit until light([]), through picking and clearing
    cut(on) { cut = on ? 1 : 0; },
    reset() { touched = -Infinity; tween = { y: 0, p: 0.1, d: far, t: 0 }; api.clear(); },
    destroy() { alive = false; ro.disconnect(); document.removeEventListener('pointermove', wake); },
  };
  function turnTo(key) { // swing the brain so the region faces the viewer
    const c = (() => { const l = geo.anchors[key].filter((a) => a.p[2] > 0), m = [0, 0, 0]; l.forEach((a) => a.p.forEach((v, k) => { m[k] += v / (l.length || 1); })); return m; })();
    tween = { y: Math.atan2(c[0], c[2]), p: Math.max(-0.5, Math.min(0.6, Math.asin(Math.max(-1, Math.min(1, -c[1] / (Math.hypot(...c) || 1)))) * 0.9 + 0.08)), d: 3.0, t: 0 };
    if (key === 'hippocampus') api.cut(true);
  }

  let down = null; const pointers = new Map(); let pinch = 0;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); down = { t: performance.now(), moved: 0, px: e.clientX, py: e.clientY }; touched = performance.now(); tween = null; pointers.set(e.pointerId, [e.clientX, e.clientY]); });
  canvas.addEventListener('pointermove', (e) => {
    if (!down) return; pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2) { const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) dist = Math.min(5, Math.max(2.2, dist * (pinch / d))); pinch = d; down.moved = 99; return; }
    const dx = e.clientX - down.px, dy = e.clientY - down.py; down.px = e.clientX; down.py = e.clientY; down.moved += Math.abs(dx) + Math.abs(dy);
    yaw += dx * 0.008; pitch = Math.max(-1.2, Math.min(1.2, pitch + dy * 0.008));
  });
  canvas.addEventListener('pointerup', (e) => { touched = performance.now(); pointers.delete(e.pointerId); pinch = 0; if (!down || pointers.size) return; const d = down; down = null; if (d.moved < 8 && performance.now() - d.t < 500) tap(e.clientX, e.clientY); });
  canvas.addEventListener('pointercancel', () => { pointers.clear(); down = null; pinch = 0; });
  if (zoom) canvas.addEventListener('wheel', (e) => { e.preventDefault(); dist = Math.min(5, Math.max(2.2, dist * (1 + e.deltaY * 0.001))); touched = performance.now(); }, { passive: false });
  canvas.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') yaw -= 0.15; else if (e.key === 'ArrowRight') yaw += 0.15; else if (e.key === 'ArrowUp') pitch = Math.max(-1.2, pitch - 0.1); else if (e.key === 'ArrowDown') pitch = Math.min(1.2, pitch + 0.1); else return; e.preventDefault(); touched = performance.now(); });

  function tap(cx, cy) {
    const r = canvas.getBoundingClientRect(), x = cx - r.left, y = cy - r.top; let best = -1, bd = 26;
    for (let i = 0; i < nodes.length; i++) { if (!faces(i)) continue; const s = project(at[i]), d = Math.hypot(s[0] - x, s[1] - y); if (d < bd) { bd = d; best = i; } }
    if (best >= 0) return onNode(best);
    const hit = rayHit((x / r.width) * 2 - 1, 1 - (y / r.height) * 2); if (hit) return onRegion(hit); onClear();
  }
  function rayHit(nx, ny) { // the region of the nearest particle on the near side that the tap line passes through
    const t = Math.tan(0.36), asp = W / H, d = [nx * t * asp, ny * t, -1], l = Math.hypot(...d), dirv = d.map((v) => v / l), R = rot;
    const back = (v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[4] * v[0] + R[5] * v[1] + R[6] * v[2], R[8] * v[0] + R[9] * v[1] + R[10] * v[2]];
    const cam = back([0, -0.02, dist]), dm = back(dirv), P = geo.pos, N = geo.nrm; let best = -1, near = Infinity;
    for (let i = 0; i < geo.count; i++) {
      const g = geo.reg[i]; if (g > 5.5 || (cut && g < 4.5 && P[i * 3 + 2] > CUT)) continue;
      const x = P[i * 3] - cam[0], y = P[i * 3 + 1] - cam[1], z = P[i * 3 + 2] - cam[2], s = x * dm[0] + y * dm[1] + z * dm[2];
      if (s >= near || x * x + y * y + z * z - s * s > 0.0009 || N[i * 3] * dm[0] + N[i * 3 + 1] * dm[1] + N[i * 3 + 2] * dm[2] > 0) continue;
      near = s; best = g;
    }
    return best < 0 ? null : REGION_KEYS[best];
  }

  // ---------- drawing ----------
  const ro = new ResizeObserver(() => resize()); ro.observe(canvas); resize();
  gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0.957, 0.945, 0.918, 1);
  const attr = (p, name, b, size) => { const l = A(p, name); if (l < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0); };
  let last = performance.now();
  function frame(now) {
    if (!alive || !canvas.isConnected) { ro.disconnect(); document.removeEventListener('pointermove', wake); return; } requestAnimationFrame(frame);
    if (document.hidden || (rest && !tween && now - active > rest && canvas.width === Math.max(1, Math.round(canvas.clientWidth * dpr)))) { last = now; return; } const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt; resize();
    if (spins && !down && !tween && focus < 0 && selNode < 0 && now - touched > 1500) yaw += dt * 0.25; // turns by itself, and picks up again 1.5 s after you let go, after Reset view, or when nothing is picked
    if (tween) { tween.t = Math.min(1, tween.t + dt * 2.2); const k = tween.t * tween.t * (3 - 2 * tween.t), shortest = ((tween.y - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI; yaw += shortest * (tween.t < 1 ? 0.14 : 1); pitch += (tween.p - pitch) * 0.14 * (k + 0.2); dist += (tween.d - dist) * 0.14; if (tween.t >= 1 && Math.abs(shortest) < 0.01) tween = null; }
    const k = Math.min(1.2, Math.max(0.42, (W / dpr) / 700)); // particle and dot size follow the canvas width, so a phone does not turn the cloud into a blob
    camera(); gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.depthMask(false); // everything is added onto the dark screen: a cloud of light, nothing solid
    gl.useProgram(progCloud); gl.uniformMatrix4fv(uM.uMVP, false, mvp); gl.uniformMatrix4fv(uM.uRot, false, rot); gl.uniform1f(uM.uDpr, dpr); gl.uniform1f(uM.uK, k); gl.uniform1f(uM.uCut, cut); gl.uniform1f(uM.uFocus, focus); gl.uniform1f(uM.uTime, time); gl.uniform1f(uM.uDist, dist);
    attr(progCloud, 'aPos', cloud.pos, 3); attr(progCloud, 'aNrm', cloud.nrm, 3); attr(progCloud, 'aReg', cloud.reg, 1); attr(progCloud, 'aFold', cloud.fold, 1); gl.drawArrays(gl.POINTS, 0, geo.count);
    gl.useProgram(progEdge); gl.uniformMatrix4fv(uE.uMVP, false, mvp); gl.uniform2f(uE.uRes, W / dpr, H / dpr); gl.uniform1f(uE.uWidth, 1.2); gl.uniform1f(uE.uTime, time); gl.uniform1f(uE.uCut, cut);
    gl.bindBuffer(gl.ARRAY_BUFFER, eBuf); const set = (n, size, off) => { const l = A(progEdge, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 40, off); };
    set('aPos', 3, 0); set('aOther', 3, 12); set('aSide', 1, 24); set('aT', 1, 28); set('aKind', 1, 32); set('aState', 1, 36); gl.drawArrays(gl.TRIANGLES, 0, eCount);
    if (nodes.length) { gl.useProgram(progPt); gl.uniformMatrix4fv(uP.uMVP, false, mvp); gl.uniform1f(uP.uDpr, dpr); gl.uniform1f(uP.uK, k); gl.uniform1f(uP.uTime, time); gl.uniform1f(uP.uCut, cut); gl.uniform1f(uP.uDist, dist); attr(progPt, 'aPos', ptPos, 3); attr(progPt, 'aCol', ptC, 3); attr(progPt, 'aSize', ptS, 1); attr(progPt, 'aState', ptState, 1); gl.drawArrays(gl.POINTS, 0, nodes.length); }
  }
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); alive = false; });
  requestAnimationFrame(frame);
  return api;
}
