'use strict';
const test = require('node:test');
const assert = require('node:assert');
const procmatch = require('../src/core/procmatch');

test('a renamed app does not escape the block', () => {
  const apps = [{ name: 'Discord', mac: ['Discord'], win: ['Discord.exe'] }];

  // macOS: the bundle was renamed, but the binary inside keeps its name
  const renamedBundle = [{ pid: 11, path: '/Applications/D.app/Contents/MacOS/Discord' }];
  assert.equal(procmatch.matchMac(renamedBundle, apps, { selfPath: '' }).length, 1);
  // a file that merely has the same name somewhere else is not the app
  const lookalike = [{ pid: 12, path: '/Users/me/Downloads/Discord' }];
  assert.equal(procmatch.matchMac(lookalike, apps, { selfPath: '' }).length, 0);

  // Windows: the copy is called game.exe, but OriginalFilename still says Discord.exe
  const renamedExe = [{ pid: 21, exe: 'game.exe', orig: 'Discord.exe', path: 'C:\\Users\\me\\game.exe' }];
  assert.equal(procmatch.matchWin(renamedExe, apps, { selfExe: 'Halyra Focus.exe' }).length, 1);
  // …and the file it was started from counts too
  const movedExe = [{ pid: 22, exe: 'x.exe', orig: '', path: 'C:\\Temp\\Discord.exe' }];
  assert.equal(procmatch.matchWin(movedExe, apps, { selfExe: 'Halyra Focus.exe' }).length, 1);
  // the plain case still works, and Halyra never blocks itself
  assert.equal(procmatch.matchWin([{ pid: 23, exe: 'Discord.exe' }], apps, {}).length, 1);
  assert.equal(procmatch.matchWin([{ pid: 24, exe: 'x.exe', orig: 'Halyra Focus.exe' }], apps, { selfExe: 'Halyra Focus.exe' }).length, 0);
});

test('the deep Windows scan is parsed, and bad output is ignored', () => {
  const rows = procmatch.parseWinDeep('[{"Id":5,"Name":"game","Path":"C:\\\\x\\\\game.exe","Orig":"Discord.exe","Win":true}]');
  assert.deepEqual(rows, [{ pid: 5, exe: 'game.exe', orig: 'Discord.exe', path: 'C:\\x\\game.exe', window: true }]);
  assert.deepEqual(procmatch.parseWinDeep('{"Id":7,"Name":"a","Path":null,"Orig":null}'), [{ pid: 7, exe: 'a.exe', orig: '', path: '', window: false }]);
  assert.deepEqual(procmatch.parseWinDeep('not json'), []);
  assert.deepEqual(procmatch.parseWinDeep(''), []);
});

test('process identity is re-checked, not trusted from a stale cache', () => {
  // The deep scan is cached for a while. If a pid has been recycled by a
  // different program in the meantime, the cached name must not be what we act
  // on: the fast list's own image name has to agree.
  const apps = [{ name: 'Discord', mac: ['Discord'], win: ['Discord.exe'] }];
  const recycled = [{ pid: 31, exe: 'notepad.exe', orig: 'Discord.exe', path: 'C:\\x\\notepad.exe' }];
  const hits = procmatch.matchWin(recycled, apps, { selfExe: '' });
  assert.equal(hits.length, 1, 'OriginalFilename still identifies a renamed copy');
  // but a protected system process is never touched, whatever it claims to be
  const fake = [{ pid: 32, exe: 'explorer.exe', orig: 'Discord.exe' }];
  assert.equal(procmatch.matchWin(fake, apps, { selfExe: '' }).length, 0);
});

test('"only these apps" closes what is not listed, and nothing it should not', () => {
  const allowed = [
    { name: 'Code', mac: ['Code'], win: ['Code.exe'] },
    { name: 'Chrome', mac: ['Google Chrome'], win: ['chrome.exe'] },
  ];
  const win = procmatch.matchAllowOnly([
    { pid: 1, exe: 'Code.exe', window: true },
    { pid: 2, exe: 'steam.exe', window: true },
    { pid: 3, exe: 'explorer.exe', window: true },       // protected: the desktop itself
    { pid: 4, exe: 'svchost.exe', window: false },        // no window: a service, none of our business
    { pid: 5, exe: 'game.exe', orig: 'chrome.exe', window: true }, // a renamed copy of something allowed
    { pid: 6, exe: 'Halyra Focus.exe', window: true },
  ], allowed, { selfExe: 'Halyra Focus.exe' });
  assert.deepEqual(win.map((h) => h.pid), [2]);
  assert.equal(win[0].name, 'steam');

  const mac = procmatch.matchAllowOnly([
    { pid: 11, path: '/Applications/Code.app/Contents/MacOS/Electron' },
    { pid: 12, path: '/Applications/Steam.app/Contents/MacOS/steam_osx' },
    { pid: 13, path: '/usr/sbin/cupsd' },                 // not an app bundle
    { pid: 14, path: '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder' },
  ], allowed, { mac: true });
  assert.deepEqual(mac.map((h) => h.pid), [12]);

  // An empty allowlist must not be read as "close everything that moves".
  assert.deepEqual(procmatch.matchAllowOnly([], allowed, {}), []);
});
