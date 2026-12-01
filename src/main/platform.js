'use strict';
// Everything that touches the operating system: finding and closing blocked
// apps, listing installed apps, and the one-time privileged helper that keeps
// the hosts file in sync for website blocking.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BRAND = require('../shared/brand');
const proc = require('../core/procmatch');
const webusage = require('../core/webusage');
const hostsLib = require('../core/hosts');
const helper = require('../core/helperScripts');
const hider = require('./hider');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: opts.timeout || 15000, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// ---------------------------------------------------------------- processes

function selfInfo() {
  if (IS_MAC) {
    const m = /^(.*?\.app)\//.exec(process.execPath);
    return { selfPath: m ? m[1] + '/' : process.execPath };
  }
  return { selfExe: path.basename(process.execPath) };
}

// Windows: tasklist is fast but only knows the visible image name, so a renamed
// copy walks straight past it. Every so often we ask PowerShell for the real
// file and the OriginalFilename the publisher baked in, which a rename cannot
// change, and keep that alongside the fast list.
const WIN_DEEP = `$ErrorActionPreference='SilentlyContinue'
Get-Process | ForEach-Object {
  $p=$null; $o=$null
  try { $p=$_.MainModule.FileName; $o=$_.MainModule.FileVersionInfo.OriginalFilename } catch {}
  [pscustomobject]@{ Id=$_.Id; Name=$_.ProcessName; Path=$p; Orig=$o; Win=[bool]$_.MainWindowHandle.ToInt64() }
} | ConvertTo-Json -Compress`;
const deep = { at: 0, byPid: new Map(), running: false };
const DEEP_EVERY = 20000;

function refreshWinDeep() {
  if (deep.running || Date.now() - deep.at < DEEP_EVERY) return;
  deep.running = true;
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_DEEP], { timeout: 15000 })
    .then((r) => {
      const rows = proc.parseWinDeep(r.stdout);
      if (rows.length) deep.byPid = new Map(rows.map((x) => [x.pid, x]));
      deep.at = Date.now();
    })
    .catch(() => { deep.at = Date.now(); })
    .finally(() => { deep.running = false; });
}

async function listProcesses() {
  if (IS_MAC) {
    const r = await run('/bin/ps', ['-x', '-o', 'pid=,comm=']);
    return proc.parseMacPs(r.stdout);
  }
  if (IS_WIN) {
    const r = await run('tasklist.exe', ['/fo', 'csv', '/nh']);
    const fast = proc.parseTasklist(r.stdout);
    refreshWinDeep(); // fills in for the next round; never blocks this one
    if (!deep.byPid.size) return fast;
    return fast.map((p) => {
      const d = deep.byPid.get(p.pid);
      return d ? { ...p, orig: d.orig, path: d.path, window: d.window } : p;
    });
  }
  return [];
}

/** Finds running processes that belong to blocked apps. */
async function findBlocked(apps) {
  if (!apps.length) return [];
  const procs = await listProcesses();
  return IS_MAC ? proc.matchMac(procs, apps, selfInfo()) : proc.matchWin(procs, apps, selfInfo());
}

/**
 * The reverse of findBlocked: everything running that is NOT on the allowed
 * list. On Windows this needs the deep scan, because the fast list cannot tell
 * a program you can see from a service you cannot — and closing a service
 * because it was not on someone's allowlist would be its own disaster. If the
 * deep scan has not run yet, nothing is reported rather than everything.
 */
async function findNotAllowed(allowed) {
  const procs = await listProcesses();
  if (IS_MAC) return proc.matchAllowOnly(procs, allowed, { ...selfInfo(), mac: true });
  if (!deep.byPid.size) return [];
  return proc.matchAllowOnly(procs.filter((p) => deep.byPid.has(p.pid)), allowed, selfInfo());
}

// ---------------------------------------------------------------- browser page (for daily limits)

// JXA: name of the frontmost app + URL of its front tab (Safari & Chromium browsers).
// The first time, macOS asks once whether Halyra Focus may read the browser.
const JXA_FRONT = `function run(argv) {
  const sa = Application.currentApplication(); sa.includeStandardAdditions = true;
  const p = sa.pathTo('frontmost application').toString();
  const name = p.split('/').filter(Boolean).pop().replace(/\\.app$/, '');
  if ((argv[0] || '').split('|').indexOf(name) >= 0) return name + '\\n';
  const chromium = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Arc', 'Vivaldi', 'Chromium'];
  try {
    if (chromium.indexOf(name) >= 0) return name + '\\n' + Application(name).windows[0].activeTab.url();
    if (name === 'Safari' || name === 'Safari Technology Preview') return name + '\\n' + Application(name).documents[0].url();
  } catch (e) { return name + '\\n!' + (e.errorNumber || ''); }
  return name + '\\n';
}`;
const deniedBrowsers = new Set();

async function activeWebPage() {
  if (IS_MAC) {
    const r = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', JXA_FRONT, [...deniedBrowsers].join('|')], { timeout: 4000 });
    if (r.code) return null;
    const [name, url = ''] = r.stdout.trim().split('\n');
    if (url.startsWith('!')) { if (/-1743|-10004/.test(url)) deniedBrowsers.add(name); return null; }
    const host = webusage.hostOf(url);
    return host ? { host } : null;
  }
  if (IS_WIN) {
    const r = await run('tasklist.exe', ['/v', '/fo', 'csv', '/nh', '/fi', 'WINDOWTITLE ne N/A'], { timeout: 8000 });
    const titles = webusage.parseWinTitles(r.stdout);
    return titles.length ? { titles } : null;
  }
  return null;
}

/**
 * Closes the given processes and then checks whether they actually closed.
 *
 * The old version swallowed every error and told the caller it had worked,
 * which is how an app ends up reporting a block as active while the thing it
 * was supposed to close is still on screen. This reports what really happened:
 * { closed, alive, denied } — denied being the ones the OS refused us.
 */
async function kill(pids) {
  const denied = [];
  for (const pid of pids) {
    try { process.kill(pid, IS_WIN ? undefined : 'SIGTERM'); } catch (e) {
      if (e && e.code === 'EPERM') denied.push(pid);
      // ESRCH simply means it had already gone
    }
  }
  if (!IS_WIN) {
    await new Promise((r) => setTimeout(r, 1200));
    for (const pid of pids) {
      try { process.kill(pid, 0); process.kill(pid, 'SIGKILL'); } catch (e) {
        if (e && e.code === 'EPERM' && !denied.includes(pid)) denied.push(pid);
      }
    }
  }
  await new Promise((r) => setTimeout(r, IS_WIN ? 900 : 400));
  const alive = [];
  for (const pid of pids) {
    try { process.kill(pid, 0); alive.push(pid); } catch (_) { /* gone, as asked */ }
  }
  return { closed: pids.filter((p) => !alive.includes(p)), alive, denied };
}

// ---------------------------------------------------------------- installed apps

function readdirSafe(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
}

function walk(dir, depth, out) {
  for (const e of readdirSafe(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0) walk(p, depth - 1, out);
    else if (e.isFile() && /\.lnk$/i.test(e.name)) out.push(p);
  }
}

/**
 * Returns [{ name, path, mac?:[bundle], win?:[exe] }]. `readShortcut` is
 * electron's shell.readShortcutLink (Windows only).
 */
async function listInstalledApps(readShortcut) {
  const out = new Map();
  if (IS_MAC) {
    const dirs = ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')];
    for (const d of dirs) {
      for (const e of readdirSafe(d)) {
        if (!e.name.endsWith('.app')) continue;
        const bundle = e.name.slice(0, -4);
        if (bundle === BRAND.name) continue;
        if (!out.has(bundle.toLowerCase())) out.set(bundle.toLowerCase(), { name: bundle, path: path.join(d, e.name), mac: [bundle], win: [] });
      }
    }
  } else if (IS_WIN) {
    const lnks = [];
    const roots = [
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    ];
    for (const r of roots) walk(r, 3, lnks);
    for (const l of lnks) {
      const name = path.basename(l, '.lnk');
      if (/uninstall|eltávolít|readme|help|documentation|website/i.test(name)) continue;
      let target = '';
      try { target = readShortcut(l).target || ''; } catch (_) { target = ''; }
      if (!/\.exe$/i.test(target)) continue;
      const exe = path.basename(target);
      if (/^(unins\d*|uninstall|setup|update)\.exe$/i.test(exe)) continue;
      const key = exe.toLowerCase();
      if (!out.has(key)) out.set(key, { name, path: target, mac: [], win: [exe] });
    }
    // Store apps (WhatsApp, Netflix, …) have no plain shortcut target: add running windowed processes.
    const ps = "Get-Process | Where-Object { $_.MainWindowTitle -and $_.Path } | Select-Object ProcessName,Path,Description | ConvertTo-Json -Compress";
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 20000 });
    try {
      const data = JSON.parse(r.stdout || '[]');
      for (const p of Array.isArray(data) ? data : [data]) {
        if (!p || !p.Path) continue;
        const exe = path.basename(p.Path);
        const key = exe.toLowerCase();
        if (key === path.basename(process.execPath).toLowerCase()) continue;
        if (!out.has(key)) out.set(key, { name: p.Description || p.ProcessName, path: p.Path, mac: [], win: [exe], running: true });
      }
    } catch (_) { /* PowerShell unavailable */ }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Turn a file picked in the "Browse…" dialog into an app entry. */
function appFromPath(p) {
  if (IS_MAC) {
    const m = /([^/]+)\.app\/?$/.exec(p);
    if (!m) return null;
    return { name: m[1], mac: [m[1]], win: [], path: p };
  }
  const exe = path.basename(p);
  if (!/\.exe$/i.test(exe)) return null;
  return { name: exe.replace(/\.exe$/i, ''), mac: [], win: [exe], path: p };
}

// ---------------------------------------------------------------- website blocking helper

function winHelperDir() {
  return helper.WIN.dir(process.env.ProgramData || 'C:\\ProgramData');
}

/**
 * Where the app leaves the rule list for the helper.
 *
 * From helper 9 on, Windows keeps it in a `rules` sub-folder: that folder is
 * the only part of the helper's directory the person using the app may write,
 * which both lets the app replace the list atomically and stops anything being
 * dropped next to a script SYSTEM runs. An older helper still reads the file
 * one level up, so until it has been updated that is where the list has to go.
 */
let rulesCache = null;
function rulesPath() {
  if (IS_MAC) return helper.MAC.rules;
  if (!IS_WIN) return null;
  if (rulesCache) return rulesCache;
  const dir = winHelperDir();
  const v = helperVersion();
  rulesCache = v > 0 && v < 9 ? path.join(dir, 'blocklist.txt') : path.join(dir, 'rules', 'blocklist.txt');
  return rulesCache;
}

function hostsPath() {
  if (IS_WIN) return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
  return '/etc/hosts';
}

function helperScriptPath() {
  if (IS_MAC) return helper.MAC.helperScript;
  if (IS_WIN) return path.join(winHelperDir(), 'helper.ps1');
  return null;
}

function helperInstalled() {
  try {
    if (IS_MAC) {
      if (!fs.existsSync(helper.MAC.plist) || !fs.existsSync(helperScriptPath())) return false;
    } else if (IS_WIN) {
      if (!fs.existsSync(helperScriptPath())) return false;
    } else return false;
    fs.accessSync(rulesPath(), fs.constants.W_OK);
    return true;
  } catch (_) { return false; }
}

/**
 * Is the privileged helper actually safe to run?
 *
 * The helper runs as root/SYSTEM from a script on disk, so if that script — or
 * the folder holding it — can be written by an ordinary account, anything on
 * the machine can put its own code in front of the highest privilege the
 * system has. The check is deliberately the blunt one: this process is not
 * elevated, so if *it* can write there, so can anything else the person runs.
 * The helper refuses to run in that state, so the honest thing for the app to
 * do is say the protection is off and offer to put it back, not pretend.
 */
function helperSecurity() {
  const script = helperScriptPath();
  if (!script || !fs.existsSync(script)) return { ok: true, installed: false };
  const dir = path.dirname(script);
  for (const [p, what] of [[dir, 'folder'], [script, 'script']]) {
    try {
      fs.accessSync(p, fs.constants.W_OK);
      return { ok: false, installed: true, reason: `writable:${what}`, path: p };
    } catch (_) { /* not writable by us, which is the point */ }
  }
  // The helper writes down its own verdict each time it wakes up; it can see
  // permissions we cannot (an entry for a group we are not in, say).
  if (IS_WIN) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
      if (raw && raw.secure === false) return { ok: false, installed: true, reason: `helper:${raw.reason || 'refused'}`, path: raw.path || dir };
    } catch (_) { /* no verdict yet */ }
  }
  return { ok: true, installed: true };
}

/**
 * Hands the privileged helper a new rule list.
 *
 * Written to a temporary file in the same folder, flushed, and renamed over the
 * real one, so the helper never reads a half-written list: a crash or a power
 * cut in the middle leaves the previous rules in place rather than a truncated
 * file that could block the wrong things or nothing at all. The previous list
 * is kept beside it as .bak so there is something to go back to.
 */
function writeRules(hosts, expiresAt, extra) {
  const p = rulesPath();
  if (!p) return false;
  const body = hostsLib.blocklistFile(hosts, expiresAt, extra);
  const tmp = `${p}.new`;
  try {
    try { if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.bak`); } catch (_) { /* a backup is a nicety */ }
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, p);
    // Read it back: if what landed is not what we meant, the helper is about to
    // act on something we did not write.
    return fs.readFileSync(p, 'utf8') === body;
  } catch (_) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
    // Windows cannot always rename over an open file; fall back to a plain
    // write rather than leaving the rules stale and the block unapplied.
    try {
      fs.writeFileSync(p, body);
      return fs.readFileSync(p, 'utf8') === body;
    } catch (_) { return false; }
  }
}

/**
 * Puts back the previous rule list. Used when a new one is written but the
 * hosts file never shows it, which means the helper choked on what we sent.
 */
function rollbackRules() {
  const p = rulesPath();
  if (!p) return false;
  try {
    if (!fs.existsSync(`${p}.bak`)) return false;
    fs.copyFileSync(`${p}.bak`, p);
    return true;
  } catch (_) { return false; }
}

/** Version of the installed helper (scripts carry a "halyra-helper-version: N" line; none = 1). */
function helperVersion() {
  try {
    const file = IS_MAC ? helper.MAC.helperScript : path.join(winHelperDir(), 'helper.ps1');
    const m = /halyra-helper-version: (\d+)/.exec(fs.readFileSync(file, 'utf8'));
    return m ? Number(m[1]) : 1;
  } catch (_) { return 0; }
}

/** The helper works but an update (one admin prompt) adds features, e.g. browser policy on Windows. */
function helperOutdated() {
  if (!IS_MAC && !IS_WIN) return false;
  const v = helperVersion();
  return v > 0 && v < helper.HELPER_VERSION[IS_MAC ? 'mac' : 'win'];
}

// ---------------------------------------------------------------- browsers

function createBrowserGuard(opts) {
  const { BrowserGuard } = require('./browsers');
  return new BrowserGuard(opts);
}

function startBlockServer(opts) {
  return require('./blockserver').start(opts);
}

function unfilterableBrowsers() {
  return require('./browsers').UNFILTERABLE;
}

/** Open the macOS Automation privacy pane (to allow controlling a browser). */
function openAutomationSettings() {
  if (IS_MAC) run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Automation']);
}

/** Actions the renderer can call through platform:call. */
function handlers() {
  return {
    openAutomation: () => { openAutomationSettings(); return { ok: true }; },
  };
}

/** Which of `expected` hostnames are currently present in the hosts file. */
function verifyHosts(expected) {
  try {
    const text = fs.readFileSync(hostsPath(), 'utf8');
    const present = hostsLib.sectionHosts(text);
    if (!expected.length) return { ok: !hostsLib.hasSection(text), present: present.size };
    return { ok: expected.every((h) => present.has(h)), present: present.size };
  } catch (_) {
    return { ok: false, present: 0 };
  }
}

function sha256(text) {
  return require('crypto').createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').toUpperCase();
}

// The installer stops rather than carrying on in a state it cannot make safe.
// Those exits deserve their own words: "it failed" would send someone looking
// for a bug in the app, when what happened is that something on the machine
// had already claimed the folder the helper has to own.
const WIN_INSTALL_ERRORS = {
  1230: 'helperFolderHostile',
  1231: 'helperFolderNotAdminOwned',
  1232: 'helperScriptMismatch',
  1233: 'helperInstallerMismatch',
};
function winInstallError(r) {
  return WIN_INSTALL_ERRORS[r.code] || r.stderr.trim();
}

function stage(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${BRAND.short}-`));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, { mode: 0o700 });
  }
  return dir;
}

// `nonInteractive` is for the automated self-test on CI machines, where the
// runner already has passwordless sudo (macOS) / an elevated admin (Windows).
async function installHelper(prompt, { nonInteractive = false } = {}) {
  if (IS_MAC) {
    const dir = stage({ 'helper.sh': helper.macHelperSh(), 'helper.plist': helper.macPlist(), 'install.sh': helper.macInstallSh() });
    const r = nonInteractive
      ? await run('/usr/bin/sudo', ['-n', '/bin/sh', path.join(dir, 'install.sh'), os.userInfo().username, dir], { timeout: 180000 })
      : await run('/usr/bin/osascript', ['-e', helper.macElevateAppleScript(path.join(dir, 'install.sh'), [os.userInfo().username, dir], prompt)], { timeout: 180000 });
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: r.code === 0 && helperInstalled(), cancelled: /-128|User canceled/i.test(r.stderr), error: r.stderr.trim() };
  }
  if (IS_WIN) {
    // The installer is staged as a file (it is too long for a command line) but
    // its hash travels on the command line, where nothing on disk can change
    // it, and the installer in turn carries the hash of the helper it installs.
    // So what runs with administrator rights is what this build meant to run,
    // even on a machine where someone else types the password.
    const helperPs1 = helper.winHelperPs1();
    const installPs1 = helper.winInstallPs1(sha256(helperPs1));
    const dir = stage({ 'helper.ps1': helperPs1, 'install.ps1': installPs1 });
    const cmd = helper.winVerifyingCommand(dir, 'install.ps1', sha256(installPs1), { elevate: !nonInteractive });
    const r = await run('powershell.exe', cmd.args, { timeout: 180000 });
    fs.rmSync(dir, { recursive: true, force: true });
    rulesCache = null;
    return { ok: r.code === 0 && helperInstalled(), cancelled: r.code === 1223, error: winInstallError(r) };
  }
  return { ok: false, error: 'unsupported' };
}

async function uninstallHelper(prompt, { nonInteractive = false } = {}) {
  if (IS_MAC) {
    const dir = stage({ 'uninstall.sh': helper.macUninstallSh() });
    const r = nonInteractive
      ? await run('/usr/bin/sudo', ['-n', '/bin/sh', path.join(dir, 'uninstall.sh')], { timeout: 180000 })
      : await run('/usr/bin/osascript', ['-e', helper.macElevateAppleScript(path.join(dir, 'uninstall.sh'), [], prompt)], { timeout: 180000 });
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: r.code === 0, cancelled: /-128|User canceled/i.test(r.stderr) };
  }
  if (IS_WIN) {
    const script = helper.winUninstallPs1();
    const dir = stage({ 'uninstall.ps1': script });
    const cmd = helper.winVerifyingCommand(dir, 'uninstall.ps1', sha256(script), { elevate: !nonInteractive });
    const r = await run('powershell.exe', cmd.args, { timeout: 180000 });
    fs.rmSync(dir, { recursive: true, force: true });
    rulesCache = null;
    return { ok: r.code === 0, cancelled: r.code === 1223 };
  }
  return { ok: false };
}

module.exports = {
  IS_MAC, IS_WIN, findBlocked, activeWebPage, kill, listInstalledApps, appFromPath,
  findNotAllowed, spawnProcess: spawn, helperInstalled, helperSecurity, helperScriptPath, helperVersion, helperOutdated, writeRules, rollbackRules, verifyHosts, installHelper, uninstallHelper, rulesPath, hostsPath,
  createBrowserGuard, startBlockServer, unfilterableBrowsers, openAutomationSettings, handlers,
  makeHider: (onHidden) => new hider.Hider(onHidden), appAction: hider.actionFor,
};
