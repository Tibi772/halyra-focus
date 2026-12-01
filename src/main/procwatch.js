'use strict';
/**
 * Hears about applications starting, so a blocked one can be dealt with the
 * moment it opens rather than whenever the next sweep comes round.
 *
 * This is an accelerator and never the authority. The periodic sweep in
 * main.js is unchanged and still does all the deciding: it is what catches a
 * renamed executable, an app that was already running, and anything the
 * watcher missed. So a watcher that will not start, dies, or quietly stops
 * delivering costs latency and nothing else - which is why nothing in here is
 * allowed to throw at the caller, and why the only thing it ever reports is
 * "something started". It does not say what, and it is not believed about
 * what: the sweep works that out from the processes actually running.
 *
 * It runs only while a block is on. A standing subscription to every process
 * start on the machine is not something to keep open while the app is just
 * sitting there, both for the cost and because it is not ours to keep.
 */
const scripts = require('../core/watchScripts');

// Restarts get slower, because something that failed twice in a row is
// probably not going to work on the third try either - but a machine that has
// just woken up might, so it never gives up entirely.
const BACKOFF = [5000, 15000, 60000, 300000];
// A watcher that ran this long before dying was working; the next failure
// starts counting from the beginning again.
const HEALTHY_FOR = 60000;
// How many times it has to say "cannot" before that is taken as settled.
const REFUSALS_BELIEVED = 3;

/** How long to wait before trying again, given how many tries have failed. */
function retryDelay(fails) {
  return BACKOFF[Math.min(Math.max(fails, 1) - 1, BACKOFF.length - 1)];
}

function createWatcher({ spawn, platform, log = () => {}, schedule, unschedule } = {}) {
  const later = schedule || ((fn, ms) => setTimeout(fn, ms));
  const cancel = unschedule || ((t) => clearTimeout(t));
  let child = null;
  let timer = null;
  let onLaunch = null;
  let stopped = true;
  let fails = 0;
  let mode = null;
  let readyAt = 0;
  let events = 0;
  let unsupported = null;
  let refusals = 0;
  let buffer = '';

  function command() {
    // No way to start a process means no watcher. That is the phone, where
    // the system tells the app about this sort of thing itself.
    if (typeof spawn !== 'function') return null;
    if (platform === 'win32') {
      return {
        cmd: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', scripts.winWatchPs1()],
      };
    }
    if (platform === 'darwin') {
      return { cmd: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', scripts.macWatchJs()] };
    }
    return null;
  }

  function line(text) {
    if (text.startsWith(scripts.START)) {
      const name = text.slice(scripts.START.length).trim();
      events += 1;
      if (name && onLaunch) {
        // The callback is the caller's business; a throw in it must not take
        // the watcher down with it.
        try { onLaunch(name); } catch (e) { log(`watch callback: ${e && e.message}`); }
      }
      return;
    }
    if (text.startsWith(scripts.READY)) {
      mode = text.slice(scripts.READY.length).trim() || 'on';
      readyAt = Date.now();
      log(`app watcher ready (${mode})`);
      return;
    }
    if (text.startsWith('halyra-watch unavailable')) {
      // "I cannot do this here" - usually a permanent answer, so it is not
      // worth retrying at the pace a crash is. Not quite permanent enough to
      // take on the first word, though: the service this depends on can be
      // restarting, and a machine written off for the rest of the session
      // would never get its fast blocking back. A couple of slow retries
      // first, then it is believed.
      refusals += 1;
      const why = text.slice('halyra-watch unavailable'.length).trim() || 'unavailable';
      if (refusals >= REFUSALS_BELIEVED) {
        unsupported = why;
        log(`app watcher unavailable: ${why} — blocking falls back to the periodic sweep`);
      } else {
        fails = BACKOFF.length;
        log(`app watcher refused (${why}); will try once more later`);
      }
    }
  }

  function read(chunk) {
    buffer += chunk;
    // A pathological amount of output without a newline is not something to
    // keep in memory on the off-chance it ends.
    if (buffer.length > 65536) buffer = buffer.slice(-4096);
    let at = buffer.indexOf('\n');
    while (at >= 0) {
      const text = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (text) line(text);
      at = buffer.indexOf('\n');
    }
  }

  function ended(why) {
    child = null;
    buffer = '';
    const wasHealthy = readyAt && Date.now() - readyAt > HEALTHY_FOR;
    mode = null;
    readyAt = 0;
    if (stopped || unsupported) return;
    fails = wasHealthy ? 1 : fails + 1;
    const wait = retryDelay(fails);
    log(`app watcher ${why}; retrying in ${Math.round(wait / 1000)}s`);
    timer = later(() => { timer = null; launch(); }, wait);
    if (timer && timer.unref) timer.unref();
  }

  function launch() {
    if (child || stopped || unsupported) return;
    const c = command();
    if (!c) { unsupported = 'platform'; return; }
    let proc;
    try {
      proc = spawn(c.cmd, c.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      ended(`could not start (${e && e.message})`);
      return;
    }
    child = proc;
    if (proc.stdout) {
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (d) => { try { read(String(d)); } catch (e) { log(`watch read: ${e && e.message}`); } });
    }
    if (proc.stderr) {
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (d) => log(`app watcher said: ${String(d).trim().slice(0, 200)}`));
    }
    proc.on('error', (e) => { if (child === proc) ended(`failed (${e && e.message})`); });
    proc.on('exit', (code) => { if (child === proc) ended(`exited (${code})`); });
    if (proc.unref) proc.unref();
  }

  return {
    /** Begin watching. Safe to call repeatedly; only the first call does anything. */
    start(cb) {
      onLaunch = cb || onLaunch;
      if (!stopped) return;
      stopped = false;
      fails = 0;
      launch();
    },
    /** Stop watching and let the subscription go. */
    stop() {
      stopped = true;
      if (timer) { cancel(timer); timer = null; }
      const c = child;
      child = null;
      mode = null;
      readyAt = 0;
      buffer = '';
      if (c) { try { c.kill(); } catch (_) { /* already gone */ } }
    },
    /** Diagnostics only: nothing decides anything from this. */
    status() {
      return { running: Boolean(child) && !stopped, mode, events, fails, refusals, unsupported, since: readyAt || 0 };
    },
  };
}

module.exports = { createWatcher, retryDelay, BACKOFF, HEALTHY_FOR, REFUSALS_BELIEVED };
