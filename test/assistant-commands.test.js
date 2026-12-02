'use strict';
// The assistant is now the only way to type at this app, so what it understands
// is a feature rather than a nicety. These tests run each command against a
// fake app and check the app actually changed - a parser that produces the
// right call for a tool that then refuses it is no better than one that did
// not understand.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/core/assistant');
const cfgLib = require('../src/core/config');
const engine = require('../src/core/engine');
const statsLib = require('../src/core/stats');
const blockrules = require('../src/core/blockrules');
const { normalizeSite } = require('../src/core/domains');

function fakeApp(lang = 'en', { stats } = {}) {
  let config = cfgLib.defaults(lang);
  const now = () => Date.UTC(2026, 11, 2, 15, 0) + 0;
  const ctx = {
    lang,
    now,
    config: () => config,
    evaluate: () => engine.evaluate(config, now()),
    stats: () => ({ ...statsLib.summarize(stats || statsLib.emptyStats(), now()), devices: 1 }),
    insights: () => require('../src/core/coach').insights(stats || statsLib.emptyStats(), config, now(), lang),
    startSession: ({ listIds, minutes, mode, pomodoro, goal }) => {
      if (config.session && config.session.endsAt > now()) return { ok: false, error: 'active' };
      const m = pomodoro ? (pomodoro.cycles || 1) * ((pomodoro.work || 25) + (pomodoro.brk || 5)) : minutes;
      config = { ...config, session: { startedAt: now(), endsAt: now() + m * 60000, listIds, mode, pomodoro: pomodoro || null, goal: goal || '', grow: 'oak' } };
      return { ok: true };
    },
    stopAll: () => { config = { ...config, session: null }; },
    extendSession: (m) => { if (!config.session) return { ok: false }; config.session.endsAt += m * 60000; return { ok: true }; },
    applyConfigChange: (partial) => {
      const cand = cfgLib.mergeEditable(config, partial);
      const ev = engine.evaluate(config, now());
      if (ev.sources.length && engine.isReduction(config, cand, now()) && ev.mode !== 'flexible') return { ok: false, error: 'locked' };
      config = cand;
      return { ok: true };
    },
    normalizeRule: (raw) => { const p = blockrules.normalizePathRule(raw); if (p) return { path: p }; const s = normalizeSite(raw); return s ? { site: s } : null; },
    cleanKeywords: (k) => cfgLib.cleanKeywords(k),
    knownApps: () => [{ name: 'Discord', mac: ['Discord'], win: ['Discord.exe'] }, { name: 'Steam', mac: ['Steam'], win: ['steam.exe'] }, { name: 'Visual Studio Code', mac: ['Code'], win: ['Code.exe'] }],
    helperInstalled: () => true,
    makeTheme: (d) => require('../src/core/stylegen').generate(d, 0),
    wallet: () => 0,
  };
  return ctx;
}

/** Type a sentence at the app, the way a person would. */
async function say(ctx, text) {
  const o = A.parse(text, ctx.lang, ctx);
  if (!o.handled) return { handled: false, text: A.notUnderstood(ctx, text) };
  const results = [];
  for (const c of o.calls) results.push({ name: c.name, result: await A.runTool(ctx, c.name, c.input) });
  return { handled: true, results, text: A.reply(ctx.lang, results), names: results.map((r) => r.name) };
}

test('a schedule is understood as a window, a session as a length', async () => {
  // This is the one that would quietly do the wrong thing: "50 minutes" and
  // "9-17" are both numbers and both about time, and confusing them means
  // either a session that never ends or a schedule that never fires.
  const ctx = fakeApp('en');
  const r = await say(ctx, 'block reddit.com on weekdays 9-17');
  assert.ok(r.names.includes('create_schedule'), JSON.stringify(r.names));
  assert.ok(!r.names.includes('start_focus'));
  const sch = ctx.config().schedules[ctx.config().schedules.length - 1];
  assert.deepEqual(sch.days, [1, 2, 3, 4, 5]);
  assert.equal(sch.start, '09:00');
  assert.equal(sch.end, '17:00');
  assert.equal(sch.enabled, true);

  const ctx2 = fakeApp('en');
  const r2 = await say(ctx2, 'block reddit.com for 50 minutes');
  assert.ok(r2.names.includes('start_focus'), JSON.stringify(r2.names));
  assert.ok(!r2.names.includes('create_schedule'));
  assert.ok(ctx2.config().session, 'a session is running');
  assert.equal(ctx2.config().schedules.filter((s) => s.enabled).length, cfgLib.defaults('en').schedules.filter((s) => s.enabled).length);
});

test('a schedule in Hungarian, with named days', async () => {
  const ctx = fakeApp('hu');
  const r = await say(ctx, 'hétfőn és szerdán 20:30-22:00 között tiltsd a youtube.com-ot');
  assert.ok(r.names.includes('create_schedule'), JSON.stringify(r));
  const sch = ctx.config().schedules[ctx.config().schedules.length - 1];
  assert.deepEqual(sch.days.sort(), [1, 3]);
  assert.equal(sch.start, '20:30');
  assert.equal(sch.end, '22:00');
});

test('a daily allowance is not a block for that long', async () => {
  const ctx = fakeApp('en');
  const r = await say(ctx, '30 minutes a day for reddit.com');
  assert.ok(r.names.includes('set_daily_limit'), JSON.stringify(r.names));
  assert.ok(!r.names.includes('start_focus'), 'it must not start a 30 minute block instead');
  // It lands on the list that already holds reddit.com, not on a new one that
  // nothing uses.
  const limited = ctx.config().lists.filter((l) => l.limitMin === 30);
  assert.equal(limited.length, 1, JSON.stringify(ctx.config().lists.map((l) => [l.name, l.limitMin])));
  assert.ok(limited[0].sites.includes('reddit.com'));
  const hu = fakeApp('hu');
  assert.ok((await say(hu, 'napi 20 perc legyen az instagram.com-ra')).names.includes('set_daily_limit'));
});

test('apps are matched against what this machine knows, not guessed from words', async () => {
  const ctx = fakeApp('en');
  const r = await say(ctx, 'block Discord');
  assert.ok(r.names.includes('block_apps'), JSON.stringify(r.names));
  assert.ok(ctx.config().lists.some((l) => l.apps.some((a) => a.name === 'Discord')));
  // A two-word name wins over its halves.
  const r2 = await say(ctx, 'block visual studio code');
  // It resolves to the app's real name, not the words that were typed.
  assert.ok(r2.results.some((x) => x.result.added && x.result.added.includes('Visual Studio Code')), JSON.stringify(r2.results));
  // A sentence with no app in it must not claim to have understood an app and
  // then fail - it has to fall through to the rules below.
  const r3 = await say(ctx, 'block the noise');
  assert.ok(!r3.names || !r3.names.includes('block_apps'), JSON.stringify(r3));
  const hu = fakeApp('hu');
  assert.ok((await say(hu, 'tiltsd le a Steamet')).names.includes('block_apps'));
});

test('sites and apps in one sentence both land', async () => {
  const ctx = fakeApp('en');
  const r = await say(ctx, 'block Discord and youtube.com for 25 minutes');
  assert.deepEqual(r.names, ['block_sites', 'block_apps', 'start_focus']);
  // Both land on the one list the assistant keeps, not on a preset that
  // happens to mention youtube.com already.
  const list = ctx.config().lists.find((l) => /assistant/i.test(l.name));
  assert.ok(list.sites.includes('youtube.com'), JSON.stringify(list));
  assert.ok(list.apps.some((a) => a.name === 'Discord'), JSON.stringify(list.apps));
  assert.ok(ctx.config().session);
});

test('the look is built from the words, here, every time the same', async () => {
  const ctx = fakeApp('en');
  assert.equal((await say(ctx, 'dark theme')).results[0].result.theme, 'midnight');
  const r = await say(ctx, 'make the theme look like a winter forest at dusk');
  assert.ok(r.names.includes('set_theme'), JSON.stringify(r));
  const saved = ctx.config().customThemes[0];
  assert.ok(saved && saved.colors && saved.colors.accent, 'a real theme was made and kept');
  // Same words, same result - no connection involved, so no surprises.
  const again = require('../src/core/stylegen').generate('winter forest at dusk', 0);
  assert.equal(again.colors.accent, require('../src/core/stylegen').generate('winter forest at dusk', 0).colors.accent);
});

test('what it cannot do, it says - and then says something only you would be told', async () => {
  const stats = statsLib.emptyStats();
  const base = Date.UTC(2026, 11, 2, 15, 0);
  for (let i = 1; i <= 10; i += 1) {
    const at = base - i * 86400000;
    statsLib.addFocus(stats, at, 3600);
    for (let n = 0; n < 4; n += 1) statsLib.addBlock(stats, new Date(new Date(at).setHours(20)).getTime(), 'youtube.com');
  }
  const ctx = fakeApp('en', { stats });
  const r = await say(ctx, 'what is the meaning of life');
  assert.equal(r.handled, false);
  assert.match(r.text, /didn’t understand/);
  assert.match(r.text, /About you/, 'it offers what it knows about this person');
  assert.match(r.text, /youtube\.com/, 'drawn from their own fortnight');
  // With nothing to go on it must not invent a pattern: no site may be named
  // as a weak spot on day one. Saying something true and general ("you have no
  // schedule") is fine; claiming to know what derails someone it has never
  // watched is not.
  const fresh = fakeApp('en');
  const cold = A.adviceText(fresh);
  assert.ok(!/weak spot/.test(cold), cold);
  assert.ok(cold.length > 20, cold);
  // And with no insight at all to offer, it says so plainly rather than
  // printing an empty heading.
  assert.match(A.adviceText({ lang: 'en', config: () => ({ settings: {} }), insights: () => [] }), /Not enough about you yet/);
  assert.match(A.adviceText({ lang: 'hu', config: () => ({ settings: {} }), insights: () => [] }), /Még nincs elég adatom/);
});

test('"what should I block?" answers from this person, in both languages', async () => {
  const stats = statsLib.emptyStats();
  const base = Date.UTC(2026, 11, 2, 15, 0);
  for (let i = 1; i <= 8; i += 1) statsLib.addBlock(stats, new Date(new Date(base - i * 86400000).setHours(21)).getTime(), 'reddit.com');
  for (const lang of ['en', 'hu']) {
    const ctx = fakeApp(lang, { stats });
    const r = await say(ctx, lang === 'hu' ? 'mit tiltsak?' : 'what should I block?');
    assert.ok(r.handled, lang);
    assert.ok(r.text.length > 20, `${lang}: ${r.text}`);
  }
});

test('things told to it on purpose reach the advice', async () => {
  for (const [lang, phrase] of [['en', 'remember: exams in January'], ['hu', 'jegyezd meg: januárban vizsgák']]) {
    const ctx = fakeApp(lang);
    const r = await say(ctx, phrase);
    assert.ok(r.names.includes('remember_about_me'), `${lang}: ${JSON.stringify(r)}`);
    assert.match(A.adviceText(ctx), lang === 'hu' ? /januárban vizsgák/ : /exams in January/);
  }
  const ctx = fakeApp('en');
  await say(ctx, 'remember: exams in January');
  await say(ctx, 'forget exams');
  assert.ok(!/exams/.test(A.adviceText(ctx)), 'and can be taken back');
});

test('help is help, not a dead end', async () => {
  for (const [lang, word] of [['en', 'help'], ['hu', 'súgó']]) {
    const ctx = fakeApp(lang);
    const r = await say(ctx, word);
    assert.ok(r.handled, lang);
    assert.ok(r.text.includes('“') || r.text.includes('„'), `${lang}: examples are quoted`);
    assert.ok(r.text.length > 80, `${lang}: too short to be useful`);
  }
});

test('keywords, protection and schedule switching are all reachable by typing', async () => {
  const ctx = fakeApp('en');
  assert.ok((await say(ctx, 'block the keyword "casino"')).names.includes('block_keywords'));
  assert.ok(ctx.config().lists.some((l) => (l.keywords || []).includes('casino')));
  const name = ctx.config().lists[0].name;
  assert.ok((await say(ctx, `lock the "${name}" list`)).names.includes('set_list_protection'));
  assert.equal(ctx.config().lists[0].always, true);
  const sch = ctx.config().schedules[0];
  if (sch) {
    const r = await say(ctx, `turn off the schedule "${sch.name}"`);
    assert.ok(r.names.includes('set_schedule_enabled'), JSON.stringify(r));
    assert.equal(ctx.config().schedules[0].enabled, false);
  }
});

test('the old commands still work, exactly as before', async () => {
  const ctx = fakeApp('hu');
  assert.ok((await say(ctx, 'Indíts 50 perc fókuszt szigorúan')).names.includes('start_focus'));
  assert.equal(ctx.config().session.mode, 'strict');
  assert.ok((await say(ctx, 'hosszabbíts 15 percet')).names.includes('extend_focus'));
  assert.ok((await say(ctx, 'mennyit fókuszáltam ezen a héten?')).names.includes('get_stats'));
  assert.ok((await say(ctx, 'hányas szinten vagyok?')).names.includes('get_level'));
  assert.equal(A.parse('hány fok van?', 'hu', ctx).calls[0].name, 'get_weather');
  assert.equal(A.parse('Christmas look off', 'en', ctx).calls[0].input.season, 'off');
  assert.deepEqual(A.parse('rejtsd el a statisztikát', 'hu', ctx).calls[0].input.hide_menu, ['stats']);
});

test('a locked block cannot be loosened by typing at it', async () => {
  // The whole point of the firmer modes. The assistant calls the same
  // functions the buttons do, so this is enforced in one place - but it is
  // worth a test of its own, because it is the promise the app makes.
  const ctx = fakeApp('en');
  await say(ctx, 'block youtube.com for 60 minutes');
  ctx.config().session.mode = 'strict';
  const stop = await say(ctx, 'stop');
  assert.match(stop.text, /⚠️/);
  assert.ok(ctx.config().session, 'still running');
  const unblock = await say(ctx, 'unblock youtube.com');
  assert.match(unblock.text, /⚠️/);
});

test('the clock reader does not mistake a length for a window', () => {
  assert.deepEqual(A.parseSpan(' block it 9-17 '), { start: '09:00', end: '17:00' });
  assert.deepEqual(A.parseSpan(' 20:30 to 22:00 '), { start: '20:30', end: '22:00' });
  assert.deepEqual(A.parseSpan(' 20-tol 23-ig '), { start: '20:00', end: '23:00' });
  assert.equal(A.parseSpan(' 50 minutes '), null, '50 is not an hour');
  assert.equal(A.parseSpan(' 9-9 '), null, 'a window of nothing is not a window');
  assert.deepEqual(A.parseDays(' hetkoznap '), [1, 2, 3, 4, 5]);
  assert.deepEqual(A.parseDays(' weekend '), [0, 6]);
  assert.deepEqual(A.parseDays(' every day '), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(A.parseDays(' on monday and friday ').sort(), [1, 5]);
  assert.deepEqual(A.parseDays(' nothing about days '), []);
});

test('a sentence about blocking is not a request to restyle the app', () => {
  // "look" and "colour" are ordinary words. Reading them as a style request
  // would mean someone asking for a block gets a new colour scheme instead,
  // and "I look at it too much" is not a rare way to put it.
  const ctx = fakeApp('en');
  for (const [q, want] of [
    ['block youtube.com, I look at it too much', 'block_sites'],
    ['tiltsd a reddit.com-ot, mert sokat nézem', 'block_sites'],
    ['unblock reddit.com, I need to look something up', 'unblock_sites'],
    ['dark theme', 'set_theme'],
    ['change the look to neon', 'set_theme'],
    ['legyen sötét a kinézet', 'set_theme'],
  ]) {
    const r = A.parse(q, 'en', ctx);
    assert.ok(r.handled, q);
    assert.ok(r.calls.some((c) => c.name === want), `${q} → ${r.calls.map((c) => c.name).join()}`);
  }
});

test('nothing the parser produces is a tool that does not exist', async () => {
  // The parser and the executor are two lists of names that have to agree. A
  // name in one and not the other is a command that looks understood and then
  // does nothing at all.
  const ctx = fakeApp('en');
  const sentences = [
    'start 50 min strict focus', 'stop', 'extend 15 min', 'block youtube.com for 2 hours',
    'block Discord', 'unblock youtube.com', 'block reddit.com on weekdays 9-17',
    '30 minutes a day for reddit.com', 'turn off the schedule "x"', 'block the keyword "casino"',
    'lock the "Social media" list', 'safe search on for the "Social media" list',
    'spend 10 earned minutes on the "Games" list', 'dark theme', 'make it look like a forest',
    'what level am I?', 'how much did I focus?', 'what is running?', 'what should I block?',
    'help', 'remember: exams in January', 'forget exams', 'what time is it?', "what's the weather?",
    'grow a pine', 'Christmas look off', 'hide stats from the menu', 'show the island in the menu',
    'indíts 50 perc fókuszt', 'állítsd le', 'hosszabbíts 10 percet', 'tiltsd a tiktokot 1 órára',
    'napi 20 perc az instagram.com-ra', 'hétfőn 9-10 között tiltsd a youtube.com-ot', 'súgó',
    'mit tiltsak?', 'jegyezd meg: januárban vizsgák', 'hány fok van?', 'hányas szinten vagyok?',
  ];
  const seen = new Set();
  for (const q of sentences) {
    for (const lang of ['en', 'hu']) {
      const r = A.parse(q, lang, ctx);
      if (!r.handled) continue;
      for (const c of r.calls) {
        assert.ok(c.name && c.input, `${q}: malformed call ${JSON.stringify(c)}`);
        seen.add(c.name);
        const out = await A.runTool(ctx, c.name, c.input);
        assert.ok(out, `${q}: ${c.name} returned nothing`);
        assert.ok(!(out.error && /unknown tool/i.test(out.error)), `${q}: ${c.name} is not a real tool`);
      }
    }
  }
  assert.ok(seen.size >= 18, `expected most tools to be reachable, got ${[...seen].sort().join(', ')}`);
});

test('every reply line is written for every tool the parser can reach', async () => {
  // A tool with no line of its own answers with an empty string, which reads
  // as the app having silently done nothing.
  const ctx = fakeApp('en');
  const names = ['start_focus', 'extend_focus', 'stop_focus', 'block_sites', 'block_apps', 'unblock_sites',
    'create_schedule', 'set_schedule_enabled', 'set_daily_limit', 'block_keywords', 'set_list_protection',
    'set_theme', 'set_grow', 'get_stats', 'get_level', 'get_status', 'get_time', 'get_advice', 'get_help',
    'remember_about_me', 'customize_app'];
  for (const lang of ['en', 'hu']) {
    for (const name of names) {
      // A plausible successful result for each, so the line is exercised.
      const result = {
        ok: true, until: '18:00', lists: ['A'], list: 'A', added: ['x'], removed: ['x'], grows: 'oak',
        name: 'S', enabled: true, minutesPerDay: 30, kind: 'always', safeSearch: false, openUntil: '18:00',
        earnedMinutesLeft: 5, theme: 'midnight', text: 'something', time: '15:00', date: 'today',
        level: 3, title: 'T', toNextLevel: 10, gems: [{ got: true }], streak: 2, totalFocusHours: 4,
        last7: Array.from({ length: 7 }, () => ({ focusMinutes: 10 })), blocking: null,
      };
      const line = A.reply(lang, [{ name, result }]);
      assert.ok(line && line.trim().length > 2, `${lang}/${name}: no reply line`);
    }
  }
});

test('blocking something is not the same as starting a block', async () => {
  // "block reddit.com" adds it to a list. "block reddit.com for 50 minutes"
  // also starts a session. Mixing those up means either a block that never
  // begins or a session nobody asked for - and the second one is the kind of
  // thing that gets an app uninstalled.
  const ctx = fakeApp('en');
  const r = await say(ctx, 'block reddit.com');
  assert.deepEqual(r.names, ['block_sites']);
  assert.equal(ctx.config().session, null, 'nothing was started');
  const r2 = await say(ctx, 'block 9gag.com for 50 minutes');
  assert.deepEqual(r2.names, ['block_sites', 'start_focus']);
  assert.ok(ctx.config().session, 'and here it was asked for');
  const hu = fakeApp('hu');
  assert.equal((await say(hu, 'tiltsd a tiktok.com-ot')).names.length, 1);
  assert.equal(hu.config().session, null);
});
