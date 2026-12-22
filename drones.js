// Drones riding the wind. Each one only knows the air around it, so the patterns are nobody's plan.
// Move your cursor over them and they swerve out of the way.
(() => {
  const cv = document.getElementById('sky');
  if (!cv) return;
  document.documentElement.classList.add('js');
  const ctx = cv.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const N = 70, TRAIL = 90;
  let W = 0, H = 0, dpr = 1, mouse = null, raf = 0, last = 0, S = 1, clock = 0, drones = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const LINES = ['कर्मण्येवा', 'धिकारस्ते'], CYCLE = 24, IN = 4, FLY = 2.6, HOLD = 5, OUT = 2.2;
  const cap = document.getElementById('quote');
  let targets = [], micro = [], cycleNo = -1;
  const ease = (t) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);

  // sample the quote's letter shapes into a few hundred points
  function buildTargets() {
    const off = document.createElement('canvas'); off.width = Math.max(1, Math.round(W)); off.height = Math.max(1, Math.round(H));
    const o = off.getContext('2d'), fam = '"Noto Sans Devanagari","Kohinoor Devanagari","Devanagari Sangam MN","Nirmala UI",sans-serif';
    o.font = `600 100px ${fam}`;
    const widest = Math.max(...LINES.map((l) => o.measureText(l).width));
    const fs = Math.min(100 * (W * .8) / Math.max(1, widest), H * .3);
    o.font = `600 ${fs}px ${fam}`; o.textAlign = 'center'; o.textBaseline = 'middle'; o.fillStyle = '#000';
    LINES.forEach((l, i) => o.fillText(l, off.width / 2, off.height / 2 + (i - .5) * fs * 1.3));
    const data = o.getImageData(0, 0, off.width, off.height).data;
    let step = 3, pts;
    for (;;) {
      pts = [];
      for (let y = 0; y < off.height; y += step) for (let x = 0; x < off.width; x += step) if (data[(y * off.width + x) * 4 + 3] > 140) pts.push([x, y]);
      if (pts.length <= 900 || step > 12) break;
      step++;
    }
    targets = pts;
  }
  function initMicro() {
    micro = targets.map(([tx, ty]) => ({ tx, ty, sx: rnd(-.1, 1.1) * W, sy: rnd(-.1, 1.1) * H, dx: rnd(-1, 1), dy: rnd(-1, 1), delay: rnd(0, .8), ph: rnd(0, 6.28), x: 0, y: 0, a: 0, al: 0 }));
  }
  function updateMicro(c) {
    if (!micro.length) return;
    for (const m of micro) {
      let e, al = 1, px = m.x, py = m.y;
      if (c < IN + FLY) { e = ease((c - IN - m.delay * .6) / (FLY - .6)); m.x = m.sx + (m.tx - m.sx) * e; m.y = m.sy + (m.ty - m.sy) * e; al = Math.min(1, Math.max(0, (c - IN) / .8)); }
      else if (c < IN + FLY + HOLD) { m.x = m.tx + Math.sin(clock * 1.7 + m.ph) * .7; m.y = m.ty + Math.cos(clock * 1.3 + m.ph) * .7; }
      else { e = ease((c - IN - FLY - HOLD - m.delay * .4) / (OUT - .4)); m.x = m.tx + m.dx * 140 * S * e; m.y = m.ty + m.dy * 140 * S * e; al = 1 - Math.min(1, e); }
      const vx = m.x - px, vy = m.y - py;
      m.a = (Math.abs(vx) + Math.abs(vy) > .15) ? Math.atan2(vy, vx) : -Math.PI / 2; m.al = al;
    }
  }
  function drawMicro() {
    const r = 2.2 * S;
    ctx.fillStyle = '#1a1916';
    for (const m of micro) {
      if (m.al <= .02) continue;
      ctx.globalAlpha = m.al * .92;
      ctx.beginPath();
      ctx.moveTo(m.x + Math.cos(m.a) * r * 1.6, m.y + Math.sin(m.a) * r * 1.6);
      ctx.lineTo(m.x + Math.cos(m.a + 2.5) * r, m.y + Math.sin(m.a + 2.5) * r);
      ctx.lineTo(m.x + Math.cos(m.a - 2.5) * r, m.y + Math.sin(m.a - 2.5) * r);
      ctx.closePath(); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  const spawn = (d, anywhere) => {
    d.x = rnd(0, W); d.y = rnd(0, H); d.t = []; d.life = 0; d.a = 0;
    if (!anywhere) { d.life = 0; }
    return d;
  };
  // a divergence-free "wind" (curl of a stream function), so drones swirl without bunching up
  const wind = (x, y) => {
    const u = x / W * 6.283, v = y / H * 6.283, t = clock;
    const p1 = t * .11, p2 = t * .08, p3 = t * .06;
    // psi = sin(a u + p1) sin(b v + p2) + .6 sin(c u - d v + p3)
    const sa = Math.sin(1.5 * u + p1), ca = Math.cos(1.5 * u + p1), sb = Math.sin(1.9 * v + p2), cb = Math.cos(1.9 * v + p2), sc = Math.cos(2.2 * u - 1.4 * v + p3);
    const dpsidx = 1.5 * ca * sb + .6 * 2.2 * sc, dpsidy = 1.9 * sa * cb - .6 * 1.4 * sc;
    return [dpsidy, -dpsidx];
  };

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const r = cv.getBoundingClientRect();
    const first = !W;
    W = r.width; H = r.height; S = Math.min(W, H) / 480;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first) drones = Array.from({ length: N }, () => spawn({}, true));
    buildTargets();
    if (!still) { cycleNo = -1; micro = []; }
    if (still) { initMicro(); micro.forEach((m) => { m.x = m.tx; m.y = m.ty; m.a = -Math.PI / 2; m.al = 1; }); draw(); drawMicro(); }
  }

  function step(dt) {
    clock += dt;
    if (!still) {
      const c = clock % CYCLE, n = Math.floor(clock / CYCLE);
      if (c >= IN && cycleNo !== n) { cycleNo = n; initMicro(); }
      if (c < IN) { if (micro.length) micro = []; } else updateMicro(c);
      if (cap) cap.classList.toggle('on', c > IN + FLY - 1 && c < IN + FLY + HOLD + 1);
    }
    const SPEED = 62 * S;
    for (const d of drones) {
      const [wx, wy] = wind(d.x, d.y), m = Math.hypot(wx, wy) || 1, k = Math.min(1.5, Math.max(.55, m / 1.8));
      let vx = wx / m * SPEED * k, vy = wy / m * SPEED * k;
      if (mouse) {
        const dx = d.x - mouse.x, dy = d.y - mouse.y, dist = Math.hypot(dx, dy), R = 120 * S;
        if (dist < R && dist > 1e-3) { const p = 1 - dist / R; vx += dx / dist * p * SPEED * 3.2; vy += dy / dist * p * SPEED * 3.2; }
      }
      // turn smoothly toward the desired heading
      const ta = Math.atan2(vy, vx); let da = ta - d.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      d.a += da * Math.min(1, dt * 3);
      const sp = Math.hypot(vx, vy);
      d.x += Math.cos(d.a) * sp * dt; d.y += Math.sin(d.a) * sp * dt;
      d.t.push(d.x, d.y); if (d.t.length > TRAIL * 2) d.t.splice(0, 2);
      d.life += dt;
      if (d.x < -20 || d.x > W + 20 || d.y < -20 || d.y > H + 20 || d.life > 40) spawn(d);
    }
  }

  const edge = (x, y) => Math.max(0, Math.min(1, Math.min(x, W - x, y, H - y) / (46 * S)));

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const d of drones) {
      const fadeIn = Math.min(1, d.life / 1.2), n = d.t.length / 2;
      for (let k = 1; k < n; k++) {
        const x0 = d.t[(k - 1) * 2], y0 = d.t[(k - 1) * 2 + 1], x1 = d.t[k * 2], y1 = d.t[k * 2 + 1];
        const al = (k / n) * .6 * edge(x1, y1) * fadeIn;
        ctx.strokeStyle = `rgba(26,25,22,${al})`; ctx.lineWidth = .9;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      const e = edge(d.x, d.y) * fadeIn;
      if (e <= .02) continue;
      const r = 5.5 * S;
      ctx.beginPath();
      ctx.moveTo(d.x + Math.cos(d.a) * r * 1.6, d.y + Math.sin(d.a) * r * 1.6);
      ctx.lineTo(d.x + Math.cos(d.a + 2.5) * r, d.y + Math.sin(d.a + 2.5) * r);
      ctx.lineTo(d.x + Math.cos(d.a - 2.5) * r, d.y + Math.sin(d.a - 2.5) * r);
      ctx.closePath();
      ctx.globalAlpha = e; ctx.fillStyle = '#f4f1ea'; ctx.fill();
      ctx.strokeStyle = '#1a1916'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function frame(t) {
    const dt = Math.min(.04, (t - last) / 1000 || 0); last = t;
    step(dt); draw(); drawMicro();
    raf = requestAnimationFrame(frame);
  }

  cv.addEventListener('pointermove', (e) => { const r = cv.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  cv.addEventListener('pointerleave', () => { mouse = null; });
  addEventListener('resize', resize);
  resize();
  if (still) { for (let i = 0; i < 160; i++) step(.03); draw(); drawMicro(); return; }
  for (let i = 0; i < 320; i++) step(.03); // start mid-flight, trails already drawn
  clock = 0; cycleNo = -1;
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);
})();
