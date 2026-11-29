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
const base = require('../build/electron-builder.base.json');

const resolve = (env) => ({ ...base, ...signing.overlay(base, env) });

test('with nothing configured the config is the unsigned one, unchanged', () => {
  assert.deepEqual(signing.overlay(base, {}), {});
  assert.deepEqual(resolve({}), base);
  assert.equal(signing.describe({}), 'unsigned');
  assert.equal(signing.macSigned({}), false);
  // The file electron-builder actually reads must agree with that — and it
  // only reads it if the name is one of the ones it looks for. Getting that
  // wrong is silent: it falls back to defaults and builds the wrong thing.
  const fs2 = require('fs');
  assert.ok(fs2.existsSync(path.join(__dirname, '..', 'electron-builder.js')), 'the config must be named electron-builder.js');
  // Passing it with --config instead is not an option: that silently stopped
  // the Windows build from doing anything, so the file name is the mechanism
  // and nothing may override it.
  const scripts = require('../package.json').scripts;
  for (const name of ['dist:mac', 'dist:win']) {
    assert.ok(!/--config|[^a-z]-c\b/.test(scripts[name]), `${name} must let electron-builder find the config by name`);
  }
  delete require.cache[require.resolve('../electron-builder.js')];
  assert.deepEqual(require('../electron-builder.js'), base);
});

test('Windows: Azure Artifact Signing needs all three of its settings', () => {
  const part = { AZURE_CODE_SIGNING_ACCOUNT: 'halyra', AZURE_CERT_PROFILE: 'halyra-public' };
  assert.deepEqual(signing.overlay(base, part), {}, 'two out of three is not configured');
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
  assert.equal(base.mac.identity, null, 'the base config says do not sign');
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
