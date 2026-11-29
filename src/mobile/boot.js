'use strict';
// Phone entry point: Node-ish globals, then the shared desktop "brain" (main.js)
// and the shared UI bridge (preload.js), both unchanged.
const { Buffer } = require('./shims/buffer');

window.global = window;
window.Buffer = Buffer;
window.process = { argv: [], env: {}, platform: 'android', versions: {}, nextTick: (fn, ...a) => Promise.resolve().then(() => fn(...a)) };
if (!window.setImmediate) window.setImmediate = (fn, ...a) => setTimeout(fn, 0, ...a);
window.__halyraErrors = [];
// "Script error." is all window.onerror gives for a script the WebView treats
// as cross-origin, which makes a failing run impossible to diagnose. The error
// object itself still carries the stack, so record that when it is there.
window.addEventListener('error', (e) => {
  const err = e && e.error;
  const where = e && e.filename ? ` (${String(e.filename).split('/').pop()}:${e.lineno}:${e.colno})` : '';
  window.__halyraErrors.push(err && (err.stack || err.message) ? `${err.message || err}${where}\n${String(err.stack || '').split('\n').slice(0, 4).join('\n')}` : `${String((e && e.message) || e)}${where}`);
});
window.addEventListener('unhandledrejection', (e) => { window.__halyraErrors.push(`unhandled: ${e.reason && (e.reason.stack || e.reason.message || e.reason)}`); });
document.documentElement.classList.add('is-mobile');

require('../main/main.js');
require('../preload.js');
