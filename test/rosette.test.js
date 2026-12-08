'use strict';
// The rosette is the one thing in the app that is nobody else's, and it is
// built out of the person's own history - so what matters is that it reads
// their record correctly and draws something valid from it, on every machine,
// forever.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/shared/rosette');
const statsLib = require('../src/core/stats');

const at = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi).getTime();

test('the colour of a pane is the hour the work was done, not the hour it ended', () => {
  // A session that starts at nine in the morning and runs two hours is a
  // morning pane. Reading the finish time would put half of everyone's
  // mornings in the afternoon.
  const morning = R.paneOf({ t: at(2026, 11, 2, 11, 0), m: 120, ok: true });
  const evening = R.paneOf({ t: at(2026, 11, 2, 23, 0), m: 120, ok: true });
  const dawn = R.paneOf({ t: at(2026, 11, 2, 8, 0), m: 30, ok: true });
  assert.ok(morning.h > 20 && morning.h < 60, `morning hue ${morning.h}`);
  assert.ok(evening.h > 240 && evening.h < 320, `evening hue ${evening.h}`);
  assert.ok(dawn.h > 15 && dawn.h < 60, `dawn hue ${dawn.h}`);
  assert.notEqual(Math.round(morning.h), Math.round(evening.h));
});

test('the colour walks round the day without jumping', () => {
  // Buckets would mean two sessions nine minutes apart could be wildly
  // different colours. The window should show drift, not steps. Dawn is
  // allowed to be the quickest stretch of the day, because it is: the sky
  // goes from blue through violet and rose to amber inside ninety minutes,
  // and the window would be lying if it crept through that at the same pace
  // as the long gold afternoon.
  let prev = R.hourColour(0);
  for (let q = 1; q <= 96; q += 1) {
    const at = (q / 4) % 24;
    const c = R.hourColour(at);
    let d = Math.abs(c.h - prev.h);
    if (d > 180) d = 360 - d;
    const limit = at > 5.9 && at < 7.6 ? 45 : 30;
    assert.ok(d < limit, `jump of ${Math.round(d)}° at ${q / 4}:00`);
    prev = c;
  }
  // And it closes the loop at midnight.
  const a = R.hourColour(23.99);
  const b = R.hourColour(0);
  let wrap = Math.abs(a.h - b.h);
  if (wrap > 180) wrap = 360 - wrap;
  assert.ok(wrap < 6, `midnight seam ${wrap}°`);
});

test('how far the glass reaches is how long the session was', () => {
  const short = R.paneOf({ t: at(2026, 11, 2, 12), m: 5, ok: true });
  const mid = R.paneOf({ t: at(2026, 11, 2, 12), m: 30, ok: true });
  const long = R.paneOf({ t: at(2026, 11, 2, 12), m: 90, ok: true });
  assert.ok(short.reach < mid.reach && mid.reach < long.reach);
  assert.ok(short.reach >= 0.4, 'even a short session is visible glass');
  assert.equal(long.reach, 1, 'an hour or more fills its ring');
});

test('a session that was given up on goes in clear, not missing', () => {
  // The whole departure from the tree apps: nothing dies, and nothing is
  // hidden either.
  const given = R.paneOf({ t: at(2026, 11, 2, 15), m: 40, ok: false });
  const kept = R.paneOf({ t: at(2026, 11, 2, 15), m: 40, ok: true });
  assert.equal(given.clear, true);
  assert.ok(given.s < 12, 'clear glass has no colour left in it');
  assert.ok(given.l > kept.l, 'and it is lighter, not darker');
  assert.ok(given.reach > 0, 'it still takes up its slot');
});

test('the rings fill from the middle out, and the arithmetic agrees with itself', () => {
  assert.deepEqual(R.progress(0), { panes: 0, rings: 0, inRing: 0, ringSize: 8, toNextRing: 8, full: false });
  assert.equal(R.progress(8).rings, 1);
  assert.equal(R.progress(8).toNextRing, 16, 'the second ring is wider');
  assert.equal(R.progress(24).rings, 2);
  let total = 0;
  for (let i = 0; i < R.RING.length; i += 1) {
    total += R.RING[i];
    assert.equal(R.capacity(i + 1), total);
    assert.equal(R.ringsWhole(total), i + 1);
    assert.equal(R.ringsWhole(total - 1), i);
  }
  assert.equal(total, R.MAX_PANES);
  assert.equal(R.progress(R.MAX_PANES).full, true);
  // Every pane below the cap has a slot, and no two share one.
  const seen = new Set();
  for (let n = 0; n < R.MAX_PANES; n += 1) {
    const s = R.slotOf(n);
    assert.ok(s, `pane ${n} has no slot`);
    const key = `${s.ring}:${s.slot}`;
    assert.ok(!seen.has(key), `two panes in slot ${key}`);
    assert.ok(s.slot < s.of);
    seen.add(key);
  }
  assert.equal(R.slotOf(R.MAX_PANES), null, 'past the last ring there is nowhere to put one');
});

test('the window draws, from nothing and from a lot', () => {
  const svg0 = R.window([], {});
  assert.match(svg0, /^<svg viewBox="[\d.]+ [\d.]+ [\d.]+ [\d.]+"/, 'a square box, sized to what there is to show');
  assert.match(svg0, /<\/svg>$/);
  assert.ok(!svg0.includes('${'), 'no unresolved template');
  assert.ok(svg0.includes('<circle'), 'an empty window is still a window, not an error state');

  const items = [];
  for (let i = 0; i < 300; i += 1) items.push({ t: at(2026, 5, 1, (i % 24)) + i * 3600000, m: 10 + (i % 80), ok: i % 9 !== 0 });
  const svg = R.window(items, {});
  assert.ok(!svg.includes('NaN') && !svg.includes('undefined'), svg.slice(0, 200));
  assert.ok(svg.length > 4000);
  // Past the cap it keeps the most recent panes rather than drawing nothing.
  assert.ok(R.window(items.concat(items), {}).length > 4000);
});

test('the same history always draws the same window', () => {
  // It is a record. If it changed between two renders it would not be one -
  // and the person would notice, because they look at it every day.
  const items = [{ t: at(2026, 3, 4, 9), m: 45, ok: true }, { t: at(2026, 3, 4, 21), m: 20, ok: false }];
  assert.equal(R.window(items, {}), R.window(items, {}));
  assert.notEqual(R.window(items, {}), R.window(items.slice(0, 1), {}));
});

test('in a one-colour theme it draws in ink, with no colour anywhere', () => {
  // The CRT and 1-bit themes have one ink colour. A stray hsl() there is a
  // pane that is invisible or wrong, and only on those themes, which is
  // exactly the kind of thing nobody notices until a user says so.
  const items = [{ t: at(2026, 3, 4, 9), m: 45, ok: true }, { t: at(2026, 3, 4, 2), m: 20, ok: false }];
  const mono = R.window(items, { mono: true });
  assert.ok(!/hsl\(/.test(mono), 'no colour in a one-colour theme');
  assert.ok(!/#[0-9a-f]{3,6}/i.test(mono), `no fixed colours either: ${(mono.match(/#[0-9a-f]{3,6}/i) || [])[0]}`);
  assert.ok(mono.includes('currentColor'), 'it takes the theme ink');
  // And the glass has to be brighter than the empty glazing, or the window is
  // ink on ink.
  const glassOps = [...mono.matchAll(/fill="currentColor" fill-opacity="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...glassOps) > 0.35, `brightest pane is only ${Math.max(...glassOps)}`);
});

test('the pane being made right now goes in its own slot, part-built', () => {
  const items = [{ t: at(2026, 3, 4, 9), m: 45, ok: true }];
  const early = R.window(items, { growing: { progress: 0.05, minutes: 50, at: at(2026, 3, 4, 14) } });
  const late = R.window(items, { growing: { progress: 0.95, minutes: 50, at: at(2026, 3, 4, 14) } });
  assert.notEqual(early, late, 'it visibly grows');
  assert.ok(late.length >= early.length - 50);
  // No session running: nothing extra is drawn.
  assert.equal(R.window(items, { growing: { progress: 0 } }), R.window(items, {}));
});

test('it reads the record the app already keeps, with nothing migrated', () => {
  // Every session anyone has ever finished is already a pane, because the
  // rosette is a way of looking at the list the app has been writing all
  // along - not a new thing that starts empty.
  const stats = statsLib.emptyStats();
  const base = at(2026, 11, 2, 12);
  for (let i = 0; i < 12; i += 1) {
    statsLib.addGrown(stats, { id: `s${i}`, t: base - i * 86400000, m: 25 + i, ok: i % 5 !== 0 });
  }
  const g = statsLib.gardenSummary(stats, base);
  assert.equal(g.items.length, 12);
  const svg = R.window(g.items, {});
  assert.ok(!svg.includes('NaN'));
  assert.equal(R.progress(g.items.length).rings, 1);
  // A record with no minutes on it (a gift) still draws rather than breaking.
  statsLib.gift(stats, 'present', 'x', base);
  assert.ok(!R.window(statsLib.gardenSummary(stats, base).items, {}).includes('NaN'));
});

test('every pane carries the session it came from, so the window can be read', () => {
  // The claim the whole feature makes is that this is a record, not a
  // decoration. If a pane cannot say which session it was, the claim is
  // false - so the markup has to carry it and the title has to be legible.
  const at1 = at(2026, 11, 2, 14, 30);
  const at2 = at(2026, 11, 2, 18, 40);
  const items = [{ id: 'a', t: at1, m: 50, ok: true }, { id: 'b', t: at2, m: 12, ok: false }];
  const svg = R.window(items, {});
  const groups = [...svg.matchAll(/<g class="rz-pane"([^>]*)>/g)].map((m) => m[1]);
  assert.equal(groups.length, 2, 'one group per pane');
  assert.ok(groups[0].includes(`data-at="${at1}"`), 'the finish time is on it');
  assert.ok(groups[0].includes('data-m="50"'), 'the length is on it');
  assert.ok(groups[0].includes('data-clear="0"'), 'a finished session is not clear');
  assert.ok(groups[1].includes('data-clear="1"'), 'an abandoned one is');
  assert.ok(groups[1].includes('data-i="1"'), 'and it knows its place in the order');
  // The hover title is the same reading, in words.
  const titles = [...svg.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]);
  assert.equal(titles.length, 2);
  assert.match(titles[0], /50 min$/);
  assert.match(titles[1], /12 min · stopped early$/);
  assert.equal(R.paneTitle(R.paneOf(items[0])), titles[0]);
  // A pane with no finish time says what it can rather than "Invalid Date".
  assert.ok(!R.paneTitle(R.paneOf({ m: 20 })).includes('Invalid'));
  // The growing pane is not a record yet, so it carries no session.
  const live = R.window(items, { growing: { progress: 0.5, minutes: 9, at: at2 + 3600000 } });
  assert.equal([...live.matchAll(/<g class="rz-pane"/g)].length, 2);
});

test('the frame closes in on a young window and opens as it fills', () => {
  // Two rings of glass inside a frame built for eight is mostly empty dark,
  // which reads as broken rather than as early. The frame has to come in -
  // but never all the way, or nothing would ever look like it was growing.
  const small = R.frameOf(1);
  const mid = R.frameOf(4);
  const full = R.frameOf(8);
  assert.ok(small < mid && mid < full, 'it opens as the rings fill');
  assert.ok(full <= 100, 'and never past the square it is drawn in');
  const box = (n) => {
    const items = Array.from({ length: n }, (_, i) => ({ id: i, t: at(2026, 11, 2, 10) + i * 60000, m: 30, ok: true }));
    return R.window(items, {}).match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  };
  const one = box(4);
  const many = box(120);
  assert.ok(one[2] < many[2], 'a fuller window is drawn in a wider box');
  for (const b of [one, many]) {
    assert.ok(b.every((v) => Number.isFinite(v)), 'the box is numbers');
    assert.ok(Math.abs(b[0] + b[2] / 2 - 100) < 0.01, 'and stays centred on the window');
  }
});

test('no hour of the day comes out green', () => {
  // Blue at six and amber at half seven sit nearly opposite on the colour
  // wheel, so a straight interpolation between them travels through green.
  // The window claims its colours are the hours of the day; a green pane at
  // dawn would make that claim false, and look wrong besides.
  for (let h = 0; h < 24; h += 0.1) {
    const c = R.hourColour(h);
    assert.ok(!(c.h > 80 && c.h < 170), `hour ${h.toFixed(1)} came out green (${Math.round(c.h)})`);
    assert.ok(c.h >= 0 && c.h < 360 && c.s > 0 && c.l > 0, `hour ${h.toFixed(1)} is a real colour`);
  }
  // Dawn climbs through violet and rose, the way the sky does it.
  assert.ok(R.hourColour(6.8).h > 260, 'violet before sunrise');
  assert.ok(R.hourColour(7.2).h > 300, 'rose at sunrise');
  // Midnight is the same colour from either side.
  assert.equal(Math.round(R.hourColour(0).h), Math.round(R.hourColour(23.999).h));
});

test('a full window is finished, not overwritten', () => {
  // The window holds 288 panes. Before this, the 289th silently pushed the
  // first one out - the app would have been promising that nothing is ever
  // lost while losing one every session from then on. A full window is sealed
  // and the next session starts a new one, so the ceiling becomes the point.
  const mk = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: from + i, t: at(2026, 0, 1, 9) + (from + i) * 3600000, m: 30, ok: true }));
  assert.equal(R.windowsOf([]).length, 1, 'there is always one to fill');
  assert.equal(R.windowsOf(mk(R.MAX_PANES - 1)).length, 1);
  const two = R.windowsOf(mk(R.MAX_PANES));
  assert.equal(two.length, 2, 'a full one is finished and a fresh one opens');
  assert.equal(two[0].done, true);
  assert.equal(two[1].done, false);
  assert.equal(two[1].items.length, 0);
  const many = R.windowsOf(mk(R.MAX_PANES * 2 + 5));
  assert.equal(many.length, 3);
  assert.equal(many.filter((w) => w.done).length, 2);
  assert.equal(many[2].items.length, 5);
  // Nothing is dropped on the way: every pane is in exactly one window.
  const total = many.reduce((a, w) => a + w.items.length, 0);
  assert.equal(total, R.MAX_PANES * 2 + 5, 'no pane is lost between windows');
  const ids = new Set(many.flatMap((w) => w.items.map((x) => x.id)));
  assert.equal(ids.size, total, 'and none is counted twice');
  // A finished window knows what it covers, so the shelf can label it.
  assert.ok(two[0].from < two[0].to && two[0].minutes === R.MAX_PANES * 30);
});
