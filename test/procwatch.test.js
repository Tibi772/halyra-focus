'use strict';
// The launch watcher is an accelerator for app blocking, never the authority,
// so what matters is that it never makes things worse: a watcher that cannot
// start, dies, floods, or lies must cost latency and nothing else.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const procwatch = require('../src/main/procwatch');
const scripts = require('../src/core/watchScripts');

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdout.setEncoding = () => {};
  c.stderr.setEncoding = () => {};
  c.killed = 0;
  c.kill = () => { c.killed += 1; };
  return c;
}

function harness({ platform = 'win32', spawnThrows = false } = {}) {
  const spawned = [];
  const timers = [];
  const launches = [];
  const w = procwatch.createWatcher({
    platform,
    spawn: (cmd, args, opts) => {
      if (spawnThrows) throw new Error('nope');
      const c = fakeChild();
      spawned.push({ cmd, args, opts, child: c });
      return c;
    },
    schedule: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    unschedule: (t) => { t.cancelled = true; },
  });
  return { w, spawned, timers, launches, last: () => spawned[spawned.length - 1].child };
}

test('a launch is reported once the watcher says it is ready', () => {
  const h = harness();
  const seen = [];
  h.w.start((name) => seen.push(name));
  assert.equal(h.spawned.length, 1);
  assert.match(h.spawned[0].cmd, /powershell/);
  assert.equal(h.spawned[0].opts.stdio[0], 'ignore', 'nothing is ever written to it');
  h.last().stdout.emit('data', `${scripts.READY} wmi\n`);
  assert.equal(h.w.status().mode, 'wmi');
  h.last().stdout.emit('data', `${scripts.START}chrome.exe\n`);
  assert.deepEqual(seen, ['chrome.exe']);
  assert.equal(h.w.status().events, 1);
});

test('lines are reassembled from however the pipe chops them up', () => {
  const h = harness();
  const seen = [];
  h.w.start((n) => seen.push(n));
  h.last().stdout.emit('data', `${scripts.READY} wmi\n${scripts.START}disc`);
  h.last().stdout.emit('data', 'ord.exe\n' + scripts.START);
  h.last().stdout.emit('data', 'steam.exe\n');
  assert.deepEqual(seen, ['discord.exe', 'steam.exe']);
});

test('output that is not the protocol is ignored, and cannot grow without bound', () => {
  const h = harness();
  const seen = [];
  h.w.start((n) => seen.push(n));
  h.last().stdout.emit('data', 'At line:12 char:3 something went wrong\n');
  h.last().stderr.emit('data', 'a warning\n');
  h.last().stdout.emit('data', 'x'.repeat(200000));
  h.last().stdout.emit('data', `\n${scripts.START}notepad.exe\n`);
  // The unterminated run is dropped rather than kept on the chance it ends,
  // and the watcher still works afterwards.
  assert.deepEqual(seen, ['notepad.exe']);
});

test('a callback that throws does not take the watcher down', () => {
  const h = harness();
  let calls = 0;
  h.w.start(() => { calls += 1; throw new Error('boom'); });
  h.last().stdout.emit('data', `${scripts.START}a.exe\n${scripts.START}b.exe\n`);
  assert.equal(calls, 2);
  assert.equal(h.w.status().events, 2);
});

test('a watcher that dies is restarted, more slowly each time', () => {
  const h = harness();
  h.w.start(() => {});
  h.last().stdout.emit('data', `${scripts.READY} wmi\n`);
  h.last().emit('exit', 1);
  // Not restarted on the spot: a thing that just failed usually fails again.
  assert.equal(h.spawned.length, 1);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, procwatch.BACKOFF[0]);
  assert.equal(h.w.status().mode, null, 'it is not claimed to be watching while it is not');
  h.timers[0].fn();
  assert.equal(h.spawned.length, 2);
  h.last().emit('exit', 1);
  assert.equal(h.timers[1].ms, procwatch.BACKOFF[1]);
  h.timers[1].fn();
  h.last().emit('exit', 1);
  assert.equal(h.timers[2].ms, procwatch.BACKOFF[2]);
  // It never stops trying altogether, because a machine that has just woken
  // up may well manage it.
  assert.equal(procwatch.retryDelay(99), procwatch.BACKOFF[procwatch.BACKOFF.length - 1]);
});

test('"cannot do this here" is retried a couple of times, then believed', () => {
  const h = harness();
  h.w.start(() => {});
  const refuse = () => {
    h.last().stdout.emit('data', 'halyra-watch unavailable UnauthorizedAccessException\n');
    h.last().emit('exit', 3);
  };
  // The first refusals get a slow retry: the service this rests on can be
  // restarting, and writing the machine off for the session would mean never
  // getting fast blocking back on it.
  for (let i = 1; i < procwatch.REFUSALS_BELIEVED; i += 1) {
    refuse();
    assert.equal(h.timers.length, i, 'a retry is queued');
    assert.equal(h.timers[i - 1].ms, procwatch.BACKOFF[procwatch.BACKOFF.length - 1], 'but the slowest one');
    assert.equal(h.w.status().unsupported, null, 'not yet given up on');
    h.timers[i - 1].fn();
  }
  // Said enough times, it is taken as settled - no more spawns, no timers.
  refuse();
  const spawns = h.spawned.length;
  const queued = h.timers.length;
  assert.match(h.w.status().unsupported, /UnauthorizedAccess/);
  assert.equal(h.timers.length, queued, 'nothing further is queued');
  h.w.start(() => {});
  assert.equal(h.spawned.length, spawns, 'and starting again does not restart it');
});

test('stopping lets the subscription go and cancels any pending retry', () => {
  const h = harness();
  h.w.start(() => {});
  const child = h.last();
  h.w.stop();
  assert.equal(child.killed, 1);
  assert.equal(h.w.status().running, false);
  // A dead child after stop() must not schedule a comeback.
  child.emit('exit', 0);
  assert.equal(h.timers.length, 0);
  assert.equal(h.spawned.length, 1);
});

test('stopping twice, or stopping something that never started, is fine', () => {
  const h = harness();
  h.w.stop();
  h.w.stop();
  assert.equal(h.spawned.length, 0);
  h.w.start(() => {});
  h.w.start(() => {});
  assert.equal(h.spawned.length, 1, 'start is idempotent: the tick calls it every second');
});

test('where there is no way to watch, nothing is attempted and nothing breaks', () => {
  for (const platform of ['linux', 'android', 'freebsd']) {
    const h = harness({ platform });
    h.w.start(() => {});
    assert.equal(h.spawned.length, 0);
    assert.equal(h.w.status().unsupported, 'platform');
  }
  // A spawn that throws is a failure to retry, not a crash.
  const t = harness({ spawnThrows: true });
  t.w.start(() => {});
  assert.equal(t.timers.length, 1);
  assert.equal(t.w.status().running, false);
});

test('macOS is watched through the notification the system already sends', () => {
  const h = harness({ platform: 'darwin' });
  h.w.start(() => {});
  assert.equal(h.spawned[0].cmd, '/usr/bin/osascript');
  assert.deepEqual(h.spawned[0].args.slice(0, 2), ['-l', 'JavaScript']);
  const js = scripts.macWatchJs();
  assert.match(js, /NSWorkspaceDidLaunchApplicationNotification/);
  assert.match(js, /addObserverSelectorNameObject/);
  // Through NSFileHandle, not a print function: the parent is reading a pipe,
  // and buffered output would arrive in batches long after it mattered.
  assert.match(js, /fileHandleWithStandardOutput/);
  assert.match(js, /NSRunLoop\.currentRunLoop\.run/, 'the callback needs a run loop to arrive on');
  assert.ok(js.includes(scripts.READY), 'it must announce itself');
  assert.ok(js.includes(scripts.START), 'and report launches in the agreed form');
});

test('Windows only subscribes to the kernel trace when it may, and flushes what it writes', () => {
  const ps = scripts.winWatchPs1();
  // Win32_ProcessStartTrace is immediate but needs administrator rights, and a
  // subscription to it can be accepted and then never deliver - so this is
  // decided by asking, not by trying.
  assert.match(ps, /IsInRole\(\[Security\.Principal\.WindowsBuiltInRole\]::Administrator\)/);
  const admin = ps.indexOf('Win32_ProcessStartTrace');
  const anyone = ps.indexOf('__InstanceCreationEvent WITHIN 1');
  assert.ok(admin > 0 && anyone > 0, 'both routes are there');
  assert.match(ps, /if \(\$admin\) \{ "SELECT ProcessName FROM Win32_ProcessStartTrace" \}/);
  assert.ok(ps.includes('halyra-watch unavailable'), 'a refused subscription is reported, not hidden');
  // stdout is a pipe here, so every line has to be pushed out at once.
  assert.ok((ps.match(/\$out\.Flush\(\)/g) || []).length >= 3);
  assert.match(ps, /Remove-Event -EventIdentifier/, 'the event queue must not grow forever');
  assert.match(ps, /Unregister-Event -SourceIdentifier/, 'and the subscription is given back');
  assert.ok(!ps.includes('${'), 'no unresolved template placeholder');
});
