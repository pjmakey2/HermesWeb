// Scroll táctil del historial de una terminal: arrastrar el dedo sobre el texto, y la barra del teléfono.
// La terminal web no tiene historial propio (lo guarda tmux): los movimientos se juntan en líneas
// y se piden al servidor de a un pedido por vez.
const $ = s => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const INERTIA_MS = 250;      // al soltar, la velocidad cae a 1/e en este tiempo
const MAX_FLING = 2;         // px/ms: tope del impulso
const START_PX = 8;          // antes de esto es un toque, no un arrastre
const BAR_SLOW = 0.25;       // líneas por px arrastrando despacio la barra
const BAR_FAST = 6;          // …y como mucho, arrastrando rápido

export function init(ctx) {
  const bar = $('#mscroll'), thumb = bar.querySelector('.thumb'), end = bar.querySelector('.to-end');
  const phone = matchMedia('(max-width: 700px)');
  let name = null, st = { pos: 0, size: 0, height: 0 };
  let busy = false, acc = 0, toBottom = false, touching = false;

  const geom = () => {
    const H = bar.clientHeight, total = st.size + st.height || 1;
    return { H, th: Math.min(H, Math.max(40, H * (st.height || 1) / total)) };
  };
  const draw = () => {
    const { H, th } = geom();
    thumb.hidden = !st.size;
    thumb.style.height = th + 'px';
    thumb.style.top = (st.size ? (1 - st.pos / st.size) * (H - th) : H - th) + 'px';
    bar.classList.toggle('scrolled', st.pos > 0);
    end.hidden = !(st.pos > 0);
  };
  const use = n => { if (n !== name) { name = n; st = { pos: 0, size: 0, height: 0 }; acc = 0; toBottom = false; } };

  // un pedido a la vez; lo que se mueve mientras tanto se acumula para el siguiente
  async function sync(read) {
    if (busy || !name) return;
    const lines = Math.trunc(acc), who = name;
    let body = null;
    if (toBottom) { body = { bottom: true }; toBottom = false; acc = 0; }
    else if (lines) { body = { by: lines }; acc -= lines; }
    else if (!read) return;
    // programa a pantalla completa con su propio scroll: se le manda la rueda (3 líneas por paso)
    if (body?.by && st.app) {
      const n = Math.trunc(lines / 3);
      acc += lines - n * 3;
      if (n) ctx.send(who, `\x1b[<${n > 0 ? 64 : 65};2;2M`.repeat(Math.min(10, Math.abs(n))));
      return;
    }
    busy = true;
    let ok = false;
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(who)}/scroll`, body
        ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
      if (r.ok) { const s = await r.json(); ok = true; if (who === name) { st = s; draw(); } }
    } catch {}
    busy = false;
    if (!ok && who === name) acc = 0;   // sin permiso o sin conexión: no insistir
    else if (toBottom || Math.abs(acc) >= 1) sync();
  }
  // + hacia arriba (más viejo)
  const move = lines => { acc += lines; sync(); };

  // ---------- arrastrar el dedo sobre la terminal: el texto sigue al dedo ----------
  const area = $('#terminals');
  let g = null, raf = 0;
  const stopFling = () => { cancelAnimationFrame(raf); raf = 0; };
  area.addEventListener('touchstart', e => {
    const moving = !!raf;
    stopFling(); g = null;
    const el = e.target.closest?.('.term');
    if (!el || e.touches.length !== 1) return;
    const t = ctx.termOf(el);
    if (!t) return;
    const p = e.touches[0];
    g = { x: p.clientX, y: p.clientY, last: p.clientY, time: e.timeStamp, v: 0, on: moving, cell: t.cell, name: t.name };
    touching = true;
    if (name !== t.name) use(t.name);
    sync(true);
  }, { passive: true, capture: true });
  area.addEventListener('touchmove', e => {
    if (!g) return;
    if (e.touches.length !== 1) { g = null; return; }   // pellizco: es del navegador
    const p = e.touches[0];
    if (!g.on) {
      const dx = Math.abs(p.clientX - g.x), dy = Math.abs(p.clientY - g.y);
      if (Math.max(dx, dy) < START_PX) return;
      if (dx > dy) { g = null; return; }
      g.on = true; g.last = p.clientY; g.time = e.timeStamp;   // sin salto al arrancar
    }
    e.preventDefault(); e.stopPropagation();
    const dy = p.clientY - g.last, dt = Math.max(1, e.timeStamp - g.time);
    g.v = g.v * 0.6 + (dy / dt) * 0.4;
    g.last = p.clientY; g.time = e.timeStamp;
    move(dy / g.cell);
  }, { passive: false, capture: true });
  const release = e => {
    touching = false;
    const d = g; g = null;
    if (!d?.on) return;
    if (e.cancelable) e.preventDefault();   // no abrir el teclado al terminar de arrastrar
    if (e.type === 'touchcancel' || e.timeStamp - d.time > 80) return;   // se detuvo antes de soltar
    let v = clamp(d.v, -MAX_FLING, MAX_FLING), prev = performance.now();
    const step = now => {
      const dt = Math.min(50, Math.max(0, now - prev)); prev = now;
      if (name !== d.name) { raf = 0; return; }
      move(v * dt / d.cell);
      v *= Math.exp(-dt / INERTIA_MS);
      raf = Math.abs(v) > 0.03 ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
  };
  area.addEventListener('touchend', release, { passive: false, capture: true });
  area.addEventListener('touchcancel', release, { passive: false, capture: true });

  // ---------- barra ----------
  // Arrastre relativo: no salta adonde se apoya el dedo. Despacio mueve pocas líneas; rápido, más,
  // pero nunca más que la proporción real del historial. Un toque arriba o abajo mueve una pantalla.
  let b = null;
  bar.addEventListener('pointerdown', e => {
    if (e.target === end) return;
    e.preventDefault(); stopFling();
    use(ctx.current()); touching = true;
    bar.setPointerCapture(e.pointerId);
    b = { y: e.clientY, last: e.clientY, time: e.timeStamp, v: 0, on: false };
  });
  bar.addEventListener('pointermove', e => {
    if (!b) return;
    if (!b.on) {
      if (Math.abs(e.clientY - b.y) < START_PX) return;
      b.on = true; b.last = e.clientY; b.time = e.timeStamp;
      return;
    }
    const dy = e.clientY - b.last, dt = Math.max(1, e.timeStamp - b.time);
    b.v = b.v * 0.7 + Math.abs(dy / dt) * 0.3;
    b.last = e.clientY; b.time = e.timeStamp;
    const { H, th } = geom(), real = st.size / Math.max(1, H - th);
    const gain = Math.min(real, clamp(BAR_SLOW + Math.max(0, b.v - 0.3) * 3, BAR_SLOW, BAR_FAST));
    move(-dy * gain);
  });
  const stop = e => {
    const d = b; b = null; touching = false;
    if (!d || d.on || e.type !== 'pointerup') return;
    const r = thumb.getBoundingClientRect(), page = Math.max(1, st.height - 2);
    if (d.y < r.top) move(page); else if (d.y > r.bottom) move(-page);
  };
  bar.addEventListener('pointerup', stop); bar.addEventListener('pointercancel', stop);
  end.onclick = () => { stopFling(); use(ctx.current()); toBottom = true; st.pos = 0; draw(); sync(); ctx.focusTerm(); };

  // posición actual (cambia también con la rueda, el texto nuevo, etc.)
  setInterval(() => {
    if (!phone.matches || document.hidden || touching || raf || !ctx.current() || !bar.offsetParent) return;
    use(ctx.current()); sync(true);
  }, 1500);
}
