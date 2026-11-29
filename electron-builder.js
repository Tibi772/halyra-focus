'use strict';
// electron-builder reads this file - the name matters, it is one of the ones
// it looks for - instead of a "build" field in package.json,
// because part of the config depends on what credentials are available: see
// build/signing.js. The unchanging part lives in build/electron-builder.base.json,
// so an unsigned build is exactly the base, unchanged.
const base = require('./build/electron-builder.base.json');
const signing = require('./build/signing.js');

const config = { ...base, ...signing.overlay(base) };
console.log(`  • signing: ${signing.describe()}`);
module.exports = config;
