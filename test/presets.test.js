'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('the one-click recipes block the hole and leave the useful part', () => {
  const { PRESETS } = require('../src/core/presets');
  const { urlBlocked } = require('../src/core/blockrules');
  const recipes = PRESETS.filter((p) => p.recipe);
  assert.ok(recipes.length >= 6, 'there should be a recipe for each site people split');

  for (const r of recipes) {
    assert.ok(r.paths && r.paths.length, `${r.id} needs paths`);
    assert.equal(r.sites.length, 0, `${r.id} must not block the whole site`);
    assert.equal(r.apps.length, 0, `${r.id} must not close an app`);
    assert.ok(r.sub && r.sub.en && r.sub.hu, `${r.id} needs a line saying what survives`);
  }

  const paths = recipes.flatMap((r) => r.paths);
  const rules = { hosts: [], paths };
  const blocked = [
    'https://www.youtube.com/shorts/abc',
    'https://m.youtube.com/shorts/abc',
    'https://www.youtube.com/feed/trending',
    'https://www.reddit.com/r/all/',
    'https://old.reddit.com/r/popular/',
    'https://www.instagram.com/reels/xyz',
    'https://www.instagram.com/explore/',
    'https://x.com/explore',
    'https://www.linkedin.com/feed/',
    'https://www.tiktok.com/foryou',
    'https://www.facebook.com/watch/',
  ];
  const kept = [
    'https://www.youtube.com/watch?v=abc',
    'https://www.youtube.com/feed/subscriptions',
    'https://www.reddit.com/r/halyra/',
    'https://www.instagram.com/direct/inbox/',
    'https://x.com/messages',
    'https://www.linkedin.com/jobs/',
    'https://www.tiktok.com/@someone/video/1',
    'https://www.facebook.com/events/',
    'https://mail.google.com/',
  ];
  for (const u of blocked) assert.ok(urlBlocked(u, rules), `should be blocked: ${u}`);
  for (const u of kept) assert.equal(urlBlocked(u, rules), null, `should stay open: ${u}`);
});
