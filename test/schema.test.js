'use strict';
// The SQL that sets the account backend up lives in docs/*.sql, and it is the
// only description of it there is. These tests guard the two things that are
// invisible until they bite.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'docs');
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql'));
const sql = FILES.map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n');

test('there is SQL to read in the first place', () => {
  assert.ok(FILES.length >= 2, `expected the schema files, found ${FILES.join(', ')}`);
});

test('every table takes back the access Supabase grants by default', () => {
  // A new table in `public` is handed to anon and authenticated in full, and
  // RLS does not cover all of it: TRUNCATE ignores row-level security
  // entirely. So a table is not private until the grant is revoked, and
  // forgetting one line is invisible - which is exactly what happened to
  // halyra_ai_usage and halyra_plans.
  const tables = [...sql.matchAll(/create table if not exists\s+public\.(\w+)/g)].map((m) => m[1]);
  assert.ok(tables.length >= 4, `expected the app's tables, found ${tables.join(', ')}`);
  const missing = tables.filter((t) => {
    const re = new RegExp(`revoke all on\\s+(public\\.\\w+,\\s*)*public\\.${t}\\b[^;]*from[^;]*anon`, 'i');
    return !re.test(sql);
  });
  assert.deepEqual(missing, [], 'these tables never revoke the default grant from anon');
});

test('every table has row-level security turned on', () => {
  const tables = [...sql.matchAll(/create table if not exists\s+public\.(\w+)/g)].map((m) => m[1]);
  const missing = tables.filter((t) => !new RegExp(`alter table\\s+public\\.${t}\\s+enable row level security`, 'i').test(sql));
  assert.deepEqual(missing, [], 'these tables have no row-level security');
});

test('every function that runs as its owner pins its search path', () => {
  // A SECURITY DEFINER function without a fixed search_path can be made to
  // call someone else's table or function, as its owner. These are the
  // functions the whole backend's authorisation rests on.
  const fns = [...sql.matchAll(/create or replace function\s+public\.(\w+)\s*\(([^)]*)\)([\s\S]*?)\sas\s\$\$/g)];
  assert.ok(fns.length >= 7, `expected the app's functions, found ${fns.length}`);
  for (const [, name, , head] of fns) {
    assert.match(head, /security definer/i, `${name}: not security definer (fine, but then this test needs updating)`);
    assert.match(head, /set search_path\s*=\s*public/i, `${name}: search_path is not pinned`);
  }
});

test('nothing callable is left open to callers who are not signed in', () => {
  const fns = [...sql.matchAll(/create or replace function\s+public\.(\w+)\s*\(/g)].map((m) => m[1]);
  const missing = fns.filter((n) => !new RegExp(`revoke all on function\\s+public\\.${n}\\s*\\([^)]*\\)\\s+from[^;]*anon`, 'i').test(sql));
  assert.deepEqual(missing, [], 'these functions are never revoked from anon');
});
