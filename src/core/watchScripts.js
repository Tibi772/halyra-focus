'use strict';
/**
 * The two little programs that sit and wait for an application to start.
 *
 * Kept here, as plain strings, for the same reason the helper scripts are: they
 * are the awkward platform-specific part, and a string can be read and tested
 * on any machine. Both speak the same two-line protocol on stdout:
 *
 *   ready <mode>     once watching has actually begun
 *   start <name>     a process or application called <name> has just started
 *
 * Anything else they print is ignored. Neither of them decides anything or
 * touches anything; they only say that something happened, and the sweep that
 * was going to run anyway works out what it was.
 */

const READY = 'halyra-watch ready';
const START = 'halyra-watch start ';

/**
 * Windows. Two ways to hear about a process starting, and they are not equal:
 *
 * Win32_ProcessStartTrace is fed by the kernel's own event tracing and fires
 * the instant a process starts, but subscribing needs administrator rights.
 * __InstanceCreationEvent is available to anyone, at the cost of WMI polling
 * once a second on our behalf - still one standing subscription rather than a
 * new process spawned every couple of seconds, and still quicker than waiting
 * for the next sweep.
 *
 * Which one is available is decided by asking, not by trying and hoping: a
 * subscription to the trace can be accepted and then never deliver anything,
 * and a watcher that is silently deaf is worse than one that admits it.
 */
function winWatchPs1() {
  return `$ErrorActionPreference = 'Stop'
$out = [Console]::Out
$src = 'HalyraFocusProcWatch'
$admin = $false
try {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { }
$query = if ($admin) { "SELECT ProcessName FROM Win32_ProcessStartTrace" } else { "SELECT * FROM __InstanceCreationEvent WITHIN 1 WHERE TargetInstance ISA 'Win32_Process'" }
$mode = if ($admin) { 'etw' } else { 'wmi' }
try {
  Register-WmiEvent -Query $query -SourceIdentifier $src -ErrorAction Stop
} catch {
  $out.WriteLine('halyra-watch unavailable ' + $_.Exception.GetType().Name)
  $out.Flush()
  exit 3
}
$out.WriteLine('${READY} ' + $mode)
$out.Flush()
try {
  while ($true) {
    $e = Wait-Event -SourceIdentifier $src
    $name = $null
    # The two queries deliver the name in different places, and either can be
    # missing on a process that was gone again before WMI got to it.
    try { $name = $e.SourceEventArgs.NewEvent.ProcessName } catch { }
    if (-not $name) { try { $name = $e.SourceEventArgs.NewEvent.TargetInstance.Name } catch { } }
    Remove-Event -EventIdentifier $e.EventIdentifier -ErrorAction SilentlyContinue
    if ($name) {
      $out.WriteLine('${START}' + $name)
      $out.Flush()
    }
  }
} finally {
  Unregister-Event -SourceIdentifier $src -ErrorAction SilentlyContinue
}
`;
}

/**
 * macOS. NSWorkspace posts a notification whenever an application is launched,
 * which is genuinely event-driven - no polling anywhere - and available to an
 * ordinary user process. Reaching it from JavaScript for Automation means
 * declaring a class for the notification to call back into, and then running a
 * run loop so the callback can arrive.
 *
 * Output goes through NSFileHandle rather than a print function because the
 * parent is reading a pipe, and anything buffered would arrive in batches
 * minutes later - which would defeat the entire point.
 */
function macWatchJs() {
  return `ObjC.import('AppKit');

function say(line) {
  const s = $.NSString.alloc.initWithUTF8String(line + '\\n');
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(s.dataUsingEncoding($.NSUTF8StringEncoding));
}

ObjC.registerSubclass({
  name: 'HalyraFocusWatch',
  methods: {
    'launched:': {
      types: ['void', ['id']],
      implementation: function (note) {
        try {
          const app = note.userInfo.objectForKey('NSWorkspaceApplicationKey');
          const name = app.isNil() ? '' : ObjC.unwrap(app.localizedName);
          if (name) say('${START}' + name);
        } catch (e) { /* a launch we could not name is still a launch; the sweep will see it */ }
      },
    },
  },
});

const observer = $.HalyraFocusWatch.alloc.init;
const centre = $.NSWorkspace.sharedWorkspace.notificationCenter;
centre.addObserverSelectorNameObject(observer, 'launched:', $.NSWorkspaceDidLaunchApplicationNotification, $());
say('${READY} nsworkspace');
$.NSRunLoop.currentRunLoop.run;
`;
}

module.exports = { winWatchPs1, macWatchJs, READY, START };
