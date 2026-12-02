'use strict';
/**
 * Keeping a secret on disk.
 *
 * Used for the signed-in session. The operating system holds the key (Keychain
 * on macOS, DPAPI on Windows), so a file copied to another machine is useless
 * there - which is the point, and also why every read can legitimately fail.
 *
 * If the OS will not encrypt, nothing is written. A readable token on disk is
 * not a smaller problem than having to sign in again.
 */
const { safeStorage } = require('electron');

function encrypt(text) {
  if (!text) return null;
  if (!safeStorage.isEncryptionAvailable()) return null;
  return `enc:${safeStorage.encryptString(String(text)).toString('base64')}`;
}

function decrypt(stored) {
  if (!stored) return null;
  try {
    if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    // Written by an older version before OS encryption was used. Read once so
    // nobody is signed out by an update; it is re-saved encrypted after that.
    if (stored.startsWith('b64:')) return Buffer.from(stored.slice(4), 'base64').toString('utf8');
  } catch (_) { /* another machine, or the keychain said no */ }
  return null;
}

module.exports = { encrypt, decrypt };
