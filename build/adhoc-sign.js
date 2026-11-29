// electron-builder afterPack hook.
// Without a paid Apple Developer ID the app is not signed. Apple Silicon Macs
// refuse to run binaries whose signature was broken by repackaging ("app is
// damaged"), so we re-sign the finished bundle ad-hoc. Users then only see the
// normal "unidentified developer" prompt (see README → "Opening on macOS").
// With a real Developer ID configured (see build/signing.js) this hook stands
// down: electron-builder signs properly a moment later, and an ad-hoc
// signature in between is at best wasted work.
const { execFileSync } = require('child_process');
const path = require('path');
const signing = require('./signing.js');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (signing.macSigned()) return;
  // Universal builds pack x64 and arm64 into temp folders first; only sign the merged app.
  if (/-temp$/.test(context.appOutDir)) return;
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  console.log(`  • ad-hoc signing ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
