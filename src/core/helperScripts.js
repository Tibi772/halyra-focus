'use strict';
// The privileged "helper" is installed once (one admin prompt). Afterwards the
// app only writes a plain list of domains to a user-writable file and the
// helper, running as root/SYSTEM, mirrors it into the hosts file. The helper
// validates every line, so the worst a rogue process could do with that file
// is block extra sites — it can never redirect a domain somewhere else.
const BRAND = require('../shared/brand');
const { POLICY_ALWAYS_ALLOW, safeSearchLines } = require('./hosts');

const DOMAIN_RE_POSIX = '^[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)+$';

const MAC = {
  helperDir: `/Library/Application Support/${BRAND.short}`,
  helperScript: `/Library/Application Support/${BRAND.short}/helper.sh`,
  plist: `/Library/LaunchDaemons/${BRAND.helperLabel}.plist`,
  rulesDir: `/Users/Shared/${BRAND.short}`,
  rules: `/Users/Shared/${BRAND.short}/blocklist.txt`,
  hosts: '/etc/hosts',
};

function macHelperSh() {
  return `#!/bin/sh
# ${BRAND.name} helper - mirrors the user's blocklist into /etc/hosts.
# halyra-helper-version: ${HELPER_VERSION.mac}
# Runs as root via launchd. It only writes "0.0.0.0 <domain>" and ":: <domain>"
# lines for strictly validated domain names, inside its own marked section.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
RULES='${MAC.rules}'
HOSTS='${MAC.hosts}'
# Running as root, the installed copy ignores the environment entirely: a user
# process that could set HALYRA_HOSTS would otherwise pick where root writes.
# Only a copy run from somewhere else (the test harness) honours the overrides.
if [ "$0" = '${MAC.helperScript}' ]; then
  for p in '${MAC.helperDir}' '${MAC.helperScript}'; do
    [ "$(stat -f '%u' "$p" 2>/dev/null)" = "0" ] || exit 7
    if [ -n "$(find "$p" -maxdepth 0 -perm +0022 2>/dev/null)" ]; then exit 7; fi
  done
else
  RULES="\${HALYRA_RULES:-$RULES}"
  HOSTS="\${HALYRA_HOSTS:-$HOSTS}"
fi
BEGIN='${BRAND.hostsMarkerBegin}'
END='${BRAND.hostsMarkerEnd}'
TMP=$(mktemp "\${TMPDIR:-/tmp}/${BRAND.short}.XXXXXX") || exit 1
trap 'rm -f "$TMP" "$TMP.d"' EXIT
[ -f "$HOSTS" ] || : > "$HOSTS"
awk -v b="$BEGIN" -v e="$END" '$0==b{s=1;next} $0==e{s=0;next} !s{print}' "$HOSTS" > "$TMP" || exit 1
DOMAINS=""
SAFE=""
if [ -f "$RULES" ] && [ ! -L "$RULES" ]; then
  EXP=$(sed -n 's/^# expires=\\([0-9][0-9]*\\)$/\\1/p' "$RULES" | head -n 1)
  NOW=$(date +%s)
  if [ -z "$EXP" ] || [ "$NOW" -lt "$EXP" ]; then
    DOMAINS=$(head -n 20000 "$RULES" | grep -E '${DOMAIN_RE_POSIX}' | sort -u)
    if grep -qx '# safesearch' "$RULES"; then SAFE=1; fi
  fi
fi
if [ -n "$DOMAINS" ] || [ -n "$SAFE" ]; then
  {
    echo "$BEGIN"
    for d in $DOMAINS; do printf '0.0.0.0 %s\\n:: %s\\n' "$d" "$d"; done
    if [ -n "$SAFE" ]; then
      # Fixed SafeSearch addresses (Google, YouTube, Bing); a blocked host stays blocked.
      printf '%s\\n' "$DOMAINS" > "$TMP.d"
      awk 'NR==FNR{b[$1]=1;next} !($2 in b)' "$TMP.d" - <<'SAFEEOF'
${safeSearchLines().join('\n')}
SAFEEOF
    fi
    echo "$END"
  } >> "$TMP"
fi
if ! cmp -s "$TMP" "$HOSTS"; then
  cat "$TMP" > "$HOSTS"
  if [ -z "$HALYRA_NOFLUSH" ]; then
    dscacheutil -flushcache 2>/dev/null
    killall -HUP mDNSResponder 2>/dev/null
  fi
fi
exit 0
`;
}
function macPlist() {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${BRAND.helperLabel}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>${esc(MAC.helperScript)}</string></array>
  <key>WatchPaths</key>
  <array><string>${esc(MAC.rules)}</string></array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>ThrottleInterval</key><integer>2</integer>
</dict>
</plist>
`;
}

/** Run as root. $1 = console user name, $2 = folder holding helper.sh + helper.plist */
function macInstallSh() {
  return `#!/bin/sh
set -e
PATH=/usr/bin:/bin:/usr/sbin:/sbin
U="$1"
SRC="$2"
H='${MAC.helperDir}'
R='${MAC.rulesDir}'
P='${MAC.plist}'
# Everything below runs as root, so every destination is treated as something
# that may already have been planted. Copying onto a symlink writes through it,
# and /Users/Shared is writable by everyone - so a folder or file that is not
# already the right kind of thing is removed rather than written to, and the
# scripts are installed (which replaces the target) rather than copied into it.
rm -rf "$H"
install -d -o root -g wheel -m 755 "$H"
install -o root -g wheel -m 755 "$SRC/helper.sh" "$H/helper.sh"
if [ -L "$R" ] || { [ -e "$R" ] && [ ! -d "$R" ]; }; then rm -f "$R"; fi
mkdir -p "$R" 2>/dev/null || true
B="$R/blocklist.txt"
# -h and install both refuse to write through a symlink: checking first and
# acting second leaves a gap in which this folder could become a link to
# somewhere else, and root following it would be the whole exploit. install
# writes a temp file and renames, so an existing link is replaced, not used.
if [ ! -f "$B" ] || [ -L "$B" ]; then install -o "$U" -m 644 /dev/null "$B"; fi
chown -h "$U" "$R"
chmod -h 755 "$R"
chown -h "$U" "$B"
chmod -h 644 "$B"
rm -f "$P"
install -o root -g wheel -m 644 "$SRC/helper.plist" "$P"
launchctl bootout system/${BRAND.helperLabel} 2>/dev/null || true
sleep 1
launchctl bootstrap system "$P" 2>/dev/null || launchctl load -w "$P"
launchctl kickstart -k system/${BRAND.helperLabel} 2>/dev/null || true
exit 0
`;
}

function macUninstallSh() {
  return `#!/bin/sh
PATH=/usr/bin:/bin:/usr/sbin:/sbin
H='${MAC.helperDir}'
R='${MAC.rulesDir}'
P='${MAC.plist}'
launchctl bootout system/${BRAND.helperLabel} 2>/dev/null || launchctl unload "$P" 2>/dev/null || true
rm -f "$P"
if [ -f "$H/helper.sh" ] && [ ! -L "$H/helper.sh" ]; then
  B="$R/blocklist.txt"
  if [ -f "$B" ] && [ ! -L "$B" ]; then : > "$B"; fi
  /bin/sh "$H/helper.sh" || true
fi
# A tampered folder makes the helper refuse to run, so the section comes out
# here as well - this script is already root.
if grep -qxF '${BRAND.hostsMarkerBegin}' '${MAC.hosts}' 2>/dev/null; then
  T=$(mktemp "\${TMPDIR:-/tmp}/${BRAND.short}.XXXXXX") || exit 1
  awk -v b='${BRAND.hostsMarkerBegin}' -v e='${BRAND.hostsMarkerEnd}' '$0==b{s=1;next} $0==e{s=0;next} !s{print}' '${MAC.hosts}' > "$T" && cat "$T" > '${MAC.hosts}'
  rm -f "$T"
fi
rm -rf "$H" "$R"
dscacheutil -flushcache 2>/dev/null
killall -HUP mDNSResponder 2>/dev/null
exit 0
`;
}
const WIN = {
  task: `${BRAND.short}Helper`,
  dir: (programData) => `${programData}\\${BRAND.short}`,
};

// Bumped whenever a helper script changes, so the app can ask for a one-time update.
const HELPER_VERSION = { mac: 3, win: 9 };

function winHelperPs1() {
  return `# ${BRAND.name} helper - runs as SYSTEM, mirrors blocklist.txt into the hosts file
# and into Chrome / Edge / Brave policy (URLBlocklist / URLAllowlist).
# halyra-helper-version: ${HELPER_VERSION.win}
# It only writes "0.0.0.0 <domain>" and ":: <domain>" lines for strictly validated
# domain names, inside its own marked section, and only policy entries it owns.
#
# Because this runs as SYSTEM, it refuses to do anything at all unless its own
# folder and its own file are owned by Administrators/SYSTEM and cannot be
# written by anyone else: a script a standard user can edit is a free ride to
# SYSTEM, so if that is ever true the right move is to stop, not to carry on.
$ErrorActionPreference = 'SilentlyContinue'
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Me = $MyInvocation.MyCommand.Path
$RulesDir = Join-Path $Dir 'rules'
$Rules = Join-Path $RulesDir 'blocklist.txt'
$Legacy = Join-Path $Dir 'blocklist.txt'
$Owned = Join-Path $Dir 'policy-owned.txt'
$Status = Join-Path $Dir 'status.json'
$Sys32 = Join-Path $env:SystemRoot 'System32'
$env:PATH = "$Sys32;$(Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0');$env:SystemRoot"
$IpConfig = Join-Path $Sys32 'ipconfig.exe'
$GpUpdate = Join-Path $Sys32 'gpupdate.exe'
$HostsFile = Join-Path $Sys32 'drivers\\etc\\hosts'
$Begin = '${BRAND.hostsMarkerBegin}'
$End = '${BRAND.hostsMarkerEnd}'
$Re = '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
$PathRe = '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+/[a-z0-9._~%/+=,-]*$'
$PolicyRoots = @('SOFTWARE\\Policies\\Google\\Chrome', 'SOFTWARE\\Policies\\Microsoft\\Edge', 'SOFTWARE\\Policies\\BraveSoftware\\Brave', 'SOFTWARE\\Policies\\Chromium')
$Placeholder = 'halyra-focus-ended.invalid'
$SafeLines = @(${safeSearchLines().map((l) => `'${l}'`).join(', ')})
$script:Cleared = @{}
$AlwaysAllow = @(${POLICY_ALWAYS_ALLOW.map((x) => `'${x}'`).join(', ')})
$Utf8 = New-Object System.Text.UTF8Encoding($false)

# SYSTEM, Administrators, TrustedInstaller, and the two service groups Windows
# itself puts on system folders. Everything else is "someone else".
$Trusted = @('S-1-5-18', 'S-1-5-19', 'S-1-5-20', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
# A machine's policy can leave the creating account as the owner rather than
# the group, and some installers grant a named admin write access. An account
# that is already an administrator can do all of this anyway, so counting it as
# trusted removes false alarms without giving anything away.
#
# Read through ADSI rather than Get-LocalGroupMember: that cmdlet throws the
# whole call away if a single member SID will not resolve, which happens often
# enough on real machines, and here that would mean deciding a perfectly normal
# folder is hostile. $null means the list could not be built at all - told
# apart from an empty list, because "I do not know" and "nobody" lead to
# different decisions below.
$script:AdminSids = $null
$script:AdminsKnown = $false
function Get-AdminSids {
  if ($script:AdminsKnown) { return $script:AdminSids }
  $script:AdminsKnown = $true
  try {
    $group = [ADSI]"WinNT://./Administrators,group"
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($m in @($group.Invoke('Members'))) {
      try { $out.Add((New-Object Security.Principal.SecurityIdentifier(([ADSI]$m).InvokeGet('objectSID'), 0)).Value) } catch { }
    }
    if ($out.Count -gt 0) { $script:AdminSids = $out }
  } catch { }
  return $script:AdminSids
}

# Three answers, not two: yes, no, and cannot tell. Only a definite no is worth
# refusing to run over - refusing on "cannot tell" would turn blocking off on a
# machine where nothing is wrong, and the installer rebuilds the folder from
# scratch anyway, which is where the real protection is.
function Test-Trusted([string]$sid) {
  if ($Trusted -contains $sid) { return 1 }
  $admins = Get-AdminSids
  if ($null -eq $admins) { return 0 }
  if ($admins -contains $sid) { return 1 }
  return -1
}
$Dangerous = [Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteAttributes, WriteExtendedAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'

# True only if \`$p\` is owned by a trusted principal and grants no write-ish
# right to anyone else. The owner matters as much as the list: an owner always
# keeps the right to rewrite the permissions, whatever the permissions say.
function Test-Locked([string]$p) {
  try {
    $acl = Get-Acl -LiteralPath $p
    if (-not $acl) { return 'unreadable' }
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
    if (-not $owner) { return 'owner:unknown' }
    if ((Test-Trusted $owner.Value) -lt 0) { return "owner:$($owner.Value)" }
    foreach ($a in $acl.Access) {
      if ($a.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
      $sid = $a.IdentityReference
      if ($sid -isnot [Security.Principal.SecurityIdentifier]) { $sid = $sid.Translate([Security.Principal.SecurityIdentifier]) }
      # Here the other way round: a write grant is only allowed through for a
      # principal we can positively vouch for. An account we cannot place has
      # no business writing a script that runs as SYSTEM.
      if ((Test-Trusted $sid.Value) -eq 1) { continue }
      if (($a.FileSystemRights -band $Dangerous) -ne 0) { return "acl:$($sid.Value)" }
    }
    return ''
  } catch { return 'unreadable' }
}

function Test-Secure {
  foreach ($p in @($Dir, $Me)) {
    $why = Test-Locked $p
    if ($why -ne '') {
      $o = [pscustomobject]@{ secure = $false; reason = $why; path = $p; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
      try { [IO.File]::WriteAllText($Status, ($o | ConvertTo-Json -Compress), $Utf8) } catch { }
      return $false
    }
  }
  try { [IO.File]::WriteAllText($Status, "{""secure"":true,""at"":$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())}", $Utf8) } catch { }
  return $true
}

function Read-Rules {
  $r = @{ Domains = @(); Paths = @(); Allow = @(); Safe = $false }
  $src = $null
  foreach ($c in @($Rules, $Legacy)) { if (Test-Path -LiteralPath $c -PathType Leaf) { $src = $c; break } }
  if (-not $src) { return $r }
  $item = Get-Item -LiteralPath $src
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $r }
  $lines = @(Get-Content -LiteralPath $src -TotalCount 20000)
  foreach ($l in $lines) {
    if ($l -match '^# expires=(\\d+)$') {
      if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge [int64]$Matches[1]) { return $r }
    }
  }
  $r.Domains = @($lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -cmatch $Re } | Sort-Object -Unique)
  $r.Paths = @($lines | Where-Object { $_ -cmatch '^# path ' } | ForEach-Object { $_.Substring(7).Trim() } | Where-Object { $_ -cmatch $PathRe } | Sort-Object -Unique)
  $r.Allow = @($lines | Where-Object { $_ -cmatch '^# allow ' } | ForEach-Object { $_.Substring(8).Trim() } | Where-Object { $_ -cmatch $Re } | Sort-Object -Unique)
  $r.Safe = [bool]($lines | Where-Object { $_ -ceq '# safesearch' } | Select-Object -First 1)
  return $r
}

function Sync-Hosts($domains, $safe) {
  $old = ''
  if (Test-Path -LiteralPath $HostsFile) { $old = [IO.File]::ReadAllText($HostsFile) }
  $kept = New-Object System.Collections.Generic.List[string]
  $skip = $false
  foreach ($l in ($old -split "\\r?\\n")) {
    if ($l -ceq $Begin) { $skip = $true; continue }
    if ($l -ceq $End) { $skip = $false; continue }
    if (-not $skip) { $kept.Add($l) }
  }
  while ($kept.Count -gt 0 -and $kept[$kept.Count - 1] -eq '') { $kept.RemoveAt($kept.Count - 1) }
  if ($domains.Count -gt 0 -or $safe) {
    $kept.Add($Begin)
    foreach ($d in $domains) { $kept.Add("0.0.0.0 $d"); $kept.Add(":: $d") }
    if ($safe) { foreach ($l in $SafeLines) { $h = $l.Split(' ')[1]; if ($domains -notcontains $h) { $kept.Add($l) } } }
    $kept.Add($End)
  }
  $new = ($kept -join "\`r\`n") + "\`r\`n"
  if ($new -ne $old) {
    for ($i = 0; $i -lt 8; $i++) {
      try { [IO.File]::WriteAllText($HostsFile, $new, $Utf8); break } catch { Start-Sleep -Milliseconds 500 }
    }
    & $IpConfig /flushdns | Out-Null
  }
}

# Sets one list policy (e.g. ...\\Chrome\\URLBlocklist) to: entries owned by
# someone else (kept untouched) + ours. Returns the entries we now own.
function Set-ListPolicy([string]$path, [string[]]$want, $owned) {
  $hklm = [Microsoft.Win32.Registry]::LocalMachine
  $k = $hklm.OpenSubKey($path, $true)
  $cur = New-Object System.Collections.Generic.List[string]
  if ($k) {
    foreach ($n in @($k.GetValueNames() | Where-Object { $_ -match '^\\d+$' } | Sort-Object { [int]$_ })) { $cur.Add([string]$k.GetValue($n)) }
  }
  $final = New-Object System.Collections.Generic.List[string]
  foreach ($v in $cur) { if (-not $owned.ContainsKey("$path|$v") -and -not $final.Contains($v)) { $final.Add($v) } }
  $mine = New-Object System.Collections.Generic.List[string]
  foreach ($v in $want) { if ($v -and -not $final.Contains($v)) { $final.Add($v); $mine.Add($v) } }
  # Chrome/Edge apply changed values right away but keep a deleted list until
  # they restart. So an ended block first becomes a harmless placeholder entry,
  # which is removed a few minutes later.
  if ($want.Count -eq 0) {
    $hadOurs = $false
    foreach ($v in $cur) { if ($owned.ContainsKey("$path|$v") -and $v -ne $Placeholder) { $hadOurs = $true } }
    $hasPlaceholder = $cur.Contains($Placeholder) -and $owned.ContainsKey("$path|$Placeholder")
    $since = 0
    if ($script:Cleared.ContainsKey($path)) { $since = $script:Cleared[$path] }
    if ($hadOurs -or ($hasPlaceholder -and ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $since) -lt 300)) {
      if ($hadOurs) { $script:Cleared[$path] = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
      if (-not $final.Contains($Placeholder)) { $final.Add($Placeholder) }
      $mine.Add($Placeholder)
    }
  }
  if (($final -join "\`n") -cne ($cur -join "\`n")) {
    $script:PolicyChanged = $true
    if ($k) { foreach ($n in @($k.GetValueNames())) { if ($n -match '^\\d+$') { $k.DeleteValue($n) } } }
    if ($final.Count -gt 0) {
      if (-not $k) { $k = $hklm.CreateSubKey($path) }
      $i = 1
      foreach ($v in $final) { $k.SetValue([string]$i, [string]$v, [Microsoft.Win32.RegistryValueKind]::String); $i++ }
    }
  }
  if ($k) {
    $empty = ($k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0)
    $k.Close()
    if ($empty) { $hklm.DeleteSubKey($path, $false) }
  }
  return ,$mine
}

# SafeSearch as browser policy too (works even if a browser uses its own DNS).
# Only values we set are ever changed; an ended one becomes 0 for a few minutes
# (browsers keep deleted policies until restart), then it is removed.
function Set-DwordPolicy([string]$root, [string]$name, [int]$val, [bool]$on, $owned, $now) {
  $hklm = [Microsoft.Win32.Registry]::LocalMachine
  $id = "$root|$name"
  $k = $hklm.OpenSubKey($root, $true)
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  if ($on) {
    if (-not $k) { $k = $hklm.CreateSubKey($root) }
    $cur = $k.GetValue($name, $null)
    if ($cur -eq $null -or $owned.ContainsKey($id)) {
      if ($cur -ne $val) { $k.SetValue($name, $val, [Microsoft.Win32.RegistryValueKind]::DWord); $script:PolicyChanged = $true }
      $now.Add($id)
    }
  } elseif ($k -and $owned.ContainsKey($id)) {
    $cur = $k.GetValue($name, $null)
    if ($cur -ne $null -and $script:Once) {
      $k.DeleteValue($name, $false)
      $script:PolicyChanged = $true
    } elseif ($cur -ne $null -and $cur -ne 0) {
      $k.SetValue($name, 0, [Microsoft.Win32.RegistryValueKind]::DWord)
      $script:Cleared[$id] = $ts
      $script:PolicyChanged = $true
      $now.Add($id)
    } elseif ($cur -ne $null) {
      $since = 0
      if ($script:Cleared.ContainsKey($id)) { $since = $script:Cleared[$id] }
      if (($ts - $since) -lt 300) { $now.Add($id) } else { $k.DeleteValue($name, $false); $script:PolicyChanged = $true }
    }
  }
  if ($k) { $k.Close() }
}

function Sync-Policy($r) {
  $script:PolicyChanged = $false
  $block = New-Object System.Collections.Generic.List[string]
  $allow = New-Object System.Collections.Generic.List[string]
  if ($r.Allow.Count -gt 0) {
    $block.Add('*')
    foreach ($a in $r.Allow) { $allow.Add($a) }
    foreach ($a in $AlwaysAllow) { $allow.Add($a) }
  } else {
    $set = @{}
    foreach ($d in $r.Domains) { $set[$d] = $true }
    foreach ($d in $r.Domains) {
      $keep = $true
      $p = $d
      while ($p.Contains('.')) { $p = $p.Substring($p.IndexOf('.') + 1); if ($set.ContainsKey($p)) { $keep = $false; break } }
      if ($keep -and $block.Count -lt 1000) { $block.Add($d) }
    }
    foreach ($p in $r.Paths) { if ($block.Count -lt 1000) { $block.Add($p) } }
  }
  $owned = @{}
  if (Test-Path -LiteralPath $Owned) { foreach ($l in @(Get-Content -LiteralPath $Owned)) { if ($l) { $owned[$l] = $true } } }
  $now = New-Object System.Collections.Generic.List[string]
  foreach ($root in $PolicyRoots) {
    foreach ($v in (Set-ListPolicy "$root\\URLBlocklist" $block.ToArray() $owned)) { $now.Add("$root\\URLBlocklist|$v") }
    foreach ($v in (Set-ListPolicy "$root\\URLAllowlist" $allow.ToArray() $owned)) { $now.Add("$root\\URLAllowlist|$v") }
    Set-DwordPolicy $root 'ForceGoogleSafeSearch' 1 ([bool]$r.Safe) $owned $now
    Set-DwordPolicy $root 'ForceYouTubeRestrict' 2 ([bool]$r.Safe) $owned $now
    if ($root -like '*Edge') { Set-DwordPolicy $root 'ForceBingSafeSearch' 2 ([bool]$r.Safe) $owned $now }
    # Keep the (empty) browser key itself: Chrome/Edge only notice live policy
    # changes under a key that already existed when they started.
    $rk = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey($root)
    if ($rk) { $rk.Close() }
  }
  [IO.File]::WriteAllLines($Owned, [string[]]$now.ToArray())
  if ($script:PolicyChanged) {
    # Tell running browsers to re-read policy now (they listen for the Group
    # Policy refresh signal), so new blocks apply and ended ones disappear.
    Start-Sleep -Milliseconds 800
    Invoke-PolicyRefresh
  }
}

# gpupdate.exe is Windows' own signed tool and does what RefreshPolicyEx does.
# Calling it beats compiling a C# shim at run time: as SYSTEM that would mean
# writing a fresh assembly into a world-writable temp folder on every start.
function Invoke-PolicyRefresh {
  try { Start-Process -FilePath $GpUpdate -ArgumentList '/target:computer', '/force' -WindowStyle Hidden } catch { }
  foreach ($root in $PolicyRoots) {
    $rk = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey($root)
    if ($rk) { $rk.SetValue('HalyraFocusSync', 1, [Microsoft.Win32.RegistryValueKind]::DWord); $rk.DeleteValue('HalyraFocusSync', $false); $rk.Close() }
  }
}

function Sync-All {
  $r = Read-Rules
  Sync-Hosts $r.Domains $r.Safe
  Sync-Policy $r
}

if (-not (Test-Secure)) { exit 7 }

$script:Once = $args -contains '-Once'
if ($script:Once) { Sync-All; exit 0 }

$last = $null
$tick = 0
while ($true) {
  $stamp = ''
  foreach ($c in @($Rules, $Legacy)) {
    if (Test-Path -LiteralPath $c) { $f = Get-Item -LiteralPath $c; $stamp = "$($f.LastWriteTimeUtc.Ticks)-$($f.Length)"; break }
  }
  if ($stamp -ne $last -or $tick -ge 30) {
    # Re-checked here rather than only at start: permissions can be changed
    # under a running process, and carrying on would mean trusting them.
    if (-not (Test-Secure)) { exit 7 }
    Sync-All; $last = $stamp; $tick = 0
  }
  Start-Sleep -Seconds 2
  $tick += 2
}
`;
}
/**
 * The elevated installer. `helperHash` is the SHA-256 of the helper script this
 * build ships, so the installer can refuse bytes that are not the ones we meant
 * to install.
 */
function winInstallPs1(helperHash) {
  return `$ErrorActionPreference = 'Stop'
if (-not $Src) { $Src = $PSScriptRoot }
$Dir = Join-Path $env:ProgramData '${BRAND.short}'
$RulesDir = Join-Path $Dir 'rules'
$Task = '${WIN.task}'
$Sys32 = Join-Path $env:SystemRoot 'System32'
$Icacls = Join-Path $Sys32 'icacls.exe'
$Admins = '*S-1-5-32-544'
$HelperHash = '${String(helperHash).toUpperCase()}'
Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue

# Windows lets any standard user create a folder directly under C:\\ProgramData,
# and whoever creates a folder owns it. An owner can always grant itself write
# access back, no matter what the permissions say afterwards - so a folder we
# did not create ourselves is not a folder to install a SYSTEM script into.
# Who owns a path: 1 = SYSTEM or an administrator, -1 = somebody else,
# 0 = cannot tell. Read through ADSI because Get-LocalGroupMember throws the
# whole call away over one member SID that will not resolve.
function Get-OwnerTrust([string]$p) {
  $o = $null
  try {
    $acl = Get-Acl -LiteralPath $p
    if ($acl) { $o = $acl.GetOwner([Security.Principal.SecurityIdentifier]) }
  } catch { }
  if (-not $o) { return 0 }
  $script:LastOwner = $o.Value
  if ($o.Value -eq 'S-1-5-18' -or $o.Value -eq 'S-1-5-32-544') { return 1 }
  # This script is running elevated, so if it owns the folder, an
  # administrator owns the folder.
  try { if ($o.Value -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return 1 } } catch { }
  try {
    $group = [ADSI]"WinNT://./Administrators,group"
    $found = $false
    $any = $false
    foreach ($m in @($group.Invoke('Members'))) {
      try {
        $sid = (New-Object Security.Principal.SecurityIdentifier(([ADSI]$m).InvokeGet('objectSID'), 0)).Value
        $any = $true
        if ($sid -eq $o.Value) { $found = $true }
      } catch { }
    }
    if ($found) { return 1 }
    if ($any) { return -1 }
  } catch { }
  return 0
}
# Before: anything we cannot vouch for is removed and rebuilt. That is always
# available and always safe, so uncertainty costs nothing here.
if ((Test-Path -LiteralPath $Dir) -and (Get-OwnerTrust $Dir) -ne 1) {
  Remove-Item -LiteralPath $Dir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
& $Icacls $Dir /setowner $Admins /t /c | Out-Null
& $Icacls $Dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
# After: we have just created this folder ourselves, so only a definite "owned
# by someone else" is worth stopping for - and if it ever happens, say whose
# it is, because the exit code alone would send somebody hunting for a bug.
if ((Get-OwnerTrust $Dir) -lt 0) {
  Write-Output "helper folder is owned by $script:LastOwner"
  exit 1231
}

# Only now, with the folder closed, does the SYSTEM script land inside it - and
# it is written from bytes we hashed, not copied from a folder that could have
# been swapped between the password prompt and this line.
$bytes = [IO.File]::ReadAllBytes((Join-Path $Src 'helper.ps1'))
$sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '')
if ($sha -ne $HelperHash) { exit 1232 }
[IO.File]::WriteAllBytes((Join-Path $Dir 'helper.ps1'), $bytes)

# The rule list has to be writable by the person using the app, so it gets a
# folder of its own: the app can replace it atomically there, and nobody can
# drop a file next to a script that SYSTEM runs.
New-Item -ItemType Directory -Force -Path $RulesDir | Out-Null
& $Icacls $RulesDir /setowner $Admins /t /c | Out-Null
& $Icacls $RulesDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)M' | Out-Null
$Rules = Join-Path $RulesDir 'blocklist.txt'
if (-not (Test-Path -LiteralPath $Rules)) { New-Item -ItemType File -Path $Rules | Out-Null }
Remove-Item -LiteralPath (Join-Path $Dir 'blocklist.txt') -Force -ErrorAction SilentlyContinue

$Ps = Join-Path $Sys32 'WindowsPowerShell\\v1.0\\powershell.exe'
$Action = New-ScheduledTaskAction -Execute $Ps -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $Dir 'helper.ps1') + '"')
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
foreach ($k in @('HKLM:\\SOFTWARE\\Policies\\Google\\Chrome', 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge', 'HKLM:\\SOFTWARE\\Policies\\BraveSoftware\\Brave', 'HKLM:\\SOFTWARE\\Policies\\Chromium')) {
  if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force | Out-Null }
}
Register-ScheduledTask -TaskName $Task -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName $Task
exit 0
`;
}
function winUninstallPs1() {
  return `$ErrorActionPreference = 'SilentlyContinue'
$Dir = Join-Path $env:ProgramData '${BRAND.short}'
$Task = '${WIN.task}'
$Sys32 = Join-Path $env:SystemRoot 'System32'
Stop-ScheduledTask -TaskName $Task
Unregister-ScheduledTask -TaskName $Task -Confirm:$false
$Helper = Join-Path $Dir 'helper.ps1'
$ok = $false
if (Test-Path -LiteralPath $Helper) {
  foreach ($f in @((Join-Path $Dir 'rules\\blocklist.txt'), (Join-Path $Dir 'blocklist.txt'))) {
    if (Test-Path -LiteralPath $f) { Set-Content -LiteralPath $f -Value '' }
  }
  & $Helper -Once
  $ok = ($LASTEXITCODE -eq 0)
}
# If the helper would not run (a tampered folder makes it refuse), the section
# still has to come out of the hosts file - we are already running as admin.
if (-not $ok) {
  $h = Join-Path $Sys32 'drivers\\etc\\hosts'
  if (Test-Path -LiteralPath $h) {
    $keep = New-Object System.Collections.Generic.List[string]
    $skip = $false
    foreach ($l in ([IO.File]::ReadAllText($h) -split "\\r?\\n")) {
      if ($l -ceq '${BRAND.hostsMarkerBegin}') { $skip = $true; continue }
      if ($l -ceq '${BRAND.hostsMarkerEnd}') { $skip = $false; continue }
      if (-not $skip) { $keep.Add($l) }
    }
    [IO.File]::WriteAllText($h, (($keep -join "\`r\`n").TrimEnd() + "\`r\`n"), (New-Object System.Text.UTF8Encoding($false)))
  }
}
Remove-Item -LiteralPath $Dir -Recurse -Force
& (Join-Path $Sys32 'ipconfig.exe') /flushdns | Out-Null
exit 0
`;
}

/**
 * PowerShell that asks for elevation (one UAC prompt) and then runs `script`
 * from `dir` - but only after checking the bytes on disk against `hash`. The
 * check travels on the command line rather than in a file, and the verified
 * bytes are the ones executed, so there is no window in which the file on disk
 * could be swapped for another.
 */
function winVerifyingCommand(dir, script, hash, { elevate = true } = {}) {
  const inner = [
    "$ErrorActionPreference = 'Stop'",
    `$Src = '${String(dir).replace(/'/g, "''")}'`,
    `$b = [IO.File]::ReadAllBytes((Join-Path $Src '${script}'))`,
    "$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-', '')",
    `if ($h -ne '${String(hash).toUpperCase()}') { exit 1233 }`,
    'Invoke-Expression ([Text.Encoding]::UTF8.GetString($b))',
    'exit 0',
  ].join('\n');
  const enc = Buffer.from(inner, 'utf16le').toString('base64');
  if (!elevate) return { args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc] };
  const outer = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "  $ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    `  $p = Start-Process -FilePath $ps -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'`,
    '  exit $p.ExitCode',
    '} catch { exit 1223 }',
  ].join('\n');
  return { args: ['-NoProfile', '-NonInteractive', '-Command', outer] };
}
/** PowerShell one-liner that runs `scriptPath` elevated (UAC prompt) and returns its exit code. */
function winElevateCommand(scriptPath) {
  const p = String(scriptPath).replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "  $ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    `  $p = Start-Process -FilePath $ps -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${p}"'`,
    '  exit $p.ExitCode',
    '} catch { exit 1223 }',
  ].join('\n');
}

/** AppleScript that runs a shell script with an admin password prompt. */
function macElevateAppleScript(scriptPath, args, prompt) {
  const lit = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const parts = [`"/bin/sh " & quoted form of ${lit(scriptPath)}`];
  for (const a of args) parts.push(`" " & quoted form of ${lit(a)}`);
  return `do shell script ${parts.join(' & ')} with prompt ${lit(prompt)} with administrator privileges`;
}

module.exports = {
  HELPER_VERSION, MAC, WIN, macHelperSh, macPlist, macInstallSh, macUninstallSh,
  winHelperPs1, winInstallPs1, winUninstallPs1, winElevateCommand, winVerifyingCommand, macElevateAppleScript,
};
