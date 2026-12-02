'use strict';
// The assistant: understands what you type and operates the app for you -
// start or extend focus, block sites and apps, build lists, schedules and
// daily limits, change the look and what grows.
//
// It runs here, on this machine. Nothing typed into it is sent anywhere, it
// answers in the same instant with no connection, and there is no key to get
// and no allowance to run out. What it understands is written down below
// rather than guessed at, in English and Hungarian, so what it does is the
// same today and in a year.
//
// Every change goes through runTool, which calls the same functions the
// buttons call - so it can never weaken a locked block, and the rules live in
// one place rather than two.
const GROW = require('../shared/grow');

const MODES = ['flexible', 'patient', 'strict'];
const DAY = { sun: 0, sunday: 0, vasárnap: 0, mon: 1, monday: 1, hétfő: 1, tue: 2, tuesday: 2, kedd: 2, wed: 3, wednesday: 3, szerda: 3, thu: 4, thursday: 4, csütörtök: 4, fri: 5, friday: 5, péntek: 5, sat: 6, saturday: 6, szombat: 6 };

// ------------------------------------------------------------------ helpers

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

function findList(config, ref) {
  if (!ref) return null;
  const r = norm(ref);
  return config.lists.find((l) => l.id === ref) || config.lists.find((l) => norm(l.name) === r)
    || config.lists.find((l) => norm(l.name).includes(r) || r.includes(norm(l.name))) || null;
}

function newId() { return `ai${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }

function fmtTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Short, model-friendly snapshot of the app. */
function status(ctx) {
  const config = ctx.config();
  const ev = ctx.evaluate();
  const st = ctx.stats();
  return {
    now: new Date(ctx.now()).toString(),
    blocking: ev.blocking ? { mode: ev.mode, until: fmtTime(ev.endsAt), because: ev.sources.map((s) => `${s.type}${s.name ? `: ${s.name}` : ''}`), sites: ev.sites.length, apps: ev.apps.length } : null,
    session: config.session && config.session.endsAt > ctx.now() ? { until: fmtTime(config.session.endsAt), mode: config.session.mode, goal: config.session.goal || '' } : null,
    lists: config.lists.map((l) => ({ id: l.id, name: l.name, sites: l.sites.slice(0, 40), parts: (l.paths || []).slice(0, 20), apps: (l.apps || []).map((a) => a.name).slice(0, 40), keywords: (l.keywords || []).slice(0, 20), dailyLimitMin: l.limitMin || 0, onlyTheseSites: Boolean(l.allowOnly), kind: l.always ? 'always' : l.earn ? 'earn' : 'normal', safeSearch: Boolean(l.safe), openUntil: (config.passes || {})[l.id] > ctx.now() ? fmtTime(config.passes[l.id]) : undefined })),
    earnedMinutes: ctx.wallet ? ctx.wallet() : undefined,
    coolDownHours: config.settings.coolDownH || 0,
    schedules: config.schedules.map((s) => ({ name: s.name, days: s.days, start: s.start, end: s.end, mode: s.mode, enabled: s.enabled, lists: s.listIds.map((id) => (config.lists.find((l) => l.id === id) || {}).name).filter(Boolean) })),
    usualLists: config.settings.defaultListIds.map((id) => (config.lists.find((l) => l.id === id) || {}).name).filter(Boolean),
    today: { focusMinutes: st.todayMinutes, blocks: st.todayBlocks, streakDays: st.streak, totalFocusHours: st.totalHours },
    grows: config.settings.growOn === false ? 'nothing' : config.settings.growItem,
    websiteBlockingInstalled: ctx.helperInstalled ? ctx.helperInstalled() : null,
    hasPin: Boolean(config.settings.pinHash),
    theme: config.settings.theme,
  };
}

function cleanSites(ctx, raw) {
  const sites = [];
  const paths = [];
  const bad = [];
  for (const s of (Array.isArray(raw) ? raw : [raw]).slice(0, 200)) {
    const r = ctx.normalizeRule(String(s || ''));
    if (r && r.path) paths.push(r.path);
    else if (r && r.site) sites.push(r.site);
    else bad.push(String(s).slice(0, 60));
  }
  return { sites, paths, bad };
}

function resolveApps(ctx, names) {
  const known = ctx.knownApps ? ctx.knownApps() : [];
  const found = [];
  const missing = [];
  for (const n of (names || []).slice(0, 60)) {
    const q = norm(n);
    const hit = known.find((a) => norm(a.name) === q) || known.find((a) => norm(a.name).startsWith(q) || q.startsWith(norm(a.name)));
    if (hit) found.push({ name: hit.name, mac: hit.mac || [], win: hit.win || [], ...(hit.android ? { android: hit.android } : {}) });
    else missing.push(n);
  }
  return { found, missing };
}

function ensureList(config, ref, lang) {
  const l = findList(config, ref);
  if (l) return { lists: config.lists, list: l, created: false };
  const name = ref && !/^ai/.test(ref) ? String(ref).slice(0, 60) : (lang === 'hu' ? 'AI tiltólista' : 'Blocked by AI');
  const list = { id: newId(), name, emoji: '⛔', sites: [], paths: [], apps: [] };
  return { lists: [...config.lists, list], list, created: true };
}

// ------------------------------------------------------------------ tool runner

/**
 * Runs one tool call. ctx gives access to the app:
 * { lang, now(), config(), evaluate(), stats(), startSession(o), stopAll(), extendSession(m),
 *   applyConfigChange(partial) → {ok, error}, normalizeRule(raw) → {site}|{path}|null,
 *   knownApps(), helperInstalled(), makeTheme(describe) → Promise<theme> }
 */
async function runTool(ctx, name, input = {}) {
  const config = ctx.config();
  const lang = ctx.lang;
  const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
  switch (name) {
    case 'get_status': return status(ctx);
    case 'get_stats': {
      const st = ctx.stats();
      return { last7: st.last7.map((d) => ({ day: d.day, focusMinutes: d.minutes, blocks: d.blocks })), streak: st.streak, totalFocusHours: st.totalHours, mostBlocked: st.top, forest: st.garden ? { grown: st.garden.grown, withered: st.garden.withered, today: st.garden.today } : null, devices: st.devices || 1 };
    }
    case 'start_focus': {
      const ids = (input.lists && input.lists.length ? input.lists.map((r) => findList(config, r)).filter(Boolean).map((l) => l.id) : config.settings.defaultListIds);
      const listIds = ids.length ? [...new Set(ids)] : config.lists.slice(0, 2).map((l) => l.id);
      const mode = MODES.includes(input.mode) ? input.mode : config.settings.defaultMode || 'flexible';
      const r = ctx.startSession({ listIds, minutes: input.minutes || config.settings.defaultMinutes || 50, mode, pomodoro: input.pomodoro && input.pomodoro.work ? input.pomodoro : null, goal: input.goal || '' });
      if (!r.ok) return fail(r.error === 'active' ? 'A focus session is already running — use extend_focus.' : r.error || 'could not start');
      const s = ctx.config().session;
      return { ok: true, until: fmtTime(s.endsAt), mode: s.mode, lists: listIds.map((id) => (config.lists.find((l) => l.id === id) || {}).name), grows: s.grow || null };
    }
    case 'extend_focus': {
      const r = ctx.extendSession(input.minutes || 15);
      return r.ok ? { ok: true, until: fmtTime(ctx.config().session.endsAt) } : fail('No focus session is running.');
    }
    case 'stop_focus': {
      const ev = ctx.evaluate();
      if (!ev.sources.length) return { ok: true, note: 'Nothing was running.' };
      if (ev.mode !== 'flexible') return fail(`This block is ${ev.mode}. It can only be stopped by the user in the app (${ev.mode === 'patient' ? 'after a short wait' : 'not before it ends, except via the emergency exit'}). Do not try to work around this.`);
      if (config.settings.pinHash) return fail('A PIN protects stopping. The user must stop it in the app with their PIN.');
      ctx.stopAll();
      return { ok: true };
    }
    case 'block_sites': {
      const { sites, paths, bad } = cleanSites(ctx, input.sites);
      if (!sites.length && !paths.length) return fail('No valid website addresses.', { invalid: bad });
      const { lists, list, created } = ensureList(config, input.list, lang);
      const next = lists.map((l) => (l.id === list.id ? { ...l, sites: [...new Set([...(l.sites || []), ...sites])], paths: l.allowOnly ? l.paths || [] : [...new Set([...(l.paths || []), ...paths])] } : l));
      const r = ctx.applyConfigChange({ lists: next });
      return r.ok ? { ok: true, list: list.name, createdList: created, added: [...sites, ...paths], invalid: bad, note: list.allowOnly ? 'This is an "only these sites" list: these sites are now ALLOWED, not blocked.' : undefined } : fail(r.error);
    }
    case 'unblock_sites': {
      const { sites, paths } = cleanSites(ctx, input.sites);
      const drop = new Set([...sites, ...paths]);
      const target = input.list ? findList(config, input.list) : null;
      const next = config.lists.map((l) => (!target || l.id === target.id ? { ...l, sites: l.sites.filter((s) => !drop.has(s)), paths: (l.paths || []).filter((p) => !drop.has(p)) } : l));
      const r = ctx.applyConfigChange({ lists: next });
      return r.ok ? { ok: true, removed: [...drop] } : fail(r.error === 'locked' ? 'A locked block is using these sites — they can be removed after it ends.' : r.error === 'pin' ? 'A PIN is set: the user must remove them in the app.' : r.error);
    }
    case 'block_apps': {
      const { found, missing } = resolveApps(ctx, input.apps);
      if (!found.length) return fail('None of these apps are installed or known.', { missing });
      const { lists, list, created } = ensureList(config, input.list, lang);
      const next = lists.map((l) => {
        if (l.id !== list.id) return l;
        const have = new Set((l.apps || []).map((a) => norm(a.name)));
        return { ...l, apps: [...(l.apps || []), ...found.filter((a) => !have.has(norm(a.name)))] };
      });
      const r = ctx.applyConfigChange({ lists: next });
      return r.ok ? { ok: true, list: list.name, createdList: created, added: found.map((a) => a.name), missing } : fail(r.error);
    }
    case 'create_list': {
      const { sites, paths, bad } = cleanSites(ctx, input.sites || []);
      const { found, missing } = resolveApps(ctx, input.apps || []);
      const list = { id: newId(), name: String(input.name || 'List').slice(0, 60), emoji: input.emoji && [...String(input.emoji)].length <= 2 ? String(input.emoji) : '⛔', sites, paths: input.allow_only ? [] : paths, apps: found, allowOnly: Boolean(input.allow_only) };
      const r = ctx.applyConfigChange({ lists: [...config.lists, list] });
      return r.ok ? { ok: true, id: list.id, name: list.name, sites: sites.length + paths.length, apps: found.map((a) => a.name), missingApps: missing, invalid: bad } : fail(r.error);
    }
    case 'create_schedule': {
      const ids = (input.lists || []).map((r) => findList(config, r)).filter(Boolean).map((l) => l.id);
      if (!ids.length) return fail('Unknown lists. Use names from get_status.');
      const days = [...new Set((input.days || []).map(Number).filter((d) => d >= 0 && d <= 6))];
      const hm = /^([01]?\d|2[0-3]):([0-5]\d)$/;
      if (!days.length || !hm.test(input.start || '') || !hm.test(input.end || '')) return fail('Need days 0-6 and HH:MM times.');
      const pad = (x) => x.replace(/^(\d):/, '0$1:');
      const sch = { id: newId(), name: String(input.name || 'Schedule').slice(0, 60), listIds: ids, days, start: pad(input.start), end: pad(input.end), mode: MODES.includes(input.mode) ? input.mode : 'patient', enabled: true };
      const r = ctx.applyConfigChange({ schedules: [...config.schedules, sch] });
      return r.ok ? { ok: true, name: sch.name } : fail(r.error);
    }
    case 'set_schedule_enabled': {
      const q = norm(input.schedule);
      const sch = config.schedules.find((s) => s.id === input.schedule || norm(s.name) === q) || config.schedules.find((s) => norm(s.name).includes(q));
      if (!sch) return fail('Unknown schedule.');
      const r = ctx.applyConfigChange({ schedules: config.schedules.map((s) => (s.id === sch.id ? { ...s, enabled: Boolean(input.enabled) } : s)) });
      return r.ok ? { ok: true, name: sch.name, enabled: Boolean(input.enabled) } : fail(r.error === 'locked' ? 'It is part of a locked block right now.' : r.error);
    }
    case 'set_daily_limit': {
      const l = findList(config, input.list);
      if (!l) return fail('Unknown list.');
      const minutes = Math.max(0, Math.min(600, Math.round(Number(input.minutes) || 0)));
      const r = ctx.applyConfigChange({ lists: config.lists.map((x) => (x.id === l.id ? { ...x, limitMin: minutes } : x)) });
      return r.ok ? { ok: true, list: l.name, minutesPerDay: minutes } : fail(r.error);
    }
    case 'set_list_protection': {
      const l = findList(config, input.list);
      if (!l) return fail('Unknown list.');
      const kind = ['always', 'earn', 'normal'].includes(input.kind) ? input.kind : (l.always ? 'always' : l.earn ? 'earn' : 'normal');
      const patch = { always: kind === 'always', earn: kind === 'earn', ...(typeof input.safe_search === 'boolean' ? { safe: input.safe_search } : {}) };
      const r = ctx.applyConfigChange({ lists: config.lists.map((x) => (x.id === l.id ? { ...x, ...patch } : x)) });
      if (!r.ok) return fail(r.error === 'pin' ? 'A PIN protects always-on lists: the user must change this in the app.' : r.error === 'cooldown' ? `Cool-down: the user must start the ${config.settings.coolDownH} h countdown in the app first.` : r.error);
      return { ok: true, list: l.name, kind, safeSearch: typeof input.safe_search === 'boolean' ? input.safe_search : Boolean(l.safe) };
    }
    case 'block_keywords': {
      const words = ctx.cleanKeywords ? ctx.cleanKeywords(input.keywords || []) : [];
      if (!words.length) return fail('No valid keywords (3-40 letters or digits).');
      const { lists, list, created } = ensureList(config, input.list, lang);
      const r = ctx.applyConfigChange({ lists: lists.map((l) => (l.id === list.id ? { ...l, keywords: [...new Set([...(l.keywords || []), ...words])] } : l)) });
      return r.ok ? { ok: true, list: list.name, createdList: created, added: words } : fail(r.error);
    }
    case 'spend_earned_minutes': {
      const l = findList(config, input.list);
      if (!l || !l.earn) return fail('That is not an "earn" list.');
      if (!ctx.spendEarned) return fail('Not available here.');
      const r = ctx.spendEarned(l.id, Math.max(0, Math.min(120, Math.round(Number(input.minutes) || 0))));
      if (!r.ok) return fail(r.error === 'balance' ? `Not enough earned minutes (has ${ctx.wallet ? ctx.wallet() : 0}).` : r.error);
      const until = (ctx.config().passes || {})[l.id];
      return { ok: true, list: l.name, openUntil: until ? fmtTime(until) : null, earnedMinutesLeft: ctx.wallet ? ctx.wallet() : undefined };
    }
    case 'get_weather': {
      if (!ctx.weather) return fail('Weather is not available here.');
      try { return { ok: true, ...(await ctx.weather(String(input.place || '').slice(0, 60))) }; } catch (e) { return fail(e && e.message === 'notfound' ? 'Place not found.' : 'Could not reach the weather service.'); }
    }
    case 'get_time': {
      const d = new Date(ctx.now());
      let tz = '';
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { tz = ''; }
      return { ok: true, time: fmtTime(ctx.now()), date: d.toISOString().slice(0, 10), weekday: d.getDay(), timeZone: tz, local: d.toString() };
    }
    case 'customize_app': {
      const st = config.settings;
      const hidden = new Set(st.hiddenNav || []);
      for (const m of input.hide_menu || []) hidden.add(m);
      for (const m of input.show_menu || []) hidden.delete(m);
      const patch = { hiddenNav: [...hidden] };
      if (input.season) patch.season = input.season;
      if (input.blocked_apps) patch.appAction = input.blocked_apps;
      if (input.assistant_name) patch.aiName = String(input.assistant_name).slice(0, 20);
      if (input.assistant_tone) patch.aiTone = input.assistant_tone;
      if (typeof input.city === 'string') patch.aiCity = input.city.slice(0, 60);
      const r = ctx.applyConfigChange({ settings: patch });
      if (!r.ok) return fail(r.error);
      const after = ctx.config().settings;
      return { ok: true, hiddenMenu: after.hiddenNav, season: after.season, blockedApps: after.appAction, assistantName: after.aiName, tone: after.aiTone, city: after.city };
    }
    case 'remember_about_me': {
      const note = String(input.note || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!note) return fail('Empty note.');
      const cur = String(config.settings.aiAbout || '');
      let lines = cur.split('\n').map((x) => x.trim()).filter(Boolean);
      if (input.forget) lines = lines.filter((x) => !x.toLowerCase().includes(note.toLowerCase()));
      else if (!lines.some((x) => x.toLowerCase() === note.toLowerCase())) lines.push(note);
      let text = lines.join('\n');
      while (text.length > 600 && lines.length > 1) { lines.shift(); text = lines.join('\n'); }
      const r = ctx.applyConfigChange({ settings: { aiAbout: text } });
      return r.ok ? { ok: true, notes: lines } : fail(r.error);
    }
    case 'get_advice': return { ok: true, text: adviceText(ctx) };
    case 'get_help': return { ok: true, text: helpText(lang) };
    case 'get_level': {
      const lv = ctx.levels ? ctx.levels() : null;
      if (!lv) return fail('Not available.');
      return { ok: true, level: lv.level, title: lv.title, xp: lv.xp, toNextLevel: lv.need - lv.into, nextTitle: lv.nextTitle, nextTitleAtLevel: lv.nextBandAt, gems: lv.gems.map((g) => ({ name: g.name, got: g.got, how: g.desc })) };
    }
    case 'set_grow': {
      if (input.item === 'none') { ctx.applyConfigChange({ settings: { growOn: false } }); return { ok: true }; }
      const item = GROW.BY_ID[input.item];
      if (!item) return fail('Unknown item.');
      const hours = Number(ctx.stats().totalHours) || 0;
      if (item.unlockH > hours) return fail(`Locked: unlocks at ${item.unlockH} h of total focus (now ${hours} h).`);
      ctx.applyConfigChange({ settings: { growOn: true, growItem: item.id } });
      return { ok: true, grows: item.name[lang] || item.name.en };
    }
    case 'set_theme': {
      if (input.describe && ctx.makeTheme) {
        const th = await ctx.makeTheme(String(input.describe).slice(0, 200));
        if (!th) return fail('Could not make a style.');
        const r = ctx.applyConfigChange({ customThemes: [th, ...(config.customThemes || []).filter((x) => x.id !== th.id)].slice(0, 24), settings: { theme: `custom:${th.id}` } });
        return r.ok ? { ok: true, theme: th.name } : fail(r.error);
      }
      if (!['midnight', 'daylight', 'crt', 'onebit', 'vapor'].includes(input.theme)) return fail('Unknown theme.');
      ctx.applyConfigChange({ settings: { theme: input.theme } });
      return { ok: true, theme: input.theme };
    }
    default: return fail(`Unknown tool ${name}`);
  }
}

// ------------------------------------------------------------------ system prompt

const TONES = {
  friendly: 'Be warm, direct and decisive — like a smart friend who wants them to succeed.',
  brief: 'Be very brief: short sentences, no small talk, straight to the point.',
  coach: 'Be an encouraging but firm coach: name the next concrete step, hold them to their goals, celebrate wins.',
  funny: 'Be playful and a little funny (light jokes, never sarcastic about their struggles), while still being genuinely helpful.',
  formal: 'Be polite and professional, a little more formal.',
};

function parseMinutes(t) {
  let m = /(\d+(?:[.,]\d+)?)\s*(?:h\b|hr|hrs|hour|hours|ora|oras|orara|orat|oraig)/.exec(t);
  if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * 60);
  m = /(\d+)\s*(?:m\b|min|mins|minute|minutes|perc|perces|percre|percig)/.exec(t);
  if (m) return Number(m[1]);
  m = /\b(egy|ket|kett|ketto|harom|negy|one|two|three|four|an|half)\s+(?:h\b|hour|hours|ora|orara|oras)/.exec(t);
  if (m) return Math.round(NUM_WORDS[m[1]] * 60);
  if (/\bfel ora|half an hour|half hour/.test(t)) return 30;
  return null;
}

function parseMode(t) {
  if (/strict|locked|zarolt|szigoru|nem lehet leallit|cant stop|can't stop/.test(t)) return 'strict';
  if (/patient|turelmes/.test(t)) return 'patient';
  if (/flexible|laza/.test(t)) return 'flexible';
  return null;
}

function siteTokens(raw, apps = []) {
  const out = [];
  const re = /\b((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s,;]*)?)/gi;
  let m;
  while ((m = re.exec(raw))) out.push(m[1].replace(/[.,;:!?)]+$/, ''));
  // Bare well-known names ("block youtube"). A guess, and a good one - except
  // where the same word is an app that is actually installed here, in which
  // case the app is what was meant and guessing a domain too would block a
  // website nobody mentioned.
  const names = { youtube: 'youtube.com', reddit: 'reddit.com', tiktok: 'tiktok.com', instagram: 'instagram.com', facebook: 'facebook.com', twitter: 'x.com', netflix: 'netflix.com', twitch: 'twitch.tv', discord: 'discord.com', '9gag': '9gag.com', linkedin: 'linkedin.com', pinterest: 'pinterest.com', snapchat: 'snapchat.com' };
  const claimed = new Set(apps.flatMap((a) => norm(a).split(/\s+/)));
  const low = norm(raw);
  for (const [k, v] of Object.entries(names)) {
    if (claimed.has(k)) continue;
    if (new RegExp(`\\b${k}`).test(low) && !out.some((x) => x.includes(k))) out.push(v);
  }
  return out;
}

/**
 * Understands a handful of commands without an AI connection.
 * Returns { handled, reply, calls:[{name,input}] } — calls are run by the caller.
 */
const PLACE_STOP = new Set(['milyen', 'hogyan', 'mennyien', 'holnap', 'holnapután', 'reggel', 'este', 'ma', 'most', 'itt', 'otthon', 'kint', 'bent', 'hétvégén', 'hétfőn', 'kedden', 'szerdán', 'csütörtökön', 'pénteken', 'szombaton', 'vasárnap', 'délután', 'éjjel', 'éjszaka', 'nálunk', 'mennyien']);
/** "…in London", "…Debrecenben", "Budapesten…" → the city (or '' for "here"). */
function weatherPlace(text) {
  const raw = String(text || '');
  const en = /\b(?:in|at|for)\s+([A-Za-zÀ-ž][\p{L} .'-]{1,40}?)\s*(?:today|tomorrow|now|this week)?[?.!]*\s*$/u.exec(raw);
  if (en && !/^(the|today|tomorrow|here|my area)$/i.test(en[1].trim())) return en[1].trim();
  for (const m of raw.matchAll(/(?:^|[^\p{L}])(\p{Lu}[\p{L}-]{1,30}?)(ban|ben|on|en|ön|n)(?![\p{L}])/gu)) {
    const word = (m[1] + m[2]).toLowerCase();
    if (!PLACE_STOP.has(word)) return m[1];
  }
  return '';
}

/**
 * Works out what the person meant, from what they typed.
 *
 * Written as rules rather than guessed at, which has two consequences worth
 * being honest about: it understands a list of things rather than anything at
 * all, and what it understands it understands the same way every time, with no
 * connection, no key and no waiting. Where it does not understand, it says so
 * and says what it does know - see notUnderstood.
 *
 * Returns the calls to make. It decides nothing itself: runTool does the work,
 * through the same rules as the buttons.
 */
function parse(text, lang, ctx) {
  const hu = lang === 'hu';
  const t = ` ${norm(text)} `;
  // Read before the sites, because a word that names an app this machine has
  // installed should not also be guessed into a domain: "block Discord" means
  // the app, "block reddit" means the site, and the difference is whether the
  // word is an app that exists here.
  const apps = appTokens(text, ctx);
  const sites = siteTokens(text, apps);
  const minutes = parseMinutes(t);
  const mode = parseMode(t);
  const days = parseDays(t);
  const span = parseSpan(t);
  const growHit = GROW.CATALOG.find((c) => t.includes(` ${norm(c.name.en)}`) || t.includes(` ${norm(c.name.hu)}`) || t.includes(` ${c.id}`));
  const aiList = hu ? 'Asszisztens tiltólista' : 'Blocked by assistant';

  // --- questions about the world, answered by a public service, not a model
  if (/\b(weather|temperature|forecast|idojaras|hany fok|homerseklet|esik|esni fog|havazik|rain|snow|hideg|meleg|ido lesz|milyen (az )?ido)\b/.test(t) || /hany fok/.test(t)) {
    return { handled: true, calls: [{ name: 'get_weather', input: { place: weatherPlace(text) } }] };
  }
  if (/\b(what time|hany ora|mennyi az ido|milyen nap van|what day|datum|date today)\b/.test(t)) return { handled: true, calls: [{ name: 'get_time', input: {} }] };

  // --- "what should I do?" - the one question worth answering from their own
  // history rather than from advice that would fit anybody
  if (/\b(what should i|mit (tiltsak|javasolsz|kellene|csinaljak)|javaslat|suggest|advice|tanacs|tipp|help me focus|hol allok)\b/.test(t)) {
    return { handled: true, calls: [{ name: 'get_advice', input: {} }] };
  }
  if (/^\s*(help|segitseg|sugo|mit tudsz|what can you do|commands|parancsok)\s*[?!.]*\s*$/.test(norm(text))) {
    return { handled: true, calls: [{ name: 'get_help', input: {} }] };
  }
  // Things it could never work out by watching, and which change what it
  // should suggest: a deadline, a habit, what they are trying to do.
  const remember = /\b(?:remember|jegyezd meg|tudd rolam|tudd, hogy)\b[:,]?\s*(.{3,200})$/i.exec(String(text).trim());
  if (remember) return { handled: true, calls: [{ name: 'remember_about_me', input: { note: remember[1].trim() } }] };
  const forget = /\b(?:forget|felejtsd el)\b[:,]?\s*(.{2,100})$/i.exec(String(text).trim());
  if (forget) return { handled: true, calls: [{ name: 'remember_about_me', input: { note: forget[1].trim(), forget: true } }] };

  // --- the look
  if (/(karacsony|christmas|xmas|unnepi|holiday)/.test(t) && /\b(ki|off|kapcsold ki|tuntesd el|disable|be|on|kapcsold be|enable)\b/.test(t)) {
    const off = /\b(ki|off|kapcsold ki|tuntesd el|disable)\b/.test(t);
    return { handled: true, calls: [{ name: 'customize_app', input: { season: off ? 'off' : 'on' } }] };
  }
  const NAMED_THEME = [['midnight', /\b(midnight|dark|sotet|ejfel)\b/], ['daylight', /\b(daylight|light|vilagos|napfeny)\b/], ['crt', /\b(crt|retro|terminal)\b/], ['onebit', /\b(onebit|one bit|mono|monokrom)\b/], ['vapor', /\b(vapor|vaporwave|neon)\b/]];
  // "look" and "colour" are words people use while talking about anything, so
  // a sentence that is plainly about blocking something is not a request to
  // restyle the app - "block youtube.com, I look at it too much" is the case
  // that matters, and it is not a rare way to put it.
  const blockish = /\b(block|tilt|blokk|letilt|zard le|unblock|enged|oldd fel)/.test(t) || sites.length > 0 || apps.length > 0;
  if (!blockish && /\b(theme|tema|skin|kinezet|look|szin|colour|color)\b/.test(t)) {
    const named = NAMED_THEME.find(([, re]) => re.test(t));
    if (named) return { handled: true, calls: [{ name: 'set_theme', input: { theme: named[0] } }] };
    // Anything else is a description: the look is built from the words
    // themselves, here, in the same instant.
    const describe = String(text).replace(/\b(theme|tema|skin|kinezet|look|legyen|csinalj|make|set|the|a|az|egy)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (describe.length >= 3) return { handled: true, calls: [{ name: 'set_theme', input: { describe } }] };
  }

  const MENU = [['lists', /\b(list|lists|lista|listak|listakat)\b/], ['schedules', /\b(schedule|schedules|idozites|idoziteseket|idozitest)\b/], ['stats', /\b(stat|stats|statisztika|statisztikat)\b/], ['island', /\b(island|sziget|szigetet|level|szint)\b/], ['ranks', /\b(rank|ranks|leaderboard|ranglista|ranglistat)\b/]];
  if (/\b(hide|remove from menu|rejtsd|tuntesd el|vedd ki|show|mutasd|tedd vissza)\b/.test(t) && MENU.some(([, re]) => re.test(t))) {
    const ids = MENU.filter(([, re]) => re.test(t)).map(([id]) => id);
    const show = /\b(show|mutasd|tedd vissza)\b/.test(t);
    return { handled: true, calls: [{ name: 'customize_app', input: show ? { show_menu: ids } : { hide_menu: ids } }] };
  }

  // --- a daily allowance, before the plain block rule gets to it
  if (/\b(napi|per day|a day|daily|limit|keret)\b/.test(t) && minutes && (sites.length || /\b(list|lista)\b/.test(t))) {
    // An allowance for a site they already have in a list belongs on that
    // list. Putting it on a fresh one would read as done and change nothing,
    // because the list that is actually used is the other one.
    const existing = sites.length ? listWithSite(ctx, sites) : null;
    const list = existing || (sites.length ? aiList : listRef(text));
    const calls = (sites.length && !existing) ? [{ name: 'block_sites', input: { sites, list } }] : [];
    calls.push({ name: 'set_daily_limit', input: { list, minutes } });
    return { handled: true, calls };
  }

  // --- a schedule: days and a from-to time make it a schedule, not a session
  if (span && (sites.length || listRef(text)) && /\b(every|minden|hetkoznap|weekday|weekend|hetvege|schedule|idozit|automatikusan|automatic)\b|\d{1,2}\s*[:.]?\d{0,2}\s*(-|to|tol|ig)/.test(t)) {
    const list = sites.length ? aiList : listRef(text);
    const calls = sites.length ? [{ name: 'block_sites', input: { sites, list } }] : [];
    calls.push({ name: 'create_schedule', input: {
      name: hu ? `${span.start}-${span.end}` : `${span.start}-${span.end}`,
      days: days.length ? days : [0, 1, 2, 3, 4, 5, 6],
      start: span.start,
      end: span.end,
      lists: [list],
      mode: mode || 'patient',
    } });
    return { handled: true, calls };
  }
  if (/\b(schedule|idozites|idozitest)\b/.test(t) && /\b(off|ki|kapcsold ki|disable|stop|on|be|kapcsold be|enable)\b/.test(t)) {
    const on = /\b(on|be|kapcsold be|enable)\b/.test(t) && !/\b(off|ki|kapcsold ki|disable)\b/.test(t);
    const ref = scheduleRef(text);
    if (ref) return { handled: true, calls: [{ name: 'set_schedule_enabled', input: { schedule: ref, enabled: on } }] };
  }

  // --- words rather than addresses
  if (/\b(keyword|keywords|kulcsszo|kulcsszavak|szot|word)\b/.test(t)) {
    const words = quoted(text);
    if (words.length) return { handled: true, calls: [{ name: 'block_keywords', input: { keywords: words, list: aiList } }] };
  }

  // --- protection
  if (/\b(lock|zarold|vedd? le|always on|allandoan|mindig)\b/.test(t) && listRef(text)) {
    return { handled: true, calls: [{ name: 'set_list_protection', input: { list: listRef(text), kind: 'always' } }] };
  }
  if (/\b(safe ?search|biztonsagos kereses)\b/.test(t) && listRef(text)) {
    const off = /\b(off|ki|kapcsold ki|disable)\b/.test(t);
    return { handled: true, calls: [{ name: 'set_list_protection', input: { list: listRef(text), safe_search: !off } }] };
  }
  if (/\b(earned|kiérdemelt|kierdemelt|jutalom|spend|hasznalj el)\b/.test(t) && minutes && listRef(text)) {
    return { handled: true, calls: [{ name: 'spend_earned_minutes', input: { list: listRef(text), minutes } }] };
  }

  // --- the session itself
  if (/\b(level\w*|szint\w*|xp|achievement\w*|gems?|kristaly\w*)\b/.test(t) && !sites.length) return { handled: true, calls: [{ name: 'get_level', input: {} }] };
  if (/\b(stop|leallit|allitsd le|kapcsold ki|vege a tiltas)/.test(t) && !sites.length) return { handled: true, calls: [{ name: 'stop_focus', input: {} }] };
  if (/\b(extend|hosszabbit|meghosszabbit|meg \d+|\+\s*\d+)/.test(t) && minutes) return { handled: true, calls: [{ name: 'extend_focus', input: { minutes } }] };
  if (/\b(unblock|enged|oldd fel|vedd le|torold)\b/.test(t) && sites.length) return { handled: true, calls: [{ name: 'unblock_sites', input: { sites } }] };

  // --- apps are named, not addressed: "block Discord" means the app
  if (/\b(block|tilt|blokk|letilt|zard le)/.test(t) && (sites.length || apps.length)) {
    const calls = [];
    if (sites.length) calls.push({ name: 'block_sites', input: { sites, list: aiList } });
    if (apps.length) calls.push({ name: 'block_apps', input: { apps, list: aiList } });
    if (minutes) calls.push({ name: 'start_focus', input: { minutes, mode: mode || undefined, lists: [aiList] } });
    return { handled: true, calls };
  }
  if (/\b(start|indits|kezd|fokusz|focus|pomodoro|tanul|study|dolgoz|work)/.test(t) && (minutes || /pomodoro|indits|start/.test(t))) {
    const pomo = /pomodoro/.test(t);
    return { handled: true, calls: [{ name: 'start_focus', input: { minutes: minutes || undefined, mode: mode || undefined, pomodoro: pomo ? { work: 25, brk: 5, cycles: minutes ? Math.max(1, Math.round(minutes / 30)) : 4 } : undefined } }] };
  }
  if (growHit && /\b(grow|build|nojon|novessz|epits|epuljon|legyen)/.test(t)) return { handled: true, calls: [{ name: 'set_grow', input: { item: growHit.id } }] };
  if (/\b(stat|mennyit|how much|how long|streak|sorozat|fokuszaltam|focused)/.test(t)) return { handled: true, calls: [{ name: 'get_stats', input: {} }] };
  if (/\b(status|mi fut|what is running|allapot)/.test(t)) return { handled: true, calls: [{ name: 'get_status', input: {} }] };
  return { handled: false };
}

const DAY_SETS = [
  [/\b(hetkoznap\w*|weekday\w*|munkanap\w*)\b/, [1, 2, 3, 4, 5]],
  [/\b(hetvege\w*|weekend\w*)\b/, [0, 6]],
  [/\b(every ?day|minden ?nap|naponta|daily|napi)\b/, [0, 1, 2, 3, 4, 5, 6]],
];

/** Which days a schedule means. Named days win over a set; empty means "unsaid". */
function parseDays(t) {
  // The text arrives stripped of accents, so the day names have to be too, or
  // "hétfőn" never matches "hétfő" and every schedule silently becomes daily.
  const named = Object.entries(DAY)
    .filter(([word]) => new RegExp(`\\b${norm(word)}`).test(t))
    .map(([, n]) => n);
  if (named.length) return [...new Set(named)];
  const set = DAY_SETS.find(([re]) => re.test(t));
  return set ? set[1] : [];
}

/**
 * A from-to time: "9-17", "9:00 to 17:30", "20-tol 23-ig". Two clock times are
 * what makes something a schedule rather than a session - "50 minutes" is a
 * length, "9 to 5" is a window.
 */
function parseSpan(t) {
  const m = /\b([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s*(?:-|–|to|tol|tól|ig|until|es|and)+\s*([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\b/.exec(t);
  if (!m) return null;
  const pad = (h, mi) => `${String(Number(h)).padStart(2, '0')}:${mi || '00'}`;
  const start = pad(m[1], m[2]);
  const end = pad(m[3], m[4]);
  if (start === end) return null;
  return { start, end };
}

/** The name of a list that already holds one of these sites, if any. */
function listWithSite(ctx, sites) {
  const config = ctx && ctx.config ? ctx.config() : null;
  if (!config) return null;
  const want = sites.map((x) => norm(x));
  const hit = (config.lists || []).find((l) => (l.sites || []).some((x) => want.includes(norm(x)))
    || (l.paths || []).some((x) => want.includes(norm(x))));
  return hit ? hit.name : null;
}

/** A list the person named in quotes or after "list"/"lista". */
function listRef(text) {
  const q = quoted(text);
  if (q.length) return q[0];
  const m = /\b(?:list|lista|listat|listát)\s+([\p{L}\p{N} -]{2,40})/iu.exec(String(text));
  return m ? m[1].trim() : null;
}

function scheduleRef(text) {
  const q = quoted(text);
  if (q.length) return q[0];
  const m = /\b(?:schedule|idozites|idozitest|idozitesem)\s+([\p{L}\p{N} -]{2,40})/iu.exec(String(text));
  return m ? m[1].trim() : null;
}

/** Anything the person put in quotes - the plain way to name something exactly. */
function quoted(text) {
  return [...String(text).matchAll(/["'“”„]([^"'“”„]{2,40})["'“”„]/g)].map((m) => m[1].trim()).filter(Boolean);
}

/**
 * App names in the sentence - but only ones this machine actually knows,
 * matched against its installed apps and the presets. Guessing from the words
 * alone would mean "block the noise" trying to close an app called Noise, and
 * worse: claiming the sentence was understood and then failing, instead of
 * letting the rules below have a go at it.
 */
function appTokens(text, ctx) {
  const known = (ctx && ctx.knownApps) ? ctx.knownApps() : [];
  if (!known.length) return [];
  const words = norm(text).split(/[^\p{L}\p{N}+-]+/u).filter((w) => w.length >= 3);
  const exact = new Set(known.map((a) => norm(a.name)));
  const names = [];
  // Longest first, so "Visual Studio Code" wins over "Code", and a word only
  // counts once.
  for (let i = 0; i < words.length; i += 1) {
    let took = 0;
    for (const span of [3, 2, 1]) {
      const q = words.slice(i, i + span).join(' ');
      if (!q || names.includes(q)) continue;
      // A single word may also carry a suffix, which Hungarian does constantly
      // ("Steamet", "Discordon"). Only for names long enough that a prefix
      // match means something.
      const hit = exact.has(q)
        || (span === 1 && q.length >= 4 && [...exact].some((n) => n.length >= 4 && q.startsWith(n)));
      if (hit) {
        names.push(span === 1 && !exact.has(q) ? [...exact].find((n) => n.length >= 4 && q.startsWith(n)) : q);
        took = span;
        break;
      }
    }
    if (took) i += took - 1;
  }
  return names;
}

/** What to show the person after the calls have run. */
function reply(lang, results) {
  const hu = lang === 'hu';
  const lines = [];
  for (const { name, result: r } of results) {
    if (!r || r.ok === false) { lines.push(`⚠️ ${r && r.error ? r.error : (hu ? 'Nem sikerült.' : 'That didn\'t work.')}`); continue; }
    if (name === 'start_focus') lines.push(hu ? `✅ Fókusz elindítva **${r.until}**-ig (${r.lists.join(', ')}).` : `✅ Focus started until **${r.until}** (${r.lists.join(', ')}).`);
    else if (name === 'extend_focus') lines.push(hu ? `✅ Meghosszabbítva **${r.until}**-ig.` : `✅ Extended until **${r.until}**.`);
    else if (name === 'stop_focus') lines.push(hu ? '✅ Leállítva.' : '✅ Stopped.');
    else if (name === 'block_sites') lines.push(hu ? `✅ Tiltva: ${r.added.join(', ')} (lista: ${r.list}).` : `✅ Blocked: ${r.added.join(', ')} (list: ${r.list}).`);
    else if (name === 'unblock_sites') lines.push(hu ? `✅ Levéve: ${r.removed.join(', ')}.` : `✅ Removed: ${r.removed.join(', ')}.`);
    else if (name === 'set_grow') lines.push(hu ? `🌱 Mostantól ez nő: ${r.grows}.` : `🌱 Now growing: ${r.grows}.`);
    else if (name === 'get_stats') lines.push(hu ? `📊 Ma: **${r.last7[6].focusMinutes} perc**, a héten: **${r.last7.reduce((a, b) => a + b.focusMinutes, 0)} perc**, sorozat: **${r.streak} nap**, összesen **${r.totalFocusHours} óra**.` : `📊 Today: **${r.last7[6].focusMinutes} min**, this week: **${r.last7.reduce((a, b) => a + b.focusMinutes, 0)} min**, streak: **${r.streak} days**, total **${r.totalFocusHours} h**.`);
    else if (name === 'get_weather') lines.push(weatherLine(r, hu));
    else if (name === 'get_time') lines.push(hu ? `🕒 Most **${r.time}** van (${r.date}).` : `🕒 It’s **${r.time}** (${r.date}).`);
    else if (name === 'customize_app') lines.push(hu ? '✅ Kész, átállítottam.' : '✅ Done — updated.');
    else if (name === 'get_level') lines.push(hu ? `🏝️ **${r.level}. szint** — ${r.title}. Még **${r.toNextLevel} XP** a következőig. Kristályok: ${r.gems.filter((g) => g.got).length}/${r.gems.length}.` : `🏝️ **Level ${r.level}** — ${r.title}. **${r.toNextLevel} XP** to the next one. Gems: ${r.gems.filter((g) => g.got).length}/${r.gems.length}.`);
    else if (name === 'get_status') lines.push(r.blocking ? (hu ? `🔒 Tiltás fut **${r.blocking.until}**-ig (${r.blocking.mode}).` : `🔒 Blocking until **${r.blocking.until}** (${r.blocking.mode}).`) : (hu ? 'Most nincs tiltás.' : 'Nothing is blocked right now.'));
    else if (name === 'block_apps') lines.push(hu ? `✅ Tiltva: ${r.added.join(', ')} (lista: ${r.list}).` : `✅ Blocked: ${r.added.join(', ')} (list: ${r.list}).`);
    else if (name === 'create_schedule') lines.push(hu ? `🗓️ Időzítés létrehozva: **${r.name}**. Mostantól magától bekapcsol.` : `🗓️ Schedule created: **${r.name}**. It switches on by itself from now on.`);
    else if (name === 'set_schedule_enabled') lines.push(hu ? `✅ **${r.name}** ${r.enabled ? 'bekapcsolva' : 'kikapcsolva'}.` : `✅ **${r.name}** ${r.enabled ? 'on' : 'off'}.`);
    else if (name === 'set_daily_limit') lines.push(r.minutesPerDay ? (hu ? `⏳ Napi **${r.minutesPerDay} perc** a(z) ${r.list} listára. Utána tiltva van a nap végéig.` : `⏳ **${r.minutesPerDay} min a day** for ${r.list}. After that it is blocked until the day ends.`) : (hu ? `⏳ A napi keret levéve a(z) ${r.list} listáról.` : `⏳ Daily limit removed from ${r.list}.`));
    else if (name === 'block_keywords') lines.push(hu ? `🔎 Tiltott szavak: ${r.added.join(', ')} (lista: ${r.list}).` : `🔎 Blocked words: ${r.added.join(', ')} (list: ${r.list}).`);
    else if (name === 'set_list_protection') lines.push(hu ? `🛡️ **${r.list}**: ${r.kind === 'always' ? 'állandóan tiltva' : r.kind === 'earn' ? 'kiérdemelt perceken' : 'normál'}${r.safeSearch ? ', biztonságos keresés be' : ''}.` : `🛡️ **${r.list}**: ${r.kind === 'always' ? 'always on' : r.kind === 'earn' ? 'earn to open' : 'normal'}${r.safeSearch ? ', safe search on' : ''}.`);
    else if (name === 'spend_earned_minutes') lines.push(hu ? `⏱️ **${r.list}** nyitva ${r.openUntil}-ig. Maradt: ${r.earnedMinutesLeft} perc.` : `⏱️ **${r.list}** open until ${r.openUntil}. Left: ${r.earnedMinutesLeft} min.`);
    else if (name === 'set_theme') lines.push(hu ? `🎨 Kinézet: **${r.theme}**.` : `🎨 Look: **${r.theme}**.`);
    else if (name === 'remember_about_me') lines.push(hu ? '📝 Megjegyeztem. Ezt figyelembe veszem a javaslatoknál.' : '📝 Noted. I will take that into account when I suggest things.');
    else if (name === 'get_advice') lines.push(r.text);
    else if (name === 'get_help') lines.push(r.text);
  }
  return lines.join('\n');
}

/**
 * What the person is told when their sentence was not one of the ones above.
 *
 * The easy thing to write here is a list of commands, and that is what used to
 * be here - a wall of examples, the same for everyone, whether or not any of
 * it had anything to do with them. So it says it plainly, and then says the one
 * thing it does know that nobody else would be told: what their own last two
 * weeks say they should do next.
 */
function notUnderstood(ctx, text) {
  const hu = ctx.lang === 'hu';
  const head = hu
    ? `Ezt nem értettem: „${String(text).slice(0, 60)}”.`
    : `I didn’t understand “${String(text).slice(0, 60)}”.`;
  const advice = adviceText(ctx);
  return [head, advice, helpText(ctx.lang)].filter(Boolean).join('\n\n');
}

/**
 * The personal part: read out of this person's own history rather than offered
 * to everybody. With nothing to go on yet it says so rather than inventing a
 * pattern out of two days of use.
 */
function adviceText(ctx) {
  const hu = ctx.lang === 'hu';
  const st = (ctx.config && ctx.config().settings) || {};
  const list = (ctx.insights ? ctx.insights() : []) || [];
  const lines = list.slice(0, 3).map((x) => `• ${x.text}`);
  // Whatever they have told it to keep in mind. Not decoration: it is the part
  // of "about you" that no amount of watching could work out, and the reason
  // the answer should differ for two people with identical numbers.
  const notes = String(st.aiAbout || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 3);
  for (const n of notes) lines.push(`• ${n}`);
  if (!lines.length) {
    return hu
      ? '👤 Még nincs elég adatom rólad. Pár nap fókusz után megmondom, mi tereli el a figyelmedet és mikor — és azt is, mit érdemes magától bekapcsolni. Addig is: mondd el, mi jár most, és figyelembe veszem („jegyezd meg: januárban vizsgák”).'
      : '👤 Not enough about you yet. After a few days of focus I can tell you what derails you and when — and what is worth switching on by itself. Meanwhile, tell me what is going on and I will keep it in mind (“remember: exams in January”).';
  }
  return `${hu ? '👤 Rólad:' : '👤 About you:'}\n${lines.join('\n')}`;
}

function helpText(lang) {
  return lang === 'hu'
    ? 'Ilyeneket értek: „indíts 50 perc fókuszt szigorúan”, „tiltsd le a youtube.com/shorts-ot 2 órára”, „tiltsd a Discordot”, „hétköznap 9-17 között tiltsd a youtube.com-ot”, „napi 30 perc a reddit.com-ra”, „hosszabbíts 15 percet”, „mennyit fókuszáltam?”, „mit tiltsak?”, „hány fok van?”, „sötét téma”, „karácsonyi mód ki”.'
    : 'Things I understand: “start 50 min strict focus”, “block youtube.com/shorts for 2 hours”, “block Discord”, “block youtube.com on weekdays 9-17”, “30 minutes a day for reddit.com”, “extend 15 min”, “how much did I focus?”, “what should I block?”, “what’s the weather?”, “dark theme”, “Christmas look off”.'
}

const WMO = {
  en: { 0: ['☀️', 'clear sky'], 1: ['🌤️', 'mostly clear'], 2: ['⛅', 'partly cloudy'], 3: ['☁️', 'cloudy'], 45: ['🌫️', 'fog'], 48: ['🌫️', 'icy fog'], 51: ['🌦️', 'light drizzle'], 53: ['🌦️', 'drizzle'], 55: ['🌧️', 'heavy drizzle'], 56: ['🌧️', 'freezing drizzle'], 57: ['🌧️', 'freezing drizzle'], 61: ['🌦️', 'light rain'], 63: ['🌧️', 'rain'], 65: ['🌧️', 'heavy rain'], 66: ['🌧️', 'freezing rain'], 67: ['🌧️', 'freezing rain'], 71: ['🌨️', 'light snow'], 73: ['🌨️', 'snow'], 75: ['❄️', 'heavy snow'], 77: ['🌨️', 'snow grains'], 80: ['🌦️', 'rain showers'], 81: ['🌧️', 'rain showers'], 82: ['⛈️', 'heavy showers'], 85: ['🌨️', 'snow showers'], 86: ['❄️', 'heavy snow showers'], 95: ['⛈️', 'thunderstorm'], 96: ['⛈️', 'thunderstorm with hail'], 99: ['⛈️', 'thunderstorm with hail'] },
  hu: { 0: ['☀️', 'derült'], 1: ['🌤️', 'többnyire derült'], 2: ['⛅', 'részben felhős'], 3: ['☁️', 'borult'], 45: ['🌫️', 'köd'], 48: ['🌫️', 'zúzmarás köd'], 51: ['🌦️', 'gyenge szitálás'], 53: ['🌦️', 'szitálás'], 55: ['🌧️', 'erős szitálás'], 56: ['🌧️', 'ónos szitálás'], 57: ['🌧️', 'ónos szitálás'], 61: ['🌦️', 'gyenge eső'], 63: ['🌧️', 'eső'], 65: ['🌧️', 'erős eső'], 66: ['🌧️', 'ónos eső'], 67: ['🌧️', 'ónos eső'], 71: ['🌨️', 'gyenge havazás'], 73: ['🌨️', 'havazás'], 75: ['❄️', 'erős havazás'], 77: ['🌨️', 'hószemcsék'], 80: ['🌦️', 'zápor'], 81: ['🌧️', 'zápor'], 82: ['⛈️', 'heves zápor'], 85: ['🌨️', 'hózápor'], 86: ['❄️', 'erős hózápor'], 95: ['⛈️', 'zivatar'], 96: ['⛈️', 'zivatar jégesővel'], 99: ['⛈️', 'zivatar jégesővel'] },
};
function wmo(code, hu) { const t = WMO[hu ? 'hu' : 'en']; return t[code] || t[Math.floor(code / 10) * 10] || ['🌡️', '']; }

/** "Weather" tool result → one friendly line (offline replies and tests). */
function weatherLine(r, hu) {
  const [ic, desc] = wmo(r.now.code, hu);
  const day = (d) => (d ? `${Math.round(d.min)}–${Math.round(d.max)} °C${d.rain != null ? (hu ? `, eső esélye ${d.rain}%` : `, ${d.rain}% chance of rain`) : ''}` : '');
  return hu
    ? `${ic} **${r.place}**: most **${Math.round(r.now.temp)} °C** (hőérzet ${Math.round(r.now.feels)} °C), ${desc}. Ma ${day(r.today)}.${r.tomorrow ? ` Holnap ${day(r.tomorrow)}, ${wmo(r.tomorrow.code, true)[1]}.` : ''}`
    : `${ic} **${r.place}**: **${Math.round(r.now.temp)} °C** now (feels like ${Math.round(r.now.feels)} °C), ${desc}. Today ${day(r.today)}.${r.tomorrow ? ` Tomorrow ${day(r.tomorrow)}, ${wmo(r.tomorrow.code, false)[1]}.` : ''}`;
}

/** Open-Meteo (free, no key) → compact weather. `fetchJson(url)` is injected. */
async function weather(fetchJson, place, opts = {}) {
  const lang = opts.lang === 'hu' ? 'hu' : 'en';
  let loc = null;
  const q = String(place || opts.city || '').trim();
  if (q) {
    const g = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=${lang}&format=json`);
    const r = g && g.results && g.results[0];
    if (!r) throw new Error('notfound');
    loc = { name: r.name, country: r.country || '', lat: r.latitude, lon: r.longitude };
  } else {
    const ip = await fetchJson('https://get.geojs.io/v1/ip/geo.json');
    if (!ip || !ip.latitude) throw new Error('notfound');
    loc = { name: ip.city || ip.region || ip.country || '?', country: ip.country || '', lat: Number(ip.latitude), lon: Number(ip.longitude), approx: true };
  }
  const w = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3`);
  const c = w.current || {};
  const d = w.daily || {};
  const dayAt = (i) => (d.time && d.time[i] ? { date: d.time[i], code: d.weather_code[i], max: d.temperature_2m_max[i], min: d.temperature_2m_min[i], rain: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null } : null);
  return {
    place: loc.country && loc.name !== loc.country ? `${loc.name}, ${loc.country}` : loc.name, approximate: Boolean(loc.approx),
    now: { temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, wind: c.wind_speed_10m, precipitation: c.precipitation },
    today: dayAt(0), tomorrow: dayAt(1), dayAfter: dayAt(2), source: 'Open-Meteo',
  };
}

module.exports = { runTool, parse, reply, notUnderstood, adviceText, helpText, status, findList, parseMinutes, parseDays, parseSpan, weather, weatherLine, wmo, weatherPlace };
