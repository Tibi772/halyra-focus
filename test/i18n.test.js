'use strict';
const test = require('node:test');
const assert = require('node:assert');
const I = require('../src/shared/i18n.js');

const LANGS = ['en', 'hu'];

test('both languages say the same things', () => {
  // A key that exists in one language and not the other shows the key itself
  // to half the users - and it is invisible to anyone writing in the other
  // language, which is exactly how it gets shipped.
  const [en, hu] = LANGS.map((l) => Object.keys(I.STR[l]));
  assert.deepEqual(en.filter((k) => !(k in I.STR.hu)), [], 'missing from Hungarian');
  assert.deepEqual(hu.filter((k) => !(k in I.STR.en)), [], 'missing from English');
  assert.ok(en.length > 500, 'and the file is still the whole UI');
});

test('nothing was left in English in the Hungarian file', () => {
  // Copy-paste leaves the English string sitting under a Hungarian key. Short
  // strings legitimately match across the two ("Pomodoro", "OK", "PIN"), so
  // this only looks at sentences, where a match is never a coincidence.
  const same = Object.keys(I.STR.en).filter((k) => I.STR.hu[k] === I.STR.en[k] && String(I.STR.en[k]).length > 14);
  assert.deepEqual(same, [], 'untranslated');
});

test('every placeholder in a string is filled by both languages', () => {
  // {n} in English and {db} in Hungarian means one of them prints a brace at
  // somebody. The two have to ask the caller for the same things.
  const holes = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const bad = Object.keys(I.STR.en).filter((k) => holes(I.STR.en[k]) !== holes(I.STR.hu[k]));
  assert.deepEqual(bad, [], 'placeholders differ between languages');
});

test('a missing value is never printed as a brace', () => {
  // t() is called from a lot of places; one forgotten argument should not put
  // "{n}" on screen.
  for (const l of LANGS) {
    const t = I.make(l);
    assert.ok(!t('rz.minutes', {}).includes('{'), `${l} leaves a hole`);
    assert.equal(t('nope.not.a.key'), 'nope.not.a.key', 'an unknown key is its own name, not a crash');
  }
});
