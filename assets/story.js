/* Halyra Focus website — the rose window, filled by the scroll.

   This is the app's own drawing module, running here unchanged: what the page
   shows is literally what the app draws, so the marketing cannot drift away
   from the product. Panes go in as you scroll past, ring by ring, which is the
   one thing a still screenshot cannot show.

   No WebGL, no canvas, no second renderer - an SVG string, rebuilt on a frame.
   With reduced motion it simply starts full. */
(function () {
  'use strict';
  const sec = document.getElementById('story');
  if (!sec) return;
  const stage = sec.querySelector('.rzw-stage');
  const R = window.ROSETTE;
  if (!stage || !R) return;

  const hudN = document.getElementById('hud-n');
  const hudT = document.getElementById('hud-title');
  const hudX = document.getElementById('hud-xp');
  const hudG = document.getElementById('hud-gems');
  const hint = sec.querySelector('.story-hint');
  const hintText = hint ? hint.textContent : '';
  const data = (() => { try { return JSON.parse(document.getElementById('story-data').textContent); } catch (_) { return {}; } })();
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

  // A fortnight of plausible sessions, the same ones every visit: a seeded
  // walk, not Math.random, so two people looking at the page see the same
  // window and a screenshot of it stays true.
  const TOTAL = 104;
  function records() {
    let s = 1337;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    const out = [];
    let day = Date.UTC(2026, 0, 6, 0, 0, 0); // a Monday; only the hour is read
    for (let i = 0; i < TOTAL; i += 1) {
      const r = rnd();
      // Most focus lands in the working day, some early, a little at night.
      const hour = r < 0.12 ? 6 + rnd() * 1.5 : r < 0.76 ? 9 + rnd() * 8 : r < 0.93 ? 18 + rnd() * 3 : 22 + rnd() * 2;
      const mins = [15, 25, 25, 45, 50, 50, 60, 90][Math.floor(rnd() * 8)];
      out.push({ id: i, t: day + Math.round(hour * 3600000), m: mins, ok: rnd() > 0.1 });
      if (i % 3 === 2) day += 86400000;
    }
    return out;
  }
  const ALL = records();
  const titleOf = (L) => { let x = (data.titles && data.titles[0] && data.titles[0][1]) || ''; for (const [n, name] of (data.titles || [])) if (L >= n) x = name; return x; };

  let shown = -1;
  function draw(n) {
    if (n === shown) return;
    shown = n;
    stage.innerHTML = R.window(ALL.slice(0, n), { label: data.canvasLabel || 'Rosette' });
    const pr = R.progress(n);
    const level = Math.max(1, Math.round((n / TOTAL) * (data.level || 24)));
    if (hudN) hudN.textContent = String(level);
    if (hudT) hudT.textContent = titleOf(level);
    if (hudX) hudX.style.width = `${Math.round(((n % 8) / 8) * 100)}%`;
    if (hudG) hudG.textContent = String(pr.rings);
  }

  // Measured on the window itself, not the section: empty when it is still
  // below the fold, full by the time it sits in the middle of the screen.
  // Anchoring to the section instead made the sweep depend on how long the
  // chapter text happened to be, which is not something a reader can see.
  function progress() {
    const r = stage.getBoundingClientRect();
    const h = window.innerHeight || 800;
    const centred = h / 2 - r.height / 2;
    return clamp((h - r.top) / Math.max(1, h - centred));
  }

  let queued = false;
  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      draw(Math.max(1, Math.round(progress() * TOTAL)));
    });
  }

  // A pane can be poked here too, the same as in the app.
  let pokes = 0;
  stage.addEventListener('click', (e) => {
    const g = e.target && e.target.closest ? e.target.closest('.rz-pane[data-at]') : null;
    if (!g || !hint) return;
    const mins = Number(g.dataset.m) || 0;
    const when = new Date(Number(g.dataset.at));
    const hh = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    hint.textContent = `${g.dataset.clear === '1' ? '◇' : '◆'} ${hh} · ${mins} ${data.minutes || 'min'}`;
    pokes += 1;
    if (pokes === 1) document.dispatchEvent(new CustomEvent('halyra:egg', { detail: { id: 'gem' } }));
  });

  if (still) { draw(TOTAL); return; }
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll, { passive: true });
  onScroll();
}());
