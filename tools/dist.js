'use strict';
// Builds the installers.
//
// electron-builder is driven through its Node API rather than its CLI, because
// the config is not fixed: part of it depends on which signing credentials
// exist (build/signing.js). A separate electron-builder.js config file would
// be the obvious way to do that, and it works on macOS — but on Windows it is
// never read, and electron-builder then exits without building anything and
// without saying so. The API takes the same object on both platforms and needs
// no file to be found.
//
// What is passed here is only the overlay. electron-builder merges it over the
// "build" field in package.json, which stays the base.
const { build, Platform } = require('electron-builder');
const signing = require('../build/signing.js');
const base = require('../package.json').build;

const which = process.argv[2];
const targets = { mac: () => Platform.MAC.createTarget(), win: () => Platform.WINDOWS.createTarget() }[which];
if (!targets) {
  console.error('usage: node tools/dist.js mac|win');
  process.exit(2);
}

console.log(`  • signing: ${signing.describe()}`);
build({ targets: targets(), config: signing.overlay(base), publish: 'never' })
  .then((files) => { for (const f of files) console.log(`  • built ${f}`); })
  .catch((err) => { console.error(err && err.stack ? err.stack : err); process.exit(1); });
