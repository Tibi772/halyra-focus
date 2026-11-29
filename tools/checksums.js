'use strict';
// Writes SHA256SUMS.txt next to the installers.
//
// An unsigned installer makes Windows and macOS warn, and no amount of copy on
// a website fixes that. What it does fix is the other half of the problem: a
// download that was tampered with on the way. Publishing the hashes lets anyone
// who cares check that the file they got is the file the build produced, and
// costs nothing. The format is the one sha256sum and shasum -c already read.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EXT = new Set(['.dmg', '.exe', '.zip', '.apk', '.blockmap']);

function hash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sums(dir) {
  return fs.readdirSync(dir)
    .filter((n) => EXT.has(path.extname(n).toLowerCase()))
    .sort()
    .map((n) => ({ name: n, sha256: hash(path.join(dir, n)), bytes: fs.statSync(path.join(dir, n)).size }));
}

function render(list) {
  return list.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n';
}

if (require.main === module) {
  const dir = process.argv[2] || 'dist';
  const list = sums(dir);
  if (!list.length) {
    console.error(`no installers found in ${dir}`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), render(list));
  for (const f of list) console.log(`${f.sha256}  ${f.name}  (${(f.bytes / 1048576).toFixed(1)} MB)`);
}

module.exports = { sums, render, hash };
