// What grows here: a rose window, built by your own focus, one pane at a time.
//
// Every other app in this category grows something that was already taken.
// Trees are Forest's, and a garden of plants is every Forest clone's; a gem is
// Opal's; an isometric city is Dovilo's; a little creature is Focus Friend's
// and Finch's. They also mostly share one idea this does not: that leaving
// should kill the thing, so you feel bad. A window cannot die. A session you
// gave up on still leaves a pane - clear instead of coloured, present instead
// of punished - and the window keeps growing outward around it.
//
// The point is that it is a record, not a decoration. Each pane is read out of
// one finished session, so the finished window is a drawing of how this person
// actually spent their attention:
//
//   colour  <- the hour you were working. Indigo at night, blue before dawn,
//              amber at sunrise, gold at midday, copper in the evening.
//   reach   <- how long the session was. A short one is a short pane and does
//              not touch the rim; a long one fills its whole ring.
//   clear   <- a session that was given up on. Still there, just unlit.
//
// Nobody else's window can look like yours, and you cannot fake one, because
// the only way to put glass in it is to have done the work. That is also why
// it is worth a screenshot, which is the only kind of growth worth having.
//
// Pure drawing code (SVG strings), shared by the desktop app, the phone app
// and the web app - no canvas, no WebGL, no fonts: it renders identically
// everywhere and costs nothing on a phone.
(function (root) {
  'use strict';

  // How many panes each ring holds, from the middle outwards. Eight to begin
  // with, so the first ring closes in a week of daily focus; then wider, so
  // the window keeps growing without ever quite finishing.
  const RING = [8, 16, 24, 32, 40, 48, 56, 64];
  const R0 = 15; // the medallion in the middle
  const RIM = 97; // inside of the stone rim
  const LEAD = 1.4; // the lead between panes, in angle-degrees at mid-radius

  /** Where each ring sits. Rings get thinner outwards so many of them still fit. */
  function radii() {
    const out = [];
    let r = R0;
    const span = RIM - R0;
    // Shares that fall away gently: the first rings are the tallest.
    const weights = RING.map((_, i) => 1 / Math.pow(i + 1, 0.42));
    const total = weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < RING.length; i += 1) {
      const t = (span * weights[i]) / total;
      out.push({ inner: r, outer: r + t });
      r += t;
    }
    return out;
  }
  const RADII = radii();
  /** How many panes fit in the first `n` rings. */
  function capacity(n) {
    let c = 0;
    for (let i = 0; i < Math.min(n, RING.length); i += 1) c += RING[i];
    return c;
  }
  const MAX_PANES = capacity(RING.length);

  /** Which ring and which slot the nth pane goes in (0-based). */
  function slotOf(n) {
    let i = 0;
    let left = n;
    while (i < RING.length && left >= RING[i]) { left -= RING[i]; i += 1; }
    if (i >= RING.length) return null; // the window is full; later panes deepen it
    return { ring: i, slot: left, of: RING[i] };
  }

  // The colour of an hour. Not buckets: the stops are interpolated, so a
  // window built at the same time every day is one shade, and a life that
  // drifts across the day shows that drift.
  // Dawn needs its own stops. Blue at 6 and amber at 7.5 are nearly opposite
  // on the colour wheel, so interpolating straight between them sends the
  // hour through green - which is both ugly and a lie about what that hour
  // looks like. Going up through violet and rose is the way the sky actually
  // does it, and it mirrors the dusk stops below.
  const HOURS = [
    [0, 258, 52, 30], [4, 232, 46, 33], [6, 205, 44, 44], [6.6, 272, 48, 48], [7, 326, 58, 54], [7.5, 32, 72, 56],
    [11, 45, 78, 58], [14, 40, 70, 54], [17, 18, 68, 50], [19.5, 338, 52, 42],
    [21, 285, 46, 36], [24, 258, 52, 30],
  ];
  function hourColour(hour) {
    const h = ((Number(hour) % 24) + 24) % 24;
    let a = HOURS[0];
    let b = HOURS[HOURS.length - 1];
    for (let i = 0; i < HOURS.length - 1; i += 1) {
      if (h >= HOURS[i][0] && h <= HOURS[i + 1][0]) { a = HOURS[i]; b = HOURS[i + 1]; break; }
    }
    const span = b[0] - a[0] || 1;
    const k = (h - a[0]) / span;
    // Hue goes the short way round the circle, or a morning would sweep
    // through every colour on its way to gold.
    let dh = b[1] - a[1];
    if (dh > 180) dh -= 360;
    if (dh < -180) dh += 360;
    return {
      h: (a[1] + dh * k + 360) % 360,
      s: a[2] + (b[2] - a[2]) * k,
      l: a[3] + (b[3] - a[3]) * k,
    };
  }

  /**
   * One pane, read out of one session record ({ t, m, ok }).
   * `reach` is how far across its ring the glass goes: 0.45 for a short
   * session, 1 for an hour or more.
   */
  function paneOf(rec) {
    const minutes = Math.max(1, Math.round((rec && rec.m) || 0));
    const finished = Number((rec && rec.t) || 0);
    const startedHour = new Date(finished - minutes * 60000).getHours() + (new Date(finished - minutes * 60000).getMinutes() / 60);
    const col = hourColour(startedHour);
    const clear = rec && rec.ok === false;
    const long = Math.min(1, minutes / 60);
    return {
      h: col.h,
      s: clear ? 6 : col.s * (0.82 + 0.18 * long),
      l: clear ? 72 : col.l * (1.06 - 0.12 * long),
      reach: 0.45 + 0.55 * Math.min(1, minutes / 55),
      clear,
      minutes,
      at: finished,
    };
  }

  // ----------------------------------------------------------------- drawing

  const TAU = Math.PI * 2;
  const pt = (cx, cy, r, deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const n2 = (x) => Math.round(x * 100) / 100;

  /** An annular sector: the shape of a pane. */
  function wedge(cx, cy, rIn, rOut, a0, a1) {
    const [x0, y0] = pt(cx, cy, rOut, a0);
    const [x1, y1] = pt(cx, cy, rOut, a1);
    const [x2, y2] = pt(cx, cy, rIn, a1);
    const [x3, y3] = pt(cx, cy, rIn, a0);
    const big = Math.abs(a1 - a0) > 180 ? 1 : 0;
    return `M${n2(x0)} ${n2(y0)}A${n2(rOut)} ${n2(rOut)} 0 ${big} 1 ${n2(x1)} ${n2(y1)}L${n2(x2)} ${n2(y2)}A${n2(rIn)} ${n2(rIn)} 0 ${big} 0 ${n2(x3)} ${n2(y3)}Z`;
  }

  // Glass, not graph. Two things do most of the work: the panes nearly touch,
  // with the lead drawn *over* the joins as a dark line rather than left as a
  // gap, and every cell of a ring that has been started is outlined even when
  // it is still empty - so the lattice is always whole and the window reads as
  // a window waiting to be filled, instead of fragments floating in the dark.
  function glass(p, mono, alpha = 1) {
    // In a one-colour theme there is no hue to carry the hour, so the pane
    // carries it as weight instead - and it has to be lighter than the
    // glazing, not darker, or the window is black on black.
    if (mono) return `fill="currentColor" fill-opacity="${n2(Math.min(1, (p.clear ? 0.22 : 0.42 + 0.46 * (p.l / 58)) * alpha))}"`;
    // Deeper and less shrill than a screen palette: light through glass is
    // dark glass, and it is the light behind that makes it glow.
    return `fill="hsl(${n2(p.h)} ${n2(Math.min(58, p.s * 0.88))}% ${n2(p.l * 0.72)}%)" fill-opacity="${n2(alpha)}"`;
  }

  const INK = (mono) => (mono ? 'currentColor' : '#17171f');

  /**
   * The empty cell: the glazing is there before the glass is. It has to be
   * clearly visible or a half-filled ring looks like fragments floating in the
   * dark instead of a window with work left in it.
   */
  function emptyCell(cx, cy, slot, mono) {
    const r = RADII[slot.ring];
    const step = 360 / slot.of;
    const a0 = slot.slot * step;
    return `<path d="${wedge(cx, cy, r.inner, r.outer, a0 + 0.3, a0 + step - 0.3)}" fill="${mono ? 'currentColor' : '#2b2b38'}" fill-opacity="${mono ? 0.1 : 0.85}"/>`;
  }

  /**
   * One pane in its slot. `grow` (0..1) draws it part-made, which is what the
   * session ring shows while you are working: the glass creeps out from the
   * inner edge and the colour comes up with it.
   */
  function pane(cx, cy, p, slot, mono, grow = 1, index = -1) {
    const r = RADII[slot.ring];
    const step = 360 / slot.of;
    const a0 = slot.slot * step + 0.3;
    const a1 = a0 + step - 0.6;
    const span = r.outer - r.inner;
    const reach = r.inner + span * p.reach * Math.max(0.05, grow);
    // Each pane says what it is. A window you can only look at is decoration;
    // one you can read a session out of is the record it claims to be - and a
    // <title> gives that away for free on a desktop, with no script at all.
    const open = index >= 0
      ? `<g class="rz-pane" data-i="${index}" data-at="${p.at}" data-m="${p.minutes}" data-clear="${p.clear ? 1 : 0}"><title>${paneTitle(p)}</title>`
      : '<g class="rz-pane rz-now">';
    const parts = [open, `<path d="${wedge(cx, cy, r.inner, reach, a0, a1)}" ${glass(p, mono, grow < 1 ? 0.6 + 0.4 * grow : 1)}/>`];
    if (!mono) {
      // Light coming through from behind, strongest at the inner edge where
      // the window is thinnest.
      parts.push(`<path d="${wedge(cx, cy, r.inner, r.inner + (reach - r.inner) * 0.42, a0, a1)}" fill="hsl(${n2(p.h)} ${n2(Math.min(76, p.s + 10))}% ${n2(Math.min(74, p.l + 18))}%)" fill-opacity="${p.clear ? 0.14 : 0.3}"/>`);
      // and a seat of shadow where the glass meets the lead.
      parts.push(`<path d="${wedge(cx, cy, reach - Math.min(1.6, span * 0.18), reach, a0, a1)}" fill="#000" fill-opacity="0.22"/>`);
    }
    // A pane that was given up on is cracked rather than missing: the session
    // happened, and pretending otherwise would be a nicer story than the truth.
    if (p.clear) {
      const mid = a0 + (a1 - a0) * 0.5;
      const [sx, sy] = pt(cx, cy, r.inner + 0.5, a0 + (a1 - a0) * 0.28);
      const [mx, my] = pt(cx, cy, (r.inner + reach) / 2, mid);
      const [ex, ey] = pt(cx, cy, reach - 0.5, a0 + (a1 - a0) * 0.74);
      parts.push(`<path d="M${n2(sx)} ${n2(sy)}L${n2(mx)} ${n2(my)}L${n2(ex)} ${n2(ey)}" fill="none" stroke="${INK(mono)}" stroke-opacity="0.5" stroke-width="0.6"/>`);
    }
    parts.push('</g>');
    return parts.join('');
  }

  /** What a pane says about itself when you hover or tap it. */
  function paneTitle(p) {
    const d = new Date(p.at);
    const two = (x) => String(x).padStart(2, '0');
    const when = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    return `${when} · ${p.minutes} min${p.clear ? ' · stopped early' : ''}`;
  }

  /** The lead came: thin dark lines over every join, drawn last. */
  function leading(cx, cy, ringsShown, mono) {
    const ink = INK(mono);
    const out = [];
    for (let i = 0; i < ringsShown && i < RING.length; i += 1) {
      const r = RADII[i];
      const step = 360 / RING[i];
      for (let k = 0; k < RING[i]; k += 1) {
        const [x0, y0] = pt(cx, cy, r.inner, k * step);
        const [x1, y1] = pt(cx, cy, r.outer, k * step);
        out.push(`M${n2(x0)} ${n2(y0)}L${n2(x1)} ${n2(y1)}`);
      }
    }
    const ribs = [];
    for (let i = 0; i <= ringsShown && i < RADII.length; i += 1) ribs.push(`<circle cx="${cx}" cy="${cy}" r="${n2(RADII[i].inner)}" fill="none" stroke="${ink}" stroke-opacity="0.75" stroke-width="1.1"/>`);
    return `<path d="${out.join('')}" stroke="${ink}" stroke-opacity="0.7" stroke-width="0.9" fill="none" stroke-linecap="round"/>${ribs.join('')}`;
  }

  /**
   * The outside of the stone, for however many rings have been started.
   * The window is only as wide as the work put into it, so this moves.
   */
  function rimEdge(ringsShown) {
    const last = RADII[Math.max(0, Math.min(RADII.length, ringsShown) - 1)] || RADII[0];
    return ringsShown > 0 ? last.outer : R0;
  }

  /**
   * How much of the 200-unit square the drawing is allowed to use.
   *
   * A window of two rings inside a frame built for eight is mostly empty
   * dark, which reads as broken rather than as early. So the frame comes in
   * around it - but not all the way, because then nothing would ever look
   * like it was growing. It keeps a share of the room it has yet to earn,
   * and that share is what closes as the rings fill.
   */
  function frameOf(ringsShown) {
    const edge = rimEdge(ringsShown);
    return Math.min(100, edge + 6 + (RIM - edge) * 0.35);
  }

  /** The stone: the rim around the whole window, and the medallion in the middle. */
  function tracery(cx, cy, ringsShown, mono, lit) {
    const ink = INK(mono);
    const parts = [];
    const edge = rimEdge(ringsShown);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${n2(edge + 2)}" fill="none" stroke="${ink}" stroke-opacity="${mono ? 0.6 : 0.9}" stroke-width="4"/>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${n2(edge + 4.6)}" fill="none" stroke="${mono ? 'currentColor' : '#55556a'}" stroke-opacity="${mono ? 0.3 : 0.45}" stroke-width="1"/>`);
    // Cusps around the rim, so the edge is stone and not a circle.
    const cusps = [];
    for (let i = 0; i < 24; i += 1) {
      const [x, y] = pt(cx, cy, edge + 4.6, i * 15);
      cusps.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="1.5" fill="${mono ? 'currentColor' : '#55556a'}" fill-opacity="${mono ? 0.3 : 0.5}"/>`);
    }
    parts.push(cusps.join(''));
    // The medallion: there from the very first pane, so an empty window is
    // still a window and not an error state. It takes the colour of the most
    // recent pane, which makes the middle of the window drift with your life.
    const glow = lit && !mono ? `hsl(${n2(lit.h)} ${n2(Math.min(70, lit.s))}% ${n2(Math.min(58, lit.l * 0.95))}%)` : null;
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${n2(R0 - 1.5)}" ${mono ? 'fill="currentColor" fill-opacity="0.3"' : `fill="${glow || '#23232e'}"`}/>`);
    if (glow) parts.push(`<circle cx="${cx}" cy="${cy}" r="${n2((R0 - 1.5) * 0.62)}" fill="hsl(${n2(lit.h)} ${n2(Math.min(92, lit.s + 22))}% ${n2(Math.min(86, lit.l + 30))}%)" fill-opacity="0.55"/>`);
    for (let i = 0; i < 8; i += 1) {
      const [x0, y0] = pt(cx, cy, R0 - 1.5, i * 45);
      const [x1, y1] = pt(cx, cy, 2.6, i * 45);
      parts.push(`<path d="M${n2(x0)} ${n2(y0)}L${n2(x1)} ${n2(y1)}" stroke="${ink}" stroke-opacity="0.6" stroke-width="0.8"/>`);
    }
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${n2(R0 - 1.5)}" fill="none" stroke="${ink}" stroke-opacity="${mono ? 0.6 : 0.9}" stroke-width="2"/>`);
    return parts.join('');
  }

  /**
   * The whole window.
   *
   * `items` are the session records, oldest first - exactly what the app
   * already keeps, so every session anyone has ever finished is already in
   * their window without anything having to be migrated.
   *
   * `growing` draws the session happening right now in its real slot, so what
   * you watch while you work is your own window filling in, not a stock object
   * in a box.
   */
  function windowSvg(items, opts = {}) {
    const mono = Boolean(opts.mono);
    const list = (Array.isArray(items) ? items : []).slice(-MAX_PANES);
    const panes = list.map(paneOf);
    const growing = opts.growing && opts.growing.progress > 0
      ? paneOf({ t: opts.growing.at || Date.now(), m: opts.growing.minutes || 1, ok: true })
      : null;
    const count = panes.length + (growing ? 1 : 0);
    const ringsShown = Math.max(1, Math.min(RING.length, ringsWhole(count) + 1));
    const cx = 100;
    const cy = 100;
    const body = [];
    // Light from behind. It takes the colour of the newest glass, so the whole
    // window warms or cools with the hours this person has been keeping.
    if (!mono) {
      const newest = growing || (panes.length ? panes[panes.length - 1] : null);
      const hue = newest ? newest.h : 225;
      const id = `rz${Math.abs(Math.round(hue))}`;
      body.push(`<defs><radialGradient id="${id}" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="hsl(${n2(hue)} 70% 66%)" stop-opacity="0.5"/><stop offset="0.5" stop-color="hsl(${n2(hue)} 55% 52%)" stop-opacity="0.16"/><stop offset="1" stop-color="hsl(${n2(hue)} 45% 42%)" stop-opacity="0"/></radialGradient></defs>`);
      body.push(`<circle cx="${cx}" cy="${cy}" r="${n2(rimEdge(ringsShown) + 10)}" fill="url(#${id})"/>`);
    }
    // Every cell of every ring that has been started, empty or not: the
    // lattice comes first and the glass goes into it, so a half-filled ring
    // reads as a window waiting rather than as fragments in the dark.
    for (let r = 0; r < ringsShown && r < RING.length; r += 1) {
      for (let k = 0; k < RING[r]; k += 1) body.push(emptyCell(cx, cy, { ring: r, slot: k, of: RING[r] }, mono));
    }
    panes.forEach((p, i) => {
      const slot = slotOf(i);
      if (slot) body.push(pane(cx, cy, p, slot, mono, 1, i));
    });
    if (growing) {
      const slot = slotOf(panes.length);
      if (slot) body.push(pane(cx, cy, growing, slot, mono, Math.min(1, Math.max(0.02, opts.growing.progress))));
    }
    body.push(leading(cx, cy, ringsShown, mono));
    body.push(tracery(cx, cy, ringsShown, mono, growing || (panes.length ? panes[panes.length - 1] : null)));
    const cls = opts.class ? ` class="${opts.class}"` : '';
    const f = frameOf(ringsShown);
    const box = `${n2(cx - f)} ${n2(cy - f)} ${n2(f * 2)} ${n2(f * 2)}`;
    return `<svg viewBox="${box}"${cls} xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${opts.label || 'Rosette'}">${body.join('')}</svg>`;
  }

  /** How many rings are completely filled by `n` panes. */
  function ringsWhole(n) {
    let i = 0;
    let left = Number(n) || 0;
    while (i < RING.length && left >= RING[i]) { left -= RING[i]; i += 1; }
    return i;
  }

  /** What to tell the person about where their window is. */
  function progress(n) {
    const count = Math.max(0, Number(n) || 0);
    const whole = ringsWhole(count);
    const inRing = count - capacity(whole);
    const ringSize = RING[Math.min(whole, RING.length - 1)];
    return {
      panes: count,
      rings: whole,
      inRing,
      ringSize,
      toNextRing: Math.max(0, ringSize - inRing),
      full: count >= MAX_PANES,
    };
  }

  /**
   * The whole record, cut into windows of 288.
   *
   * A window that is full is finished: it is sealed with the dates it covers
   * and the next session starts a new one. Without this the 289th pane would
   * quietly push the first one out - the app would be promising that nothing
   * is ever lost while losing something every single session. Finishing a
   * window instead turns the ceiling into the point.
   */
  function windowsOf(items) {
    const list = Array.isArray(items) ? items : [];
    const out = [];
    for (let i = 0; i < list.length; i += MAX_PANES) out.push(list.slice(i, i + MAX_PANES));
    if (!out.length || out[out.length - 1].length >= MAX_PANES) out.push([]);
    return out.map((panes, index) => ({
      index,
      items: panes,
      done: panes.length >= MAX_PANES,
      from: panes.length ? Number(panes[0].t) || 0 : 0,
      to: panes.length ? Number(panes[panes.length - 1].t) || 0 : 0,
      minutes: panes.reduce((a, p) => a + (Number(p.m) || 0), 0),
    }));
  }

  const api = { paneOf, paneTitle, frameOf, hourColour, windowsOf, window: windowSvg, progress, ringsWhole, capacity, slotOf, RING, MAX_PANES, TAU };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ROSETTE = api;
}(typeof globalThis !== 'undefined' ? globalThis : this));
