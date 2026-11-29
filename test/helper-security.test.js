'use strict';
// The privileged helper runs as root/SYSTEM. These tests guard the properties
// that keep that from being a way into the machine, because every one of them
// is easy to undo by accident while editing the scripts for some other reason.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const helper = require('../src/core/helperScripts');

const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex').toUpperCase();

test('the helper version is past every build that had the folder holes', () => {
  assert.ok(helper.HELPER_VERSION.win >= 9, 'Windows helper must be 9 or newer');
  assert.ok(helper.HELPER_VERSION.mac >= 3, 'macOS helper must be 3 or newer');
  assert.match(helper.winHelperPs1(), new RegExp(`halyra-helper-version: ${helper.HELPER_VERSION.win}`));
  assert.match(helper.macHelperSh(), new RegExp(`halyra-helper-version: ${helper.HELPER_VERSION.mac}`));
});

test('Windows: the folder is locked down before the SYSTEM script is put in it', () => {
  const ps = helper.winInstallPs1(sha('x'));
  const lock = ps.indexOf('/inheritance:r');
  const write = ps.indexOf("WriteAllBytes((Join-Path $Dir 'helper.ps1')");
  assert.ok(lock > 0 && write > 0, 'both steps must be present');
  assert.ok(lock < write, 'permissions must be set before the script lands');
  // Any standard user may create a folder under ProgramData, and its creator
  // keeps the right to re-grant itself write access however the permissions
  // are set afterwards. So a pre-existing folder we do not own is not one to
  // install into.
  // Uncertainty about an existing folder costs nothing to resolve - remove and
  // rebuild - so the "before" check treats anything it cannot vouch for as
  // hostile. Afterwards, with a folder we just created, only a definite answer
  // is worth refusing over.
  assert.match(ps, /\(Get-OwnerTrust \$Dir\) -ne 1\) \{\n\s*Remove-Item -LiteralPath \$Dir -Recurse -Force/);
  assert.match(ps, /if \(\(Get-OwnerTrust \$Dir\) -lt 0\) \{/);
  assert.match(ps, /exit 1231/);
  // Get-LocalGroupMember throws the whole call away over one unresolvable
  // member SID, which would make a normal folder look hostile.
  assert.ok(!/Get-LocalGroupMember\s+-/.test(ps), 'admin membership is read through ADSI');
  assert.match(ps, /WinNT:\/\/\.\/Administrators,group/);
  assert.match(ps, /\/setowner \$Admins/);
  assert.ok(!/Copy-Item[^\n]*helper\.ps1/.test(ps), 'the script is written from verified bytes, not copied');
});

test('Windows: the rule list is writable, the script folder is not', () => {
  const ps = helper.winInstallPs1(sha('x'));
  const dirAcl = /\$Icacls \$Dir \/inheritance:r \/grant:r ([^\n]+)/.exec(ps);
  const rulesAcl = /\$Icacls \$RulesDir \/inheritance:r \/grant:r ([^\n]+)/.exec(ps);
  assert.ok(dirAcl && rulesAcl, 'both folders get an explicit set of permissions');
  // S-1-5-32-545 is Users: read and execute on the folder holding helper.ps1,
  // modify only inside the rules folder, where nothing is ever executed.
  assert.match(dirAcl[1], /S-1-5-32-545:\(OI\)\(CI\)RX/);
  assert.ok(!/S-1-5-32-545:\(OI\)\(CI\)[MF]/.test(dirAcl[1]), 'Users must not be able to write the script folder');
  assert.match(rulesAcl[1], /S-1-5-32-545:\(OI\)\(CI\)M/);
});

test('Windows: the installer only installs the helper this build shipped', () => {
  const script = helper.winHelperPs1();
  const ps = helper.winInstallPs1(sha(script));
  assert.ok(ps.includes(`$HelperHash = '${sha(script)}'`), 'the expected hash is baked in');
  assert.match(ps, /if \(\$sha -ne \$HelperHash\) \{ exit 1232 \}/);
  assert.notEqual(sha(script), sha(`${script}\n# tampered`), 'the hash must notice a changed script');
});

test('Windows: what runs elevated is checked against a hash from the command line', () => {
  const script = helper.winInstallPs1(sha('x'));
  const cmd = helper.winVerifyingCommand('C:\\Temp\\stage', 'install.ps1', sha(script));
  const joined = cmd.args.join(' ');
  const enc = /-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(joined);
  assert.ok(enc, 'the elevated call carries an encoded command');
  const inner = Buffer.from(enc[1], 'base64').toString('utf16le');
  assert.ok(inner.includes(sha(script)), 'the hash travels on the command line, not in a file');
  // The bytes that were hashed are the bytes that run: checking the file and
  // then handing its path to PowerShell would leave a gap in between.
  assert.match(inner, /Invoke-Expression \(\[Text\.Encoding\]::UTF8\.GetString\(\$b\)\)/);
  assert.match(inner, /exit 1233/);
  assert.match(joined, /-Verb RunAs/);
  assert.ok(helper.winVerifyingCommand('C:\\T', 'x.ps1', 'A').args.join(' ').length < 30000, 'must fit a command line');
  assert.ok(!helper.winVerifyingCommand('C:\\T', 'x.ps1', 'A', { elevate: false }).args.join(' ').includes('RunAs'));
});

test('Windows: the helper stops instead of running from a folder others can write', () => {
  const ps = helper.winHelperPs1();
  const check = ps.indexOf('if (-not (Test-Secure)) { exit 7 }');
  const loop = ps.indexOf('while ($true)');
  assert.ok(check > 0 && check < loop, 'the check comes before any work');
  assert.ok(ps.lastIndexOf('if (-not (Test-Secure)) { exit 7 }') > loop, 'and is repeated while running');
  // The owner of a file can always rewrite its permissions, so the owner is
  // checked as well as the permission list.
  assert.match(ps, /GetOwner\(\[Security\.Principal\.SecurityIdentifier\]\)/);
  assert.match(ps, /\(Test-Trusted \$owner\.Value\) -lt 0/, 'only a definite non-admin owner stops the helper');
  assert.match(ps, /\(Test-Trusted \$sid\.Value\) -eq 1/, 'but a write grant needs a definite yes');
  assert.ok(!/S-1-5-11|S-1-5-32-545/.test(/\$Trusted = @\(([^)]*)\)/.exec(ps)[1]), 'Users and Authenticated Users are not trusted');
  // Accounts that are already administrators are trusted too, which only
  // avoids false alarms: they can change any of this regardless.
  assert.match(ps, /WinNT:\/\/\.\/Administrators,group/);
  assert.ok(!/Get-LocalGroupMember\s+-/.test(ps), 'one unresolvable member SID must not decide this');
  assert.match(ps, /return 'unreadable'/, 'an unreadable permission list counts as unsafe');
});

test('Windows: the helper runs no code it compiled at run time, and names its tools in full', () => {
  const ps = helper.winHelperPs1();
  // As SYSTEM, Add-Type would write a fresh assembly into a world-writable
  // temp folder on every start; gpupdate.exe is Windows' own signed tool.
  assert.ok(!ps.includes('Add-Type'), 'no run-time compilation as SYSTEM');
  assert.ok(!/(^|[^.\w])ipconfig /m.test(ps.replace(/\$IpConfig/g, '')), 'ipconfig is called by full path');
  assert.match(ps, /\$IpConfig = Join-Path \$Sys32 'ipconfig\.exe'/);
  assert.match(ps, /\$GpUpdate = Join-Path \$Sys32 'gpupdate\.exe'/);
  assert.match(ps, /\$env:PATH = /, 'PATH is set rather than inherited');
});

test('macOS: the installed helper ignores the environment and checks its own folder', () => {
  const sh = helper.macHelperSh();
  const guard = sh.indexOf(`if [ "$0" = '${helper.MAC.helperScript}' ]`);
  assert.ok(guard > 0, 'the installed path is told apart from a copy run elsewhere');
  assert.ok(guard < sh.indexOf('HALYRA_RULES'), 'the guard comes before the overrides');
  assert.match(sh, /\[ "\$\(stat -f '%u' "\$p" 2>\/dev\/null\)" = "0" \] \|\| exit 7/);
  assert.match(sh, /-perm \+0022[^\n]*exit 7/);
});

test('macOS: the helper refuses to run as itself from a folder it does not own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyra-sec-'));
  const script = path.join(dir, 'helper.sh');
  const hostsFile = path.join(dir, 'hosts');
  fs.writeFileSync(hostsFile, '127.0.0.1 localhost\n');
  // Same script, told that it is the installed copy: the overrides must stop
  // working and the ownership check must fail, because this folder is ours and
  // not root's.
  fs.writeFileSync(script, helper.macHelperSh().split(helper.MAC.helperScript).join(script));
  fs.writeFileSync(path.join(dir, 'rules.txt'), '0.0.0.0 example.com\nexample.com\n');
  let code = 0;
  try {
    execFileSync('/bin/sh', [script], {
      env: { ...process.env, HALYRA_HOSTS: hostsFile, HALYRA_RULES: path.join(dir, 'rules.txt'), HALYRA_NOFLUSH: '1' },
      stdio: 'ignore',
    });
  } catch (e) { code = e.status; }
  assert.equal(code, 7, 'it exits rather than writing anything');
  assert.equal(fs.readFileSync(hostsFile, 'utf8'), '127.0.0.1 localhost\n', 'the file it was pointed at is untouched');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('macOS: nothing is written through a symlink, and no tree is chowned', () => {
  const sh = helper.macInstallSh();
  // /Users/Shared is writable by everyone, so this folder may already exist as
  // a link to somewhere else. Following it as root was the whole risk.
  assert.ok(!/\bcp\b/.test(sh), 'install replaces the target; cp writes through a link');
  assert.match(sh, /install -o root -g wheel -m 755 "\$SRC\/helper\.sh"/);
  assert.match(sh, /install -d -o root -g wheel -m 755 "\$H"/);
  assert.match(sh, /rm -rf "\$H"/);
  assert.ok(!/chown -R/.test(sh), 'a recursive chown can hand away anything inside');
  assert.match(sh, /chown -h "\$U" "\$R"/);
  assert.match(sh, /chmod -h 755 "\$R"/);
  assert.match(sh, /install -o "\$U" -m 644 \/dev\/null "\$B"/);
  const un = helper.macUninstallSh();
  assert.match(un, /\[ -f "\$B" \] && \[ ! -L "\$B" \]/, 'the uninstaller does not truncate through a link either');
});

test('every generated script is valid and fully resolved', () => {
  for (const [name, text] of Object.entries({
    'helper.ps1': helper.winHelperPs1(),
    'install.ps1': helper.winInstallPs1(sha('x')),
    'uninstall.ps1': helper.winUninstallPs1(),
    'helper.sh': helper.macHelperSh(),
    'install.sh': helper.macInstallSh(),
    'uninstall.sh': helper.macUninstallSh(),
    'helper.plist': helper.macPlist(),
  })) {
    // The shell scripts use ${VAR:-default} on purpose; anything else that
    // survives into the output would be a template that did not interpolate.
    const left = text.replace(/\$\{(HALYRA_RULES|HALYRA_HOSTS|TMPDIR):-/g, '');
    assert.ok(!left.includes('${'), `${name}: no unresolved template placeholder`);
    assert.ok(text.length > 200, `${name}: not empty`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyra-shsyn-'));
  for (const [name, text] of Object.entries({
    'helper.sh': helper.macHelperSh(), 'install.sh': helper.macInstallSh(), 'uninstall.sh': helper.macUninstallSh(),
  })) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, text);
    execFileSync('/bin/sh', ['-n', f]);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
