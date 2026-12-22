// Drones riding the wind. Each one only knows the air around it, so the patterns are nobody's plan.
// Move your cursor over them and they swerve out of the way.
(() => {
  const cv = document.getElementById('sky');
  if (!cv) return;
  document.documentElement.classList.add('js');
  const ctx = cv.getContext('2d');
  // the swarm gets its own full-screen canvas, so it can fly in from the edges of the whole window
  const sw = document.createElement('canvas'); sw.id = 'swarm'; sw.setAttribute('aria-hidden', 'true'); document.body.append(sw);
  const sctx = sw.getContext('2d');
  let VW = 0, VH = 0, ox = 0, oy = 0;
  const syncRect = () => { const r = cv.getBoundingClientRect(); ox = r.left; oy = r.top; };
  const edgePoint = () => { const m = 60, k = Math.floor(rnd(0, 4)); return k === 0 ? [rnd(-m, VW + m), -m] : k === 1 ? [rnd(-m, VW + m), VH + m] : k === 2 ? [-m, rnd(-m, VH + m)] : [VW + m, rnd(-m, VH + m)]; };
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const small = innerWidth < 720, N = small ? 26 : 52, TRAIL = small ? 26 : 34;
  // the words on the page: drones swerve around them
  const keepOut = [...document.querySelectorAll('header, .copy, footer')];
  let boxes = [];
  const syncBoxes = () => { boxes = keepOut.map((e) => e.getBoundingClientRect()).filter((r) => r.width); };
  let SPEED_REF = 40, W = 0, H = 0, dpr = 1, mouse = null, raf = 0, last = 0, S = 1, clock = 0, drones = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const LINES = ['alea iacta est'], CREDIT = '— Julius Caesar', CYCLE = 24, IN = 4, FLY = 2.6, HOLD = 5, OUT = 2.2;
  const cap = null;
  let targets = [], micro = [], cycleNo = -1, ta = 0, textPos = [];
  const ease = (t) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);

  // sample the quote's letter shapes into a few hundred points
  function buildTargets() {
    const off = document.createElement('canvas'); off.width = Math.max(1, Math.round(W)); off.height = Math.max(1, Math.round(H));
    const o = off.getContext('2d'), fam = '"Inter Tight","Helvetica Neue",Helvetica,Arial,sans-serif';
    o.font = `500 100px ${fam}`;
    const fs = Math.min(100 * (W * .6) / Math.max(1, o.measureText(LINES[0]).width), H * .08);
    // the quote, with its author a little smaller underneath
    textPos = [
      { t: LINES[0], x: off.width / 2, y: off.height / 2 - fs * .4, size: fs },
      { t: CREDIT, x: off.width / 2, y: off.height / 2 + fs * .75, size: fs * .46 },
    ];
    o.textAlign = 'center'; o.textBaseline = 'middle'; o.fillStyle = '#000';
    for (const p of textPos) {
      p.font = `500 ${p.size}px ${fam}`; p.spacing = p.size * .02;
      o.font = p.font; if ('letterSpacing' in o) o.letterSpacing = `${p.spacing}px`;
      o.fillText(p.t, p.x, p.y);
    }
    const data = o.getImageData(0, 0, off.width, off.height).data;
    let step = 2, pts;
    for (;;) {
      pts = [];
      for (let y = 0; y < off.height; y += step) for (let x = 0; x < off.width; x += step) if (data[(y * off.width + x) * 4 + 3] > 140) pts.push([x, y]);
      if (pts.length <= 900 || step > 12) break;
      step++;
    }
    targets = pts;
  }
  function initMicro() {
    micro = targets.map(([tx, ty]) => { const [sx, sy] = edgePoint(); const a = rnd(0, 6.283); return { tx, ty, sx, sy, dx: Math.cos(a), dy: Math.sin(a), delay: rnd(0, .8), ph: rnd(0, 6.28), x: sx, y: sy, a: 0, al: 0 }; });
  }
  function updateMicro(c) {
    if (!micro.length) { ta = 0; return; }
    ta = ease((c - (IN + FLY - .5)) / .9) * (1 - ease((c - (IN + FLY + HOLD)) / .8));
    const far = Math.max(VW, VH);
    for (const m of micro) {
      const tx = m.tx + ox, ty = m.ty + oy;
      let e, al = 1, px = m.x, py = m.y;
      if (c < IN + FLY) { e = ease((c - IN - m.delay * .6) / (FLY - .6)); m.x = m.sx + (tx - m.sx) * e; m.y = m.sy + (ty - m.sy) * e; al = Math.min(1, Math.max(0, (c - IN) / .5)); }
      else if (c < IN + FLY + HOLD) { m.x = tx + Math.sin(clock * 1.7 + m.ph) * .7; m.y = ty + Math.cos(clock * 1.3 + m.ph) * .7; }
      else { e = ease((c - IN - FLY - HOLD - m.delay * .4) / (OUT - .4)); m.x = tx + m.dx * far * e; m.y = ty + m.dy * far * e; al = 1 - Math.min(1, Math.max(0, (e - .55) * 2.2)); }
      const vx = m.x - px, vy = m.y - py;
      m.a = (Math.abs(vx) + Math.abs(vy) > .15) ? Math.atan2(vy, vx) : -Math.PI / 2; m.al = al;
    }
  }
  function drawMicro() {
    sctx.clearRect(0, 0, VW, VH);
    if (ta > .01) { // soft veil over the wandering drones, so the letters read cleanly
      
    }
    const r = 1.9 * S;
    sctx.fillStyle = '#1a1916';
    for (const m of micro) {
      if (m.al <= .02) continue;
      sctx.globalAlpha = m.al * (1 - .72 * ta);
      sctx.beginPath(); sctx.arc(m.x, m.y, r * .62, 0, 6.283); sctx.fill();
    }
    sctx.globalAlpha = 1;
    if (ta > .01) { // the crisp letterforms resolve out of the swarm
      sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
      sctx.fillStyle = `rgba(26,25,22,${ta * .06})`;
      for (const p of textPos) {
        sctx.font = p.font; if ('letterSpacing' in sctx) sctx.letterSpacing = `${p.spacing}px`;
        sctx.fillText(p.t, ox + p.x, oy + p.y);
      }
    }
  }

  const fontsReady = (document.fonts && document.fonts.load) ? document.fonts.load('500 40px "Inter Tight"').catch(() => {}) : Promise.resolve();
  const spawn = (d, anywhere) => {
    d.x = rnd(0, W); d.y = rnd(0, H); d.t = []; d.life = 0; d.a = 0; d.vx = 0; d.vy = 0; d.ph = rnd(0, 6.283);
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
    // phone browsers fire resize as the address bar slides in and out; that must not restart the animation
    if (!first && Math.abs(r.width - W) < 1 && Math.abs(r.height - H) < 1 && innerWidth === VW) {
      if (innerHeight !== VH) { VH = innerHeight; sw.height = VH * dpr; sctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
      syncRect(); return;
    }
    W = r.width; H = r.height; S = Math.min(1.15, Math.min(W, H) / 480);
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first) drones = Array.from({ length: N }, () => spawn({}, true));
    VW = innerWidth; VH = innerHeight; sw.width = VW * dpr; sw.height = VH * dpr; sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    syncRect();
    fontsReady.then(layout);
  }
  function layout() {
    buildTargets();
    if (!still) { cycleNo = -1; micro = []; }
    if (still) { ta = 1; initMicro(); micro.forEach((m) => { m.x = m.tx + ox; m.y = m.ty + oy; m.a = -Math.PI / 2; m.al = 1; }); draw(); drawMicro(); }
  }

  function step(dt) {
    clock += dt; syncRect(); syncBoxes();
    if (!still) {
      const c = clock % CYCLE, n = Math.floor(clock / CYCLE);
      if (c >= IN && cycleNo !== n) { cycleNo = n; initMicro(); }
      if (c < IN) { if (micro.length) micro = []; } else updateMicro(c);
      if (cap) cap.classList.toggle('on', c > IN + FLY - 1 && c < IN + FLY + HOLD + 1);
    }
    const SPEED = 40 * S; SPEED_REF = SPEED;
    for (const d of drones) {
      const [wx, wy] = wind(d.x, d.y), m = Math.hypot(wx, wy) || 1, k = Math.min(1.5, Math.max(.55, m / 1.8));
      let vx = wx / m * SPEED * k, vy = wy / m * SPEED * k;
      if (mouse) {
        const dx = d.x - mouse.x, dy = d.y - mouse.y, dist = Math.hypot(dx, dy), R = 120 * S;
        if (dist < R && dist > 1e-3) { const p = 1 - dist / R; vx += dx / dist * p * SPEED * 3.2; vy += dy / dist * p * SPEED * 3.2; }
      }
      for (const b of boxes) { // keep clear of the text
        const pad = 44, l = d.x - (b.left - pad), r = b.right + pad - d.x, t = d.y - (b.top - pad), u = b.bottom + pad - d.y;
        if (l > 0 && r > 0 && t > 0 && u > 0) {
          const m = Math.min(l, r, t, u), P = SPEED * 2.6;
          if (m === l) vx -= P; else if (m === r) vx += P; else if (m === t) vy -= P; else vy += P;
        }
      }
      // turn smoothly toward the desired heading
      const ta = Math.atan2(vy, vx); let da = ta - d.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      d.a += da * Math.min(1, dt * 3);
      const sp = Math.hypot(vx, vy) * (.45 + .55 * (.5 + .5 * Math.sin(clock * .7 + d.ph))); // drift, then hover, then drift
      d.vx = Math.cos(d.a) * sp; d.vy = Math.sin(d.a) * sp;
      d.x += d.vx * dt; d.y += d.vy * dt;
      d.t.push(d.x, d.y); if (d.t.length > TRAIL * 2) d.t.splice(0, 2);
      d.life += dt;
      if (d.x < -20 || d.x > W + 20 || d.y < -20 || d.y > H + 20 || d.life > 40) spawn(d);
    }
  }

  const edge = (x, y) => Math.max(0, Math.min(1, Math.min(x, W - x, y, H - y) / (46 * S)));

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const r = 8 * S;
    for (const d of drones) {
      const fadeIn = Math.min(1, d.life / 1.2), e = edge(d.x, d.y) * fadeIn;
      if (e <= .02) continue;
      // a faint dotted breadcrumb of where it has been
      const n = d.t.length / 2;
      ctx.fillStyle = '#1a1916';
      for (let k = n - 4; k >= 0; k -= 4) {
        ctx.globalAlpha = (k / n) * .35 * e;
        ctx.beginPath(); ctx.arc(d.t[k * 2], d.t[k * 2 + 1], .9, 0, 6.283); ctx.fill();
      }
      // a top-down quadcopter: an X frame with a rotor at each tip, leaning slightly into its motion
      const lean = Math.max(-.35, Math.min(.35, d.vx / SPEED_REF * .3));
      ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(Math.PI / 4 + lean);
      ctx.globalAlpha = e; ctx.strokeStyle = '#1a1916'; ctx.lineWidth = 1.5; ctx.fillStyle = '#f4f1ea';
      ctx.beginPath(); ctx.moveTo(-r, 0); ctx.lineTo(r, 0); ctx.moveTo(0, -r); ctx.lineTo(0, r); ctx.stroke();
      for (const [px, py] of [[r, 0], [-r, 0], [0, r], [0, -r]]) { ctx.beginPath(); ctx.arc(px, py, r * .3, 0, 6.283); ctx.fill(); ctx.lineWidth = 1; ctx.stroke(); ctx.lineWidth = 1.5; }
      ctx.beginPath(); ctx.rect(-r * .2, -r * .2, r * .4, r * .4); ctx.fillStyle = '#1a1916'; ctx.fill();
      ctx.restore(); ctx.globalAlpha = 1;
    }
  }

  function frame(t) {
    const dt = Math.min(.04, (t - last) / 1000 || 0); last = t;
    step(dt); draw(); drawMicro();
    raf = requestAnimationFrame(frame);
  }

  addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; const r = cv.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  document.documentElement.addEventListener('pointerleave', () => { mouse = null; });
  addEventListener('resize', resize);
  resize();
  if (still) { for (let i = 0; i < 160; i++) step(.03); draw(); drawMicro(); return; }
  for (let i = 0; i < 320; i++) step(.03); // start mid-flight, trails already drawn
  clock = 0; cycleNo = -1;
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);
})();
