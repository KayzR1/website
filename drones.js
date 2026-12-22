// A sensor network riding the wind. Each node only knows the ones in range, so the patterns are nobody's plan.
// Your cursor is a node too. Click (or tap) to send a message that hops across the network.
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
  const small = innerWidth < 720, N = small ? 44 : 105, TRAIL = 2;
  // the words on the page: drones swerve around them
  const keepOut = [...document.querySelectorAll('header, .copy, footer')];
  let boxes = [];
  const syncBoxes = () => { boxes = keepOut.map((e) => e.getBoundingClientRect()).filter((r) => r.width); };
  let SPEED_REF = 40, W = 0, H = 0, dpr = 1, mouse = null, raf = 0, last = 0, S = 1, clock = 0, drones = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const LINES = ['alea iacta est'], CREDIT = '— Julius Caesar', CYCLE = 24, IN = 4, FLY = 2.6, HOLD = 5, OUT = 2.2;
  const cap = null;
  let tstep = 2, targets = [], micro = [], cycleNo = -1, ta = 0, textPos = [];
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
      if (pts.length <= (small ? 1000 : 1500) || step > 12) break;
      step++;
    }
    targets = pts; tstep = step;
  }
  function initMicro() {
    micro = targets.map(([tx, ty]) => { const [sx, sy] = edgePoint(); const a = rnd(0, 6.283); return { tx: tx + rnd(-.22, .22) * tstep, ty: ty + rnd(-.22, .22) * tstep, sx, sy, dx: Math.cos(a), dy: Math.sin(a), delay: rnd(0, .8), ph: rnd(0, 6.28), x: sx, y: sy, a: 0, al: 0 }; });
  }
  function updateMicro(c) {
    if (!micro.length) { ta = 0; return; }
    ta = ease((c - (IN + FLY - .5)) / .9) * (1 - ease((c - (IN + FLY + HOLD)) / .8));
    const far = Math.max(VW, VH);
    for (const m of micro) {
      const tx = m.tx + ox, ty = m.ty + oy;
      let e, al = 1, px = m.x, py = m.y;
      // every dot floats on its own slow loop the whole time, so arriving never looks like a snap into a grid
      const fx = Math.sin(clock * 1.1 + m.ph) * .85 + Math.sin(clock * .53 + m.ph * 2.1) * .45, fy = Math.cos(clock * .9 + m.ph) * .85 + Math.cos(clock * .61 + m.ph * 1.7) * .45;
      if (c < IN + FLY) { e = ease((c - IN - m.delay * .6) / (FLY - .6)); m.x = m.sx + (tx + fx - m.sx) * e; m.y = m.sy + (ty + fy - m.sy) * e; al = Math.min(1, Math.max(0, (c - IN) / .5)); }
      else if (c < IN + FLY + HOLD) { m.x = tx + fx; m.y = ty + fy; }
      else { e = ease((c - IN - FLY - HOLD - m.delay * .4) / (OUT - .4)); m.x = tx + fx + m.dx * far * e; m.y = ty + fy + m.dy * far * e; al = 1 - Math.min(1, Math.max(0, (e - .55) * 2.2)); }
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
      sctx.globalAlpha = m.al * (1 - .45 * ta);
      sctx.beginPath(); sctx.arc(m.x, m.y, r * .62, 0, 6.283); sctx.fill();
    }
    sctx.globalAlpha = 1;
  }

  const fontsReady = (document.fonts && document.fonts.load) ? document.fonts.load('500 40px "Inter Tight"').catch(() => {}) : Promise.resolve();
  const spawn = (d, anywhere) => {
    d.x = rnd(0, W); d.y = rnd(0, H); d.t = []; d.life = 0; d.a = 0; d.vx = 0; d.vy = 0; d.ph = rnd(0, 6.283); d.ping = -rnd(0, 45);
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

  // click (or tap) to broadcast: the message hops from node to node, only along links that exist
  const HOP = .22, ACCENT = '47,95,208';
  let msgId = 0, edges = [], clicks = [];
  function broadcast(x, y) {
    if (!drones.length) return;
    msgId++; edges = edges.filter((e) => clock - e.t0 < HOP + 1.4); clicks.push({ x, y, t0: clock });
    const src = { x, y }, R = 115 * S;
    let near = drones.filter((n) => Math.hypot(n.x - x, n.y - y) < R * 1.3);
    if (!near.length) { let best = null, bd = 1e9; for (const n of drones) { const q = Math.hypot(n.x - x, n.y - y); if (q < bd) { bd = q; best = n; } } near = [best]; }
    src.rx = clock;
    for (const n of near) send(src, n);
  }
  const onScreen = (n) => n.x > 0 && n.x < W && n.y > 0 && n.y < H;
  function send(from, to) { if (!onScreen(to)) return; to.msg = msgId; to.rx = clock + HOP; to.fw = false; edges.push({ a: from, b: to, t0: clock }); }
  function relay() {
    const R2 = (150 * S) ** 2; // messages hop a little farther than the faint links
    clicks = clicks.filter((c) => clock - c.t0 < 1);
    for (const n of drones) {
      if (n.msg !== msgId || n.fw || clock < n.rx + .06) continue;
      n.fw = true;
      for (const m of drones) if (m.msg !== msgId) { const dx = m.x - n.x, dy = m.y - n.y; if (dx * dx + dy * dy < R2) send(n, m); }
    }
    edges = edges.filter((e) => clock - e.t0 < HOP + 1.4);
  }

  function step(dt) {
    clock += dt; syncRect(); syncBoxes(); relay();
    if (!still) {
      const c = clock % CYCLE, n = Math.floor(clock / CYCLE);
      if (c >= IN && cycleNo !== n) { cycleNo = n; initMicro(); }
      if (c < IN) { if (micro.length) micro = []; } else updateMicro(c);
      if (cap) cap.classList.toggle('on', c > IN + FLY - 1 && c < IN + FLY + HOLD + 1);
    }
    const SPEED = 42 * S;
    // personal space: drones nudge away from close neighbours so the flock never bunches
    const SEP = 42 * S;
    for (const d of drones) { d.sx = 0; d.sy = 0; }
    for (let i = 0; i < drones.length; i++) for (let j = i + 1; j < drones.length; j++) {
      const a = drones[i], b = drones[j], dx = a.x - b.x, dy = a.y - b.y, q = dx * dx + dy * dy;
      if (q < SEP * SEP && q > 1e-4) { const dist = Math.sqrt(q), p = 1 - dist / SEP, f = p * p; a.sx += dx / dist * f; a.sy += dy / dist * f; b.sx -= dx / dist * f; b.sy -= dy / dist * f; }
    }
    for (const d of drones) {
      const [wx, wy] = wind(d.x, d.y), m = Math.hypot(wx, wy) || 1, k = Math.min(1.5, Math.max(.55, m / 1.8));
      let vx = wx / m * SPEED * k, vy = wy / m * SPEED * k;
      vx += d.sx * SPEED * 1.2; vy += d.sy * SPEED * 1.2;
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
      const sp = Math.hypot(vx, vy)
      d.vx = Math.cos(d.a) * sp; d.vy = Math.sin(d.a) * sp;
      d.x += d.vx * dt; d.y += d.vy * dt;
      d.t.push(d.x, d.y); if (d.t.length > TRAIL * 2) d.t.splice(0, 2);
      d.life += dt; d.ping += dt; if (d.ping > 1.8) d.ping = -rnd(25, 55);
      const M = 36; // leave one side of the screen, come back in on the other, like the wind is a loop
      if (d.x < -M) { d.x += W + 2 * M; d.t = []; } else if (d.x > W + M) { d.x -= W + 2 * M; d.t = []; }
      if (d.y < -M) { d.y += H + 2 * M; d.t = []; } else if (d.y > H + M) { d.y -= H + 2 * M; d.t = []; }
    }
  }

  const edge = (x, y) => Math.max(0, Math.min(1, Math.min(x, W - x, y, H - y) / (46 * S)));

  // a sensor network: each node only sees the ones in range, and a faint link shows who can see whom
  function draw() {
    ctx.clearRect(0, 0, W, H);
    const R = 115 * S, R2 = R * R, dim = 1 - .6 * ta; // the network steps back while the quote is up
    ctx.lineWidth = .8; ctx.strokeStyle = '#1a1916';
    const inBox = (x, y) => boxes.some((b) => x > b.left - 8 && x < b.right + 8 && y > b.top - 8 && y < b.bottom + 8);
    for (let i = 0; i < drones.length; i++) for (let j = i + 1; j < drones.length; j++) {
      const a = drones[i], c = drones[j], dx = a.x - c.x, dy = a.y - c.y, q = dx * dx + dy * dy;
      if (q > R2) continue;
      if (inBox((a.x + c.x) / 2, (a.y + c.y) / 2)) continue;
      const p = 1 - Math.sqrt(q) / R;
      ctx.globalAlpha = p * p * .5 * dim;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
    }
    for (const n of drones) {
      // now and then a node pings, and its sensor range shows as a ring
      if (n.ping > 0 && n.ping < 1.8) {
        const e = n.ping / 1.8;
        ctx.globalAlpha = (1 - e) * .28 * dim; ctx.lineWidth = .8;
        ctx.beginPath(); ctx.arc(n.x, n.y, R * (.15 + .85 * e), 0, 6.283); ctx.stroke();
      }
      ctx.globalAlpha = .85 * (1 - .4 * ta); ctx.fillStyle = '#1a1916';
      ctx.beginPath(); ctx.arc(n.x, n.y, 2.3 * S, 0, 6.283); ctx.fill();
    }
    // your cursor is a node too: it links to whatever is in range
    if (mouse) {
      ctx.strokeStyle = '#1a1916'; ctx.lineWidth = .8;
      for (const n of drones) {
        const q = Math.hypot(n.x - mouse.x, n.y - mouse.y);
        if (q > R * 1.6) continue;
        const p = 1 - q / (R * 1.6); ctx.globalAlpha = p * .7 * dim;
        ctx.beginPath(); ctx.moveTo(mouse.x, mouse.y); ctx.lineTo(n.x, n.y); ctx.stroke();
      }
      ctx.globalAlpha = .9; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 4 * S, 0, 6.283); ctx.stroke();
    }
    for (const c of clicks) { // a ripple where you clicked, so it always responds
      const k = (clock - c.t0), f = 1 - k;
      ctx.strokeStyle = `rgba(${ACCENT},${f * .8})`; ctx.lineWidth = 1.4; ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(c.x, c.y, 6 + k * 46 * S, 0, 6.283); ctx.stroke();
    }
    // a broadcast in flight: each hop draws itself along the link, and receivers light up
    ctx.lineWidth = 1.3;
    for (const e of edges) {
      const age = clock - e.t0, k = Math.min(1, age / HOP), fade = 1 - Math.max(0, age - HOP) / 1.4;
      if (fade <= 0 || Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) > 150 * S * 1.4) continue; // a node that wrapped around the screen drops its link
      ctx.strokeStyle = `rgba(${ACCENT},${fade * .85})`; ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.a.x + (e.b.x - e.a.x) * k, e.a.y + (e.b.y - e.a.y) * k); ctx.stroke();
    }
    for (const n of drones) {
      if (n.rx === undefined) continue;
      const age = clock - n.rx; if (age < 0 || age > 1.6) continue;
      const f = 1 - age / 1.6;
      ctx.globalAlpha = f; ctx.fillStyle = `rgb(${ACCENT})`;
      ctx.beginPath(); ctx.arc(n.x, n.y, 2.3 * S * (1 + 1.1 * f), 0, 6.283); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    const dt = Math.min(.04, (t - last) / 1000 || 0); last = t;
    step(dt); draw(); drawMicro();
    raf = requestAnimationFrame(frame);
  }

  addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; const r = cv.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  document.documentElement.addEventListener('pointerleave', () => { mouse = null; });
  addEventListener('pointerdown', (e) => {
    if (still || e.button > 0 || e.target.closest('a, button, input, textarea')) return;
    const r = cv.getBoundingClientRect(); broadcast(e.clientX - r.left, e.clientY - r.top);
  });
  addEventListener('resize', resize);
  resize();
  if (still) { for (let i = 0; i < 160; i++) step(.03); draw(); drawMicro(); return; }
  for (let i = 0; i < 320; i++) step(.03); // start mid-flight, trails already drawn
  clock = 0; cycleNo = -1;
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);
})();
