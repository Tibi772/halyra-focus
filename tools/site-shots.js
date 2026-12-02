#!/usr/bin/env node
/**
 * The screenshots on the website, taken from the real app.
 *
 * They used to be captured by hand, which is why some of them went on showing
 * a feature for weeks after it had been replaced. This takes them from the
 * same preview build the UI tests use, so a shot can never show something the
 * app does not do - rerun it whenever a view changes.
 *
 *   node tools/ui-preview.js && node tools/site-shots.js [name ...]
 */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const PREVIEW = path.join(__dirname, '..', 'preview', 'renderer', 'index.html');
const OUT = path.join(__dirname, '..', 'website-src', 'assets', 'shots');
const W = 1680;
const H = 1140;

// name → the preview hash that produces it, with {lang} filled in per
// language. One entry per picture the site uses.
const SHOTS = {
  island: 'scenario=idle-{lang}&view=island',
  forest: 'scenario=idle-{lang}&view=stats&scrollTo=.card.garden',
  grow: 'scenario=active-{lang}&view=focus',
};

async function main() {
  if (!fs.existsSync(PREVIEW)) throw new Error('run tools/ui-preview.js first');
  const want = process.argv.slice(2);
  const names = want.length ? want : Object.keys(SHOTS);
  const browser = await chromium.launch();
  for (const name of names) {
    const q = SHOTS[name];
    if (!q) throw new Error(`no such shot: ${name}`);
    for (const lang of ['en', 'hu']) {
      const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
      await page.goto(`file://${PREVIEW}#${q.replace('{lang}', lang)}`);
      await page.waitForTimeout(1600);
      const png = path.join(OUT, `${name}-${lang}.png`);
      await page.screenshot({ path: png });
      await page.close();
      if (errs.length) throw new Error(`${name}-${lang}: ${errs[0]}`);
      console.log(`${name}-${lang}  ${errs.length ? 'ERRORS' : 'ok'}`);
    }
  }
  await browser.close();
}

main().catch((e) => { console.error(e.message); process.exit(1); });
