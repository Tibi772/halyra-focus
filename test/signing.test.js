'use strict';
// Signing is configured by environment, so the thing worth testing is what the
// builder config comes out as for each set of credentials — above all the empty
// set, because that is every build until a certificate is bought, and it must
// come out exactly as the unsigned build always did.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const signing = require('../build/signing.js');
const base = require('../package.json').build;

const resolve = (env) => ({ ...base, ...signing.overlay(base, env) });

test('with nothing configured the build is the unsigned one it always was', () => {
  const c = resolve({});
  // null is how electron-builder is told not to sign at all. It is the one
  // thing the unsigned overlay has to say, and the state the app has shipped
  // in from the start.
  assert.equal(c.mac.identity, null);
  assert.ok(!c.mac.hardenedRuntime, 'the hardened runtime belongs with a real certificate');
  assert.ok(!c.mac.notarize);
  assert.ok(!c.win.signtoolOptions && !c.win.azureSignOptions, 'nothing to sign Windows with');
  assert.equal(signing.describe({}), 'unsigned');
  assert.equal(signing.macSigned({}), false);
  // Everything else comes from package.json untouched — the targets and the
  // artifact names above all, because CI checks the installers by those names
  // and that check is what proves the config reached electron-builder at all.
  assert.deepEqual(c.mac.target, base.mac.target);
  assert.deepEqual(c.win.target, base.win.target);
  assert.equal(c.mac.artifactName, 'HalyraFocus-mac.${ext}');
  assert.equal(c.win.artifactName, 'HalyraFocus-Setup.${ext}');
  assert.equal(c.afterPack, 'build/adhoc-sign.js');
});

test('the installers are built through the API, not a config file', () => {
  // A separate electron-builder config file is read on macOS and silently
  // ignored on Windows, where the build then does nothing at all and still
  // exits 0. So the config goes in through the API, and the base stays in
  // package.json where electron-builder has always found it.
  const fs2 = require('fs');
  const pkg = require('../package.json');
  assert.ok(pkg.build && pkg.build.appId, 'the base config lives in package.json');
  for (const name of ['electron-builder.js', 'electron-builder.json', 'electron-builder.yml', 'build/electron-builder.base.json']) {
    assert.ok(!fs2.existsSync(path.join(__dirname, '..', name)), `${name} must not exist`);
  }
  for (const name of ['dist:mac', 'dist:win']) {
    assert.match(pkg.scripts[name], /^node tools\/dist\.js (mac|win)$/, `${name} must go through tools/dist.js`);
  }
  const dist = fs2.readFileSync(path.join(__dirname, '..', 'tools', 'dist.js'), 'utf8');
  assert.match(dist, /config: signing\.overlay\(base\)/, 'the overlay has to actually be passed');
  assert.match(dist, /process\.exit\(1\)/, 'a failed build must not exit 0');
});

test('Windows: Azure Artifact Signing needs all three of its settings', () => {
  const part = { AZURE_CODE_SIGNING_ACCOUNT: 'halyra', AZURE_CERT_PROFILE: 'halyra-public' };
  assert.ok(!signing.overlay(base, part).win, 'two out of three is not configured');
  const env = { ...part, AZURE_SIGN_ENDPOINT: 'https://weu.codesigning.azure.net', WIN_PUBLISHER_NAME: 'Halyra' };
  const c = resolve(env);
  assert.deepEqual(c.win.azureSignOptions, {
    endpoint: 'https://weu.codesigning.azure.net',
    codeSigningAccountName: 'halyra',
    certificateProfileName: 'halyra-public',
    publisherName: 'Halyra',
  });
  // electron-builder refuses a config that asks for both at once.
  assert.ok(!c.win.signtoolOptions, 'never both signing backends');
  assert.deepEqual(c.win.target, base.win.target, 'the rest of the Windows config is untouched');
  assert.match(signing.describe(env), /Azure/);
});

test('Windows: a certificate in the machine store is signed with a timestamp', () => {
  const env = { WIN_CERT_SHA1: 'AABBCC', WIN_PUBLISHER_NAME: 'Open Source Developer, Someone' };
  const c = resolve(env);
  assert.equal(c.win.signtoolOptions.certificateSha1, 'AABBCC');
  assert.deepEqual(c.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
  // Without a timestamp the signature dies with the certificate, about a year
  // from now, and every copy already downloaded stops verifying.
  assert.match(c.win.signtoolOptions.rfc3161TimeStampServer, /^http/);
  assert.ok(!c.win.azureSignOptions);
  const bySubject = resolve({ WIN_CERT_SUBJECT: 'Halyra' });
  assert.equal(bySubject.win.signtoolOptions.certificateSubjectName, 'Halyra');
  assert.ok(!bySubject.win.signtoolOptions.certificateSha1);
});

test('Windows: Azure is used ahead of a local certificate if both are set', () => {
  const c = resolve({
    AZURE_CODE_SIGNING_ACCOUNT: 'a', AZURE_CERT_PROFILE: 'p', AZURE_SIGN_ENDPOINT: 'https://e',
    WIN_CERT_SHA1: 'AABBCC',
  });
  assert.ok(c.win.azureSignOptions && !c.win.signtoolOptions);
});

test('macOS: the team id turns on the hardened runtime and drops identity: null', () => {
  assert.ok(!('identity' in base.mac), 'identity is decided by the overlay, not the base');
  const c = resolve({ APPLE_TEAM_ID: 'ABCDE12345' });
  assert.ok(!('identity' in c.mac), 'identity: null would stop electron-builder looking for the certificate');
  assert.equal(c.mac.hardenedRuntime, true, 'notarization requires it');
  assert.equal(c.mac.entitlements, 'build/entitlements.mac.plist');
  assert.equal(c.mac.entitlementsInherit, 'build/entitlements.mac.plist');
  assert.deepEqual(c.mac.target, base.mac.target);
  assert.equal(c.mac.extendInfo.NSAppleEventsUsageDescription, base.mac.extendInfo.NSAppleEventsUsageDescription);
  assert.equal(signing.macSigned({ APPLE_TEAM_ID: 'ABCDE12345' }), true, 'the ad-hoc hook must stand down');
});

test('macOS: notarization only when there are credentials for it', () => {
  // Signed but not notarized still gets stopped on first launch, so the state
  // is worth telling apart rather than claiming the app is ready.
  const signedOnly = resolve({ APPLE_TEAM_ID: 'ABCDE12345' });
  assert.equal(signedOnly.mac.notarize, false);
  assert.match(signing.describe({ APPLE_TEAM_ID: 'ABCDE12345' }), /not notarized/);
  const full = resolve({ APPLE_TEAM_ID: 'ABCDE12345', APPLE_API_KEY: '/tmp/asc.p8' });
  assert.deepEqual(full.mac.notarize, { teamId: 'ABCDE12345' });
  assert.match(signing.describe({ APPLE_TEAM_ID: 'ABCDE12345', APPLE_API_KEY: '/x' }), /notarization/);
});

test('the entitlements Electron needs under the hardened runtime are there', () => {
  const p = path.join(__dirname, '..', 'build', 'entitlements.mac.plist');
  const xml = fs.readFileSync(p, 'utf8');
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    // Website blocking reaches browser tabs through Apple Events; under a
    // hardened runtime without this the request is refused, not asked.
    'com.apple.security.automation.apple-events',
  ]) {
    assert.ok(xml.includes(`<key>${key}</key>`), `missing entitlement ${key}`);
  }
  assert.match(xml, /^<\?xml version="1\.0"/);
  assert.equal((xml.match(/<dict>/g) || []).length, (xml.match(/<\/dict>/g) || []).length);
});

test('checksums are written in the format sha256sum reads back', () => {
  const sums = require('../tools/checksums.js');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'halyra-sums-'));
  fs.writeFileSync(path.join(dir, 'HalyraFocus-Setup.exe'), 'installer');
  fs.writeFileSync(path.join(dir, 'HalyraFocus-mac.dmg'), 'disk image');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not an installer');
  const list = sums.sums(dir);
  assert.deepEqual(list.map((f) => f.name), ['HalyraFocus-Setup.exe', 'HalyraFocus-mac.dmg']);
  assert.equal(list[0].sha256, require('crypto').createHash('sha256').update('installer').digest('hex'));
  assert.match(sums.render(list), /^[0-9a-f]{64} {2}HalyraFocus-Setup\.exe\n[0-9a-f]{64} {2}HalyraFocus-mac\.dmg\n$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the workflow never defines a signing variable it has no value for', () => {
  // electron-builder reads "CSC_LINK is defined" as "a certificate was
  // supplied", so a secret that is not set must not reach the build as an
  // empty string — it has to be absent. Which means the only place a secret
  // may be used is inside a step that runs conditionally and writes it to
  // GITHUB_ENV, never in a step's env: block.
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build.yml'), 'utf8');
  const offenders = yml.split('\n')
    .filter((l) => /\$\{\{\s*secrets\./.test(l))
    .filter((l) => !/^\s*HAS_[A-Z_]+:/.test(l))        // the flags, which are meant to be empty
    .filter((l) => !/^\s*(echo|printf)\s/.test(l));    // written into GITHUB_ENV by a conditional step
  assert.deepEqual(offenders, [], 'a secret is being passed straight into a step');
  for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_TEAM_ID', 'AZURE_CERT_PROFILE']) {
    assert.ok(!new RegExp(`^\\s+${name}:`, 'm').test(yml), `${name} must not be declared as step env`);
  }
});
