'use strict';
// electron-builder reads this file instead of a "build" field in package.json,
// and finds it by name: electron-builder.{js,cjs,json,yml,…}. Do not rename it,
// and do not pass it with --config either - that made the Windows build exit
// without doing anything at all. The name is the whole mechanism; the step in
// CI that checks the installers exist is what proves it still works.
// because part of the config depends on what credentials are available: see
// build/signing.js. The unchanging part lives in build/electron-builder.base.json,
// so an unsigned build is exactly the base, unchanged.
const base = require('./build/electron-builder.base.json');
const signing = require('./build/signing.js');

const config = { ...base, ...signing.overlay(base) };
console.log(`  • signing: ${signing.describe()}`);
module.exports = config;
