'use strict';
/**
 * Whether this build is signed, and with what.
 *
 * Signing needs a certificate, which costs money and is tied to a verified
 * identity, so most builds — every one on a fresh clone, and every one in CI
 * until the secrets are set — are unsigned. That is a state to support
 * properly rather than a broken build: with nothing configured this returns an
 * empty overlay and the build comes out exactly as it did before any of this
 * existed. Put the credentials in the environment and the same command signs.
 *
 * One source of truth, because two things need the answer: the builder config
 * and the ad-hoc signing hook, which must get out of the way when a real
 * Developer ID is present.
 */

/** Windows: Azure Artifact Signing (what Microsoft used to call Trusted Signing). */
function azure(env) {
  const account = env.AZURE_CODE_SIGNING_ACCOUNT;
  const profile = env.AZURE_CERT_PROFILE;
  const endpoint = env.AZURE_SIGN_ENDPOINT;
  if (!account || !profile || !endpoint) return null;
  return {
    endpoint,
    codeSigningAccountName: account,
    certificateProfileName: profile,
    // Must match the certificate's CN, or NSIS's uninstaller check fails.
    ...(env.WIN_PUBLISHER_NAME ? { publisherName: env.WIN_PUBLISHER_NAME } : {}),
  };
}

/**
 * Windows: a certificate in the machine's own store. This is the route for the
 * cloud certificates sold to individuals (Certum SimplySign and the like):
 * their key never leaves the provider, a desktop agent puts the certificate in
 * the store, and signtool reaches it from there. It needs that agent running,
 * so it is a build on a real Windows machine, not in CI.
 */
function certStore(env) {
  const sha1 = env.WIN_CERT_SHA1;
  const subject = env.WIN_CERT_SUBJECT;
  if (!sha1 && !subject) return null;
  return {
    ...(sha1 ? { certificateSha1: sha1 } : { certificateSubjectName: subject }),
    signingHashAlgorithms: ['sha256'],
    rfc3161TimeStampServer: env.WIN_TIMESTAMP_URL || 'http://timestamp.digicert.com',
    ...(env.WIN_PUBLISHER_NAME ? { publisherName: env.WIN_PUBLISHER_NAME } : {}),
  };
}

/**
 * macOS: a Developer ID, and notarization. Both are needed — an app that is
 * signed but not notarized still gets stopped on first launch. electron-builder
 * finds the certificate in the keychain (or unpacks CSC_LINK) by itself; what
 * it needs from us is permission to look, the hardened runtime that
 * notarization requires, and the entitlements that keep Electron working under
 * it. The team id is the switch, because notarization cannot happen without it.
 */
function mac(env) {
  const teamId = env.APPLE_TEAM_ID;
  if (!teamId) return null;
  const hasKey = Boolean(env.APPLE_API_KEY || env.APPLE_ID || env.APPLE_KEYCHAIN);
  return {
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    ...(env.APPLE_IDENTITY ? { identity: env.APPLE_IDENTITY } : {}),
    // Signing without notarizing would be half the job, but notarizing needs
    // App Store Connect credentials; without them, sign and say so.
    notarize: hasKey ? { teamId } : false,
  };
}

/** What is configured, as plain words — for build logs and for the self-test. */
function describe(env = process.env) {
  const parts = [];
  if (azure(env)) parts.push('Windows: Azure Artifact Signing');
  else if (certStore(env)) parts.push('Windows: certificate from the machine store');
  else if (env.WIN_CSC_LINK) parts.push('Windows: certificate file (WIN_CSC_LINK)');
  const m = mac(env);
  if (m) parts.push(m.notarize ? 'macOS: Developer ID + notarization' : 'macOS: Developer ID, not notarized');
  return parts.length ? parts.join('; ') : 'unsigned';
}

/** True once a real Developer ID is configured, so the ad-hoc hook stands down. */
function macSigned(env = process.env) {
  return Boolean(mac(env));
}

/**
 * The overlay electron-builder merges over the "build" field in package.json.
 *
 * `mac.identity` lives here rather than in the base config because the two
 * states need different things: null is how electron-builder is told not to
 * sign at all, and signing needs it absent so the certificate gets looked up —
 * and a merge can add a key but not take one away.
 */
function overlay(base, env = process.env) {
  const out = {};
  // Each section is rebuilt from the base rather than handed over as a
  // fragment: electron-builder would merge a fragment in, but how deeply is
  // its business, and a packaging config is not the place to find out.
  const win = azure(env) ? { azureSignOptions: azure(env) } : certStore(env) ? { signtoolOptions: certStore(env) } : null;
  if (win) out.win = { ...(base && base.win), ...win };
  out.mac = { ...(base && base.mac), ...(mac(env) || { identity: null }) };
  return out;
}

module.exports = { overlay, describe, macSigned };
