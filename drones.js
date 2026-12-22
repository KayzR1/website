// Decentralized drones: each one only reacts to neighbours it can "sense" (with noise),
// flies to its own goal, and picks a new goal on arrival. Nobody is in charge.
(() => {
  const cv = document.getElementById('sky');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const N = 22, SENSE = 0.17, SEP = 0.075, SPEED = 0.07; // in canvas-width units
  const stat = document.getElementById('stat');
  const pairs = new Set(); let conflicts = 0, shown = 0;
  let W = 0, H = 0, dpr = 1, mouse = null, raf = 0, last = 0;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const HUB = { x: .5, y: .5, r: .27 }; // the crest in the middle is an obstacle
  const goal = () => { for (;;) { const g = { x: rnd(.06, .94), y: rnd(.06, .94) }; if (Math.hypot(g.x - HUB.x, g.y - HUB.y) > HUB.r + .06) return g; } };
  const drones = Array.from({ length: N }, (_, i) => {
    const a = rnd(0, 6.283);
    return { x: rnd(.06, .94), y: rnd(.04, .2) + (i % 2) * .72, vx: Math.cos(a) * SPEED, vy: Math.sin(a) * SPEED, g: goal(), trail: [], hero: i === 0 };
  });

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const r = cv.getBoundingClientRect();
    W = r.width; H = r.height;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (still) draw();
  }

  function step(dt) {
    for (const d of drones) {
      let ax = 0, ay = 0;
      const gx = d.g.x - d.x, gy = d.g.y - d.y, gd = Math.hypot(gx, gy) || 1;
      if (gd < .03) d.g = goal();
      ax += gx / gd * SPEED; ay += gy / gd * SPEED;
      for (const o of drones) {
        if (o === d) continue;
        // noisy observation of the other drone's position
        const dx = o.x + rnd(-.008, .008) - d.x, dy = o.y + rnd(-.008, .008) - d.y, dist = Math.hypot(dx, dy);
        if (dist < SENSE && dist > 1e-4) {
          // slow down for anything ahead, push sideways-and-away from close traffic
          const push = Math.max(0, (SEP * 2 - dist) / (SEP * 2));
          ax -= dx / dist * push * SPEED * 6; ay -= dy / dist * push * SPEED * 6;
          ax += -dy / dist * push * SPEED * 2; ay += dx / dist * push * SPEED * 2;
        }
      }
      { const dx = d.x - HUB.x, dy = d.y - HUB.y, dist = Math.hypot(dx, dy) || 1e-4;
        if (dist < HUB.r + .05) { const p = (HUB.r + .05 - dist) / .05; ax += dx / dist * Math.min(p, 1.5) * SPEED * 6 - dy / dist * SPEED * 2; ay += dy / dist * Math.min(p, 1.5) * SPEED * 6 + dx / dist * SPEED * 2; } }
      if (mouse) {
        const dx = mouse.x - d.x, dy = mouse.y - d.y, dist = Math.hypot(dx, dy);
        if (dist < .2 && dist > 1e-4) { const p = (.2 - dist) / .2; ax -= dx / dist * p * SPEED * 9; ay -= dy / dist * p * SPEED * 9; }
      }
      d.vx += (ax - d.vx) * Math.min(1, dt * 3); d.vy += (ay - d.vy) * Math.min(1, dt * 3);
      const s = Math.hypot(d.vx, d.vy), max = SPEED * 1.4;
      if (s > max) { d.vx *= max / s; d.vy *= max / s; }
      d.x += d.vx * dt; d.y += d.vy * dt;
      { const dx = d.x - HUB.x, dy = d.y - HUB.y, dist = Math.hypot(dx, dy) || 1e-4;
        if (dist < HUB.r) { d.x = HUB.x + dx / dist * HUB.r; d.y = HUB.y + dy / dist * HUB.r; } }
      d.x = Math.min(.98, Math.max(.02, d.x)); d.y = Math.min(.98, Math.max(.02, d.y));
      d.trail.push([d.x, d.y]);
      if (d.trail.length > 28) d.trail.shift();
    }
  }

  function tally() {
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      const a = drones[i], b = drones[j], key = i * N + j, near = Math.hypot(a.x - b.x, a.y - b.y) < .028;
      if (near && !pairs.has(key)) { pairs.add(key); conflicts++; } else if (!near && pairs.has(key) && Math.hypot(a.x - b.x, a.y - b.y) > .045) pairs.delete(key);
    }
  }

  function readout(t) {
    if (!stat || t - shown < 400) return; shown = t;
    const h = drones.find((d) => d.hero);
    const seen = drones.filter((o) => o !== h && Math.hypot(o.x - h.x, o.y - h.y) < SENSE).length;
    stat.textContent = `${N} aircraft · 0 controllers · ${conflicts} close call${conflicts === 1 ? '' : 's'} · this one sees ${seen}`;
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1.2; ctx.lineJoin = 'round';
    for (const d of drones) {
      const col = d.hero ? '#2f5fd0' : '#1f1d1a';
      ctx.strokeStyle = col;
      if (d.trail.length > 1) {
        ctx.globalAlpha = .4; ctx.beginPath();
        d.trail.forEach(([x, y], i) => i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (d.hero) {
        ctx.beginPath(); ctx.setLineDash([3, 4]); ctx.arc(d.x * W, d.y * H, SENSE * W, 0, 6.283); ctx.globalAlpha = .5; ctx.stroke();
        ctx.setLineDash([]); ctx.globalAlpha = .6;
        const gx = d.g.x * W, gy = d.g.y * H;
        ctx.beginPath(); ctx.moveTo(gx - 4, gy); ctx.lineTo(gx + 4, gy); ctx.moveTo(gx, gy - 4); ctx.lineTo(gx, gy + 4); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      const a = Math.atan2(d.vy, d.vx), x = d.x * W, y = d.y * H, r = 8;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r * 1.5, y + Math.sin(a) * r * 1.5);
      ctx.lineTo(x + Math.cos(a + 2.5) * r, y + Math.sin(a + 2.5) * r);
      ctx.lineTo(x + Math.cos(a - 2.5) * r, y + Math.sin(a - 2.5) * r);
      ctx.closePath(); ctx.stroke();
    }
  }

  function frame(t) {
    const dt = Math.min(.05, (t - last) / 1000 || 0); last = t;
    step(dt); tally(); draw(); readout(t);
    raf = requestAnimationFrame(frame);
  }

  cv.addEventListener('pointermove', (e) => { const r = cv.getBoundingClientRect(); mouse = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; });
  cv.addEventListener('pointerleave', () => { mouse = null; });
  cv.addEventListener('pointerdown', (e) => {
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    let best = null, bd = .09;
    for (const d of drones) { const k = Math.hypot(d.x - x, d.y - y); if (k < bd) { bd = k; best = d; } }
    if (best) { drones.forEach((d) => { d.hero = d === best; }); shown = 0; if (still) draw(); }
  });
  addEventListener('resize', resize);
  resize();
  if (still) { for (let i = 0; i < 400; i++) step(.05); draw(); if (stat) stat.textContent = `${N} aircraft · 0 controllers`; return; }
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);
})();
