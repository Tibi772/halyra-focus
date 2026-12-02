'use strict';
// End-to-end self-test of the *packaged* app on a real Mac / Windows machine.
// Run:  "Halyra Focus" --selftest   (CI does this on GitHub's macOS & Windows runners)
// It drives the real app: UI, themes, app blocking (opens a test app and checks it
// gets closed), website blocking through the privileged helper (checks DNS and a
// real connection), stopping, and helper removal. Results → results.json + screenshots.
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const { spawn, execFile } = require('child_process');
const bt = require('./selftest-browser');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout, step = 400) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (_) { /* keep waiting */ }
    await sleep(step);
  }
  return false;
}

function tryConnect(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 6000 });
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
}

async function lookupAll(host) {
  try { return (await dns.lookup(host, { all: true })).map((a) => a.address); } catch (e) { return [`ERR ${e.code || e.message}`]; }
}

/** 'hidden' / 'shown' / 'none' for the test app's window (Chess on a Mac, Notepad on Windows). */
function windowState(isMac) {
  return new Promise((resolve) => {
    const done = (err, out) => resolve(err ? `error: ${String(err.message || err).slice(0, 120)}` : String(out || '').trim() || 'none');
    if (isMac) {
      const jxa = "ObjC.import('AppKit'); const a = $.NSWorkspace.sharedWorkspace.runningApplications; let r = 'none'; for (let i = 0; i < a.count; i++) { const x = a.objectAtIndex(i); if (ObjC.unwrap(x.localizedName) === 'Chess') r = x.isHidden ? 'hidden' : 'shown'; } r";
      execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 8000 }, done);
    } else {
      const ps = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
$p = Get-Process notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'none' } elseif ([W.U]::IsIconic($p.MainWindowHandle)) { 'hidden' } else { 'shown' }`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { timeout: 20000, windowsHide: true }, done);
    }
  });
}

module.exports = async function selftest(ctx) {
  const out = ctx.outDir;
  fs.mkdirSync(out, { recursive: true });
  const checks = [];
  const log = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 2000) });
    console.log(`[selftest] ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
    // written as it goes, so a run that hangs still leaves what it found
    try { fs.writeFileSync(path.join(out, 'progress.json'), JSON.stringify(checks, null, 1)); } catch (_) { /* ignore */ }
  };
  const win = () => ctx.win();
  const js = (code) => win().webContents.executeJavaScript(code, true);
  // Screenshots are evidence, not checks: a GPU-less CI runner can't always capture
  // transparent always-on-top windows, so a capture error is reported, never failed.
  const shot = async (name, w = win()) => {
    try {
      await sleep(350);
      const img = await w.webContents.capturePage();
      fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG());
    } catch (e) { console.log(`[selftest] note  screenshot ${name} not captured (${e.message})`); }
  };
  const isMac = process.platform === 'darwin';
  const BLOCK_SITE = 'example.org';
  const isWin = process.platform === 'win32';
  const PART = 'example.com/halyra-selftest'; // part-of-site rule (hosts can't do this, the browser layer must)
  let br = null;
  const TEST_APP = isMac ? { name: 'TestApp', mac: ['Chess'], win: [] } : { name: 'TestApp', mac: [], win: ['notepad.exe'] };

  try {
    // ---------------------------------------------------------------- UI
    // A new install starts in Minimal Focus, which keeps the island and the
    // ranks out of the sidebar. The rest of this run needs them, so the first
    // thing it checks is that the simple shape is what a new user gets, and
    // then it switches to the full one.
    const minimal = await waitFor(() => js("document.querySelectorAll('.nav-btn').length === 5"), 30000);
    log('A new install starts in Minimal Focus (5 sections)', minimal);
    if (minimal) {
      log('Minimal Focus leads with an honest status', await js("!!document.querySelector('.card.status .st-text b') && !!document.querySelector('.card.status .st-actions .btn')"));
      log('…and it says nothing is blocked yet', await js("document.querySelector('.card.status').className.includes('st-off')"));
      await shot('01-minimal');
    }
    await ctx.setConfig({ settings: { uiMode: 'grow' } });
    const loaded = await waitFor(() => js("document.querySelectorAll('.nav-btn').length === 7"), 20000);
    let why = '';
    if (!loaded) {
      let dom = '';
      try { dom = await js("(document.readyState + ' | api=' + typeof window.api + ' | ' + document.body.innerHTML.slice(0, 600))"); } catch (e) { dom = `executeJavaScript failed: ${e.message}`; }
      why = `${dom}\n--- renderer log ---\n${(ctx.rendererLog ? ctx.rendererLog() : []).join('\n')}`;
    }
    log('Grow mode shows every section (7)', loaded, why);
    if (!loaded) throw new Error('UI did not load — see renderer log above');
    await sleep(700);
    log('First-run onboarding appears', await js("!!document.querySelector('.ob-steps')"));
    await shot('01-onboarding');
    await ctx.setConfig({ settings: { onboarded: true } });
    await js("document.querySelectorAll('.modal-back').forEach((m) => m.remove()); true");

    const views = ['focus', 'lists', 'schedules', 'stats', 'island', 'ranks', 'settings'];
    for (let i = 0; i < views.length; i += 1) {
      await js(`document.querySelectorAll('.nav-btn')[${i}].click(); true`);
      await sleep(400);
      const ok = await js("!!document.querySelector('.view .view-title') && document.querySelector('.view').children[0].children.length > 0");
      log(`View renders: ${views[i]}`, ok);
      await shot(`02-view-${views[i]}`);
    }
    // the one-tap recipes that block half a site
    await js("go('lists'); true");
    await sleep(500);
    log('Part-of-site recipes are offered', await js("document.querySelectorAll('.recipe').length >= 6"));

    // levels & the 3D island
    await js("go('island'); true");
    await sleep(900);
    log('Island view shows the level', await js("!!document.querySelector('.isl-lvl b') && Number(document.querySelector('.isl-lvl b').textContent) >= 1"));
    // The window is an SVG built from the person's own record, so unlike the
    // 3D island it cannot fail on a machine without a GPU - but it can fail to
    // be drawn at all, which is what this catches.
    log('The rosette draws, with its lead and its glass', await js("(() => { const s = document.querySelector('.rz-window svg'); return !!s && s.querySelectorAll('path').length > 8 && s.querySelectorAll('circle').length > 2; })()"));
    await shot('02-island-3d');
    // Christmas look on/off and hiding menus
    await ctx.setConfig({ settings: { season: 'on' } });
    await sleep(400);
    log('Christmas look switches on', await js("document.body.classList.contains('xmas') && !!document.querySelector('.garland')"));
    await shot('02-christmas');
    await ctx.setConfig({ settings: { season: 'off', hiddenNav: ['stats', 'ranks'] } });
    await sleep(400);
    log('Christmas look switches off', await js("!document.body.classList.contains('xmas') && !document.querySelector('.garland') && !document.querySelector('canvas.snow')"));
    log('Hidden menu items disappear', await js("document.querySelectorAll('.nav-btn').length === 5"));
    await ctx.setConfig({ settings: { season: 'auto', hiddenNav: [] } });
    await sleep(300);
    await js("document.querySelectorAll('.nav-btn')[0].click(); true");
    for (const theme of ['daylight', 'crt', 'onebit', 'vapor', 'midnight']) {
      const r = await ctx.setConfig({ settings: { theme } });
      await sleep(300);
      const applied = await js(`document.body.dataset.theme === '${theme}'`);
      log(`Theme applies: ${theme}`, r.ok && applied);
      if (theme !== 'midnight') await shot(`03-theme-${theme}`);
    }
    const r1 = await ctx.setConfig({ settings: { lang: 'hu' } });
    await sleep(300);
    log('Language switch to Hungarian', r1.ok && (await js("document.querySelector('.nav-btn').textContent.includes('Fókusz')")));
    await shot('04-hungarian');
    await ctx.setConfig({ settings: { lang: 'en' } });

    // ---------------------------------------------------------------- website blocking helper
    const inst = await ctx.platform.installHelper('selftest', { nonInteractive: true });
    log('Website-blocking helper installs', inst.ok, inst.error || '');
    log('Helper reported as installed', ctx.platform.helperInstalled());
    log('Helper is the current version', !ctx.platform.helperOutdated(), `v${ctx.platform.helperVersion()}`);

    // ---------------------------------------------------------------- a real browser, open before the block starts
    if (isWin) await sleep(4000); // the helper prepares the browser policy keys
    br = await bt.launch({ headless: false, url: isMac ? `https://${PART}/open-before` : 'about:blank' });
    log('Test browser starts', !br.error, br.error || br.name);
    if (br.error) br = null;
    if (br && isMac) await sleep(4000);

    // ---------------------------------------------------------------- start a block
    const before = await lookupAll(BLOCK_SITE);
    log(`${BLOCK_SITE} resolves normally before blocking`, before.some((a) => a !== '0.0.0.0' && a !== '::' && !a.startsWith('ERR')), before.join(' '));
    const list = { id: 'selftest', name: 'Selftest', emoji: '🧪', sites: [BLOCK_SITE], paths: [PART], apps: [TEST_APP] };
    await ctx.setConfig({ lists: [...ctx.config().lists, list] });
    const started = ctx.startSession({ listIds: ['selftest'], minutes: 15, mode: 'flexible' });
    log('Focus session starts', started.ok);
    await sleep(500);
    await shot('05-focus-active');

    // website blocked?
    const inHosts = await waitFor(() => fs.readFileSync(ctx.platform.hostsPath(), 'utf8').includes(`0.0.0.0 ${BLOCK_SITE}`), 30000);
    log('Blocked site written to the hosts file by the helper', inHosts);
    // macOS answers 0.0.0.0 / ::, Windows answers "no such host" for 0.0.0.0 hosts entries — both mean blocked.
    const blockedDns = await waitFor(async () => (await lookupAll(BLOCK_SITE)).every((a) => a === '0.0.0.0' || a === '::' || /^ERR (ENOENT|ENOTFOUND|EAI_NONAME|ENODATA)/.test(a)), 20000, 800);
    log(`${BLOCK_SITE} no longer resolves to its real address while blocked`, blockedDns, (await lookupAll(BLOCK_SITE)).join(' '));
    log(`Connection to ${BLOCK_SITE}:443 fails while blocked`, !(await tryConnect(BLOCK_SITE, 443)));
    log('UI shows website blocking as active', await waitFor(() => js("!!document.querySelector('.okline')"), 20000));

    // The launch watcher: this is the only place it can be tested at all,
    // because it depends on a real machine answering - WMI on Windows, the
    // window server on macOS. It only ever speeds blocking up, so a definite
    // "not available here" is reported rather than failed; what would be a
    // real problem is reaching neither state, which means it started and then
    // sat there saying nothing.
    if (ctx.watchStatus) {
      const settled = await waitFor(() => { const w = ctx.watchStatus(); return Boolean(w.mode || w.unsupported); }, 30000, 500);
      const w = ctx.watchStatus();
      log('App launch watcher reaches a definite state while blocking', settled, JSON.stringify(w));
      if (w.mode) log(`App launch watcher is watching (${w.mode})`, true);
      else console.log(`[selftest] note  launch watcher not available here (${w.unsupported || 'silent'}); blocking falls back to the periodic sweep`);
    }

    // ---------------------------------------------------------------- browser level
    if (br && isWin) {
      const key = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\URLBlocklist';
      const pol = await waitFor(async () => (await bt.regList(key)).includes(PART), 20000, 1000);
      log('Browser policy written for Edge / Chrome / Brave', pol, (await bt.regList(key)).join(' '));
      let v = {};
      const blockedNav = await waitFor(async () => {
        v = await bt.visit(br, `https://${PART}/page`, 3000);
        return /BLOCKED_BY_ADMINISTRATOR|blocked/i.test(`${v.text || ''} ${v.title || ''}`);
      }, 45000, 500);
      log('Part of a site is blocked in a real browser that was already open', blockedNav, JSON.stringify(v));
      await bt.screenshot(br, path.join(out, '08-browser-part-blocked.png'));
      const other = await bt.visit(br, 'https://example.com/', 4000);
      log('The rest of that site still opens', /Example Domain/i.test(`${other.text || ''} ${other.title || ''}`), JSON.stringify(other));
    }
    let tabControl = false;
    if (br && isMac) {
      let tabs = [];
      const redirected = await waitFor(async () => {
        tabs = await bt.pages(br);
        return tabs.some((t) => /^http:\/\/127\.0\.0\.1:\d+\/blocked/.test(t.url));
      }, 40000, 1000);
      const gs = ctx.browserState() || {};
      const detail = JSON.stringify({ tabs: tabs.map((t) => t.url), guard: gs });
      if (!redirected && ((gs.denied || []).length || (gs.waiting || []).length)) {
        console.log(`[selftest] note  browser control not permitted on this machine (${[...(gs.denied || []), ...(gs.waiting || [])].join(', ')}) — tab check skipped. ${detail}`);
      } else {
        log('A tab that was already open is sent to the block page', redirected, detail);
        tabControl = redirected;
        if (redirected) {
          const cdp = await bt.attach(br, (t) => /\/blocked/.test(t.url));
          let shown = null;
          if (cdp) {
            await waitFor(async () => { shown = await cdp.eval("(document.getElementById('app') || {}).textContent"); return Boolean(shown); }, 10000, 500);
            cdp.close();
          }
          log('Block page shows the blocked site', shown === PART, String(shown));
          await bt.screenshot(br, path.join(out, '08-browser-block-page.png'), (t) => /\/blocked/.test(t.url));
        }
      }
    }

    // app blocked?
    const statsBefore = ctx.blockCount(TEST_APP.name);
    const child = isMac
      ? spawn('/usr/bin/open', ['-a', 'Chess'], { stdio: 'ignore' })
      : spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => log('Test app could be launched', false, e.message));
    child.unref();
    const seen = await waitFor(async () => ctx.blockCount(TEST_APP.name) > statsBefore, 25000, 300);
    log(`Blocked app (${isMac ? 'Chess' : 'Notepad'}) is detected and closed`, seen);
    const gone = await waitFor(async () => (await ctx.platform.findBlocked([TEST_APP])).length === 0, 15000);
    log('Blocked app is no longer running', gone);
    log('Block banner window was shown', Boolean(ctx.overlay()));
    await shot('06-block-banner', ctx.overlay() || win());

    // Hiding instead of closing (what chat apps get by default): the app keeps running,
    // its window is put away while the block lasts and comes back when it ends.
    await ctx.setConfig({ settings: { appAction: 'hide' } });
    await sleep(6000); // the "blocked" note for one app shows at most every 5 s
    const hideBefore = ctx.blockCount(TEST_APP.name);
    const child2 = isMac ? spawn('/usr/bin/open', ['-a', 'Chess'], { stdio: 'ignore' }) : spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
    child2.on('error', () => {});
    child2.unref();
    const hidSeen = await waitFor(async () => ctx.blockCount(TEST_APP.name) > hideBefore, 25000, 300);
    const hidState = await waitFor(async () => (await windowState(isMac)) === 'hidden', 15000, 700);
    log(`Blocked app is hidden, not closed (${isMac ? 'Chess' : 'Notepad'})`, hidSeen && hidState && (await ctx.platform.findBlocked([TEST_APP])).length > 0, await windowState(isMac));
    await shot('06b-hidden-banner', ctx.overlay() || win());

    // ---------------------------------------------------------------- stop
    ctx.stopAll();
    const shownAgain = await waitFor(async () => (await windowState(isMac)) === 'shown', 15000, 700);
    log('Hidden app comes back when the block ends', shownAgain, await windowState(isMac));
    await ctx.setConfig({ settings: { appAction: 'smart' } });
    await ctx.platform.kill((await ctx.platform.findBlocked([TEST_APP])).map((h) => h.pid));
    const cleaned = await waitFor(() => !fs.readFileSync(ctx.platform.hostsPath(), 'utf8').includes(BLOCK_SITE), 30000);
    log('Stopping removes the site from the hosts file', cleaned);
    const back = await waitFor(async () => (await lookupAll(BLOCK_SITE)).some((a) => a !== '0.0.0.0' && a !== '::' && !a.startsWith('ERR')), 20000, 800);
    log(`${BLOCK_SITE} resolves normally again after stopping`, back, (await lookupAll(BLOCK_SITE)).join(' '));
    if (isWin) {
      const key = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\URLBlocklist';
      log('Stopping removes the browser policy entries', await waitFor(async () => !(await bt.regList(key)).includes(PART), 20000, 1000), (await bt.regList(key)).join(' '));
    }
    if (br) {
      let again = {};
      const open = await waitFor(async () => {
        again = await bt.visit(br, `https://${PART}/page`, 2500);
        return /Example Domain|404|Not Found/i.test(`${again.text || ''} ${again.title || ''}`) && !/blocked/i.test(again.text || '');
      }, 120000, 1000);
      if (open || !isWin) {
        log('The part of the site opens again after stopping', open, JSON.stringify(again).slice(0, 300));
      } else {
        // Diagnose: does the browser still hold the old policy, and does a policy reload clear it?
        const pol = await bt.visit(br, 'edge://policy/', 3000);
        console.log(`[selftest] note  edge://policy before reload: ${String(pol.text || '').replace(/\s+/g, ' ').slice(0, 600)}`);
        console.log(`[selftest] note  registry: ${(await bt.regList('HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\URLBlocklist')).join(' ') || '(none)'}`);
        const cdp = await bt.attach(br);
        if (cdp) { await cdp.eval("(() => { const b = document.querySelector('#reload-policies') || [...document.querySelectorAll('button, cr-button')].find((x) => /reload/i.test(x.textContent)); if (b) b.click(); return !!b; })()"); await sleep(3000); cdp.close(); }
        const after = await bt.visit(br, `https://${PART}/page`, 3000);
        const fixed = /Example Domain|404|Not Found/i.test(`${after.text || ''} ${after.title || ''}`) && !/blocked/i.test(after.text || '');
        if (fixed) console.log('[selftest] note  the browser kept the ended block until its policies were reloaded (it reloads on its own later / on restart)');
        log('The part of the site opens again after stopping (at the latest after a policy reload)', fixed, JSON.stringify(after).slice(0, 300));
      }
    }

    // ---------------------------------------------------------------- locked mode
    ctx.startSession({ listIds: ['selftest'], minutes: 5, mode: 'strict' });
    const r = await ctx.unlockRequest();
    log('Locked mode refuses a normal stop', r.status === 'locked');
    log('Locked mode refuses quitting', ctx.tryQuitDry() === false);
    const removal = await ctx.setConfig({ lists: ctx.config().lists.filter((l) => l.id !== 'selftest') });
    log('Locked mode refuses deleting the active list', !removal.ok && removal.error === 'locked');
    await shot('07-locked');
    ctx.forceClearSession();

    // ---------------------------------------------------------------- daily limits & browser probe
    let probe = 'n/a';
    try { probe = JSON.stringify(await ctx.platform.activeWebPage()); log('Browser probe for daily limits runs without errors', true, probe); } catch (e) { log('Browser probe for daily limits runs without errors', false, e.message); }
    const cfgNow = ctx.config();
    const limRes = await ctx.setConfig({ lists: cfgNow.lists.map((l) => (l.id === 'selftest' ? { ...l, limitMin: 15 } : l)) });
    log('Daily limit can be set on a list', limRes.ok && ctx.config().lists.find((l) => l.id === 'selftest').limitMin === 15);
    await js("document.querySelectorAll('.nav-btn')[4].click(); true");
    await sleep(400);
    log('Account card renders in Settings', await js("document.body.innerText.length > 0 && !!document.querySelector('.view .card')"));
    await js("document.querySelectorAll('.nav-btn')[0].click(); true");
    await sleep(300);
    log('Focus sounds card renders', await js("!!document.querySelector('.sound-bar')"));
    log('What grows during focus can be chosen', await js("!!document.querySelector('[data-fid=grow-change]') && !!document.querySelector('.ring-grow svg')"));

    // ---------------------------------------------------------------- assistant
    await js("document.querySelector('[data-fid=ai-open]').click(); true");
    const chatOk = await waitFor(() => js("!!document.querySelector('.chat-panel textarea')"), 8000);
    await js("(() => { const i = document.querySelector('[data-fid=chat-in]'); i.value = 'How much did I focus this week?'; i.dispatchEvent(new Event('input')); document.querySelector('[data-fid=chat-send]').click(); return true; })()");
    const replied = await waitFor(() => js("[...document.querySelectorAll('.msg.ai .bubble')].some((b) => /\\d/.test(b.textContent))"), 20000, 500);
    log('Assistant opens and answers', chatOk && replied, await js("(document.querySelector('.chat-msgs') || {}).innerText || ''"));
    // It also has to act, not only answer: this is the whole feature now that
    // nothing is asked of a server. Blocking a site and then taking it off
    // again proves both directions and leaves the app exactly as it was -
    // deliberately no minutes, because starting a session here would break
    // every check below that expects nothing to be running.
    const type = async (text) => {
      await js(`(() => { const i = document.querySelector('[data-fid=chat-in]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); document.querySelector('[data-fid=chat-send]').click(); return true; })()`);
      // The tick appears only when the tool reported success, so this is the
      // command having been carried out, not merely understood.
      return waitFor(() => js("[...document.querySelectorAll('.msg.ai .bubble')].some((b) => /example-selftest\\.com/.test(b.textContent) && /\u2705/.test(b.textContent))"), 20000, 500);
    };
    const blocked = await type('block example-selftest.com');
    const listed = await js("JSON.stringify([...document.querySelectorAll('.msg.ai .bubble')].map((b) => b.textContent).slice(-1))");
    await js("(() => { const i = document.querySelector('[data-fid=chat-in]'); i.value = 'unblock example-selftest.com'; i.dispatchEvent(new Event('input')); document.querySelector('[data-fid=chat-send]').click(); return true; })()");
    const undone = await waitFor(() => js("[...document.querySelectorAll('.msg.ai .bubble')].slice(-1).some((b) => /example-selftest\\.com/.test(b.textContent) && /\u2705/.test(b.textContent))"), 20000, 500);
    log('Assistant carries out a typed command, and undoes it', blocked && undone, listed);

    await shot('09-assistant');
    await js("(() => { const b = document.querySelector('.chat-back'); if (b) b.click(); return true; })()");
    await js("document.querySelectorAll('.nav-btn')[3].click(); true");
    await sleep(500);
    log('Forest & city card renders in Stats', await js("!!document.querySelector('.card.garden')"));
    await shot('10-stats-forest');
    await js("document.querySelectorAll('.nav-btn')[0].click(); true");

    // ---------------------------------------------------------------- always-on shield: no focus, SafeSearch, keywords
    const SHIELD_SITE = 'example.net';
    const KW = 'halyraselftestword';
    await ctx.setConfig({ lists: [...ctx.config().lists, { id: 'shield', name: 'Shield', emoji: '🛡️', sites: [SHIELD_SITE], paths: [], apps: [], keywords: [KW], always: true, safe: true }] });
    log('Always-on list blocks with no focus running', !ctx.evaluate().blocking && ctx.evaluate().standing.any);
    const hostsHas = (line) => fs.readFileSync(ctx.platform.hostsPath(), 'utf8').includes(line);
    log('Always-on site written to the hosts file', await waitFor(() => hostsHas(`0.0.0.0 ${SHIELD_SITE}`), 30000));
    log('SafeSearch mapping written to the hosts file', await waitFor(() => hostsHas('216.239.38.120 www.google.com') && hostsHas('204.79.197.220 www.bing.com'), 30000));
    const safeG = await waitFor(async () => (await lookupAll('www.google.com')).includes('216.239.38.120'), 20000, 800);
    log('www.google.com resolves to Google SafeSearch', safeG, (await lookupAll('www.google.com')).join(' '));
    const safeY = await waitFor(async () => (await lookupAll('www.youtube.com')).includes('216.239.38.120'), 20000, 800);
    log('www.youtube.com resolves to YouTube Restricted Mode', safeY, (await lookupAll('www.youtube.com')).join(' '));
    // The two checks above are the part Halyra owns: the mapping is written
    // and the name resolves to Google's SafeSearch address. Whether that
    // address answers a TCP connect from this particular runner is Google's
    // edge and the network, so a refusal there is a note, not a failure -
    // otherwise a green build depends on somebody else's uptime. It is still
    // worth attempting, because a mapping that pointed nowhere would be our
    // bug, and the notes make that visible.
    const safeReach = await waitFor(() => tryConnect('www.google.com', 443), 15000, 2500);
    if (safeReach) log('Google SafeSearch answers on 443', true);
    else console.log('[selftest] note  Google SafeSearch address did not answer on 443 from this machine — the mapping and the lookup are correct, so this is reachability, not blocking');
    if (isWin) {
      const edge = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge';
      const pol = await waitFor(async () => (await bt.regDword(edge, 'ForceGoogleSafeSearch')) === 1 && (await bt.regDword(edge, 'ForceBingSafeSearch')) === 2, 20000, 1000);
      log('SafeSearch browser policy set for Edge / Chrome', pol, `google=${await bt.regDword(edge, 'ForceGoogleSafeSearch')} youtube=${await bt.regDword(edge, 'ForceYouTubeRestrict')} bing=${await bt.regDword(edge, 'ForceBingSafeSearch')}`);
    }
    log(`${SHIELD_SITE} is blocked by the always-on list`, await waitFor(async () => !(await tryConnect(SHIELD_SITE, 443)), 20000, 1000));
    if (br && isMac) {
      const gs = ctx.browserState() || {};
      if (!tabControl || (gs.denied || []).length || (gs.waiting || []).length) {
        console.log('[selftest] note  browser control not permitted — keyword tab check skipped');
      } else {
        await bt.visit(br, `https://example.com/?q=${KW}`, 2000);
        const kwHit = await waitFor(async () => (await bt.pages(br)).some((t) => /\/blocked/.test(t.url) && t.url.includes(`k=${KW}`)), 30000, 1000);
        log('A page with a blocked keyword is sent to the block page', kwHit, JSON.stringify((await bt.pages(br)).map((t) => t.url)));
      }
    }
    await js("document.querySelectorAll('.nav-btn')[0].click(); true");
    await sleep(400);
    log('Always-on card shows in the focus view', await js("!!document.querySelector('.stand-card')"));
    await shot('11-always-on');
    await ctx.setConfig({ lists: ctx.config().lists.filter((l) => l.id !== 'shield') });
    log('Removing the always-on list cleans the hosts file', await waitFor(() => !hostsHas(SHIELD_SITE) && !hostsHas('216.239.38.120'), 30000));
    // Nothing is being blocked now, so the subscription to every process start
    // on the machine must have been given back.
    if (ctx.watchStatus) {
      log('Launch watcher stops when nothing is being blocked', await waitFor(() => !ctx.watchStatus().running, 15000, 500), JSON.stringify(ctx.watchStatus()));
    }
    if (isWin) {
      const edge = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge';
      log('SafeSearch browser policy is switched off again', await waitFor(async () => !(await bt.regDword(edge, 'ForceGoogleSafeSearch')), 20000, 1000));
    }
    const normalG = await waitFor(async () => (await lookupAll('www.google.com')).some((a) => a !== '216.239.38.120' && !a.startsWith('ERR') && a !== '2001:4860:4802:32::78'), 20000, 800);
    log('www.google.com resolves normally again', normalG, (await lookupAll('www.google.com')).join(' '));

    // ---------------------------------------------------------------- remove helper
    const un = await ctx.platform.uninstallHelper('selftest', { nonInteractive: true });
    log('Helper uninstalls cleanly', un.ok && !ctx.platform.helperInstalled());
    log('Hosts file has no leftover section', !fs.readFileSync(ctx.platform.hostsPath(), 'utf8').includes('HalyraFocus'));
  } catch (e) {
    log('Self-test crashed', false, e && e.stack);
  } finally {
    bt.close(br);
  }

  const ok = checks.length > 0 && checks.every((c) => c.ok);
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ ok, platform: process.platform, arch: process.arch, version: ctx.version, checks }, null, 2));
  console.log(`[selftest] ${ok ? 'ALL PASSED' : 'FAILURES'} (${checks.filter((c) => c.ok).length}/${checks.length})`);
  return ok;
};
