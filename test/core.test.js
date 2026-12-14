import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, sh, write, editLine, lines } from '../testlib/repo.js';
import { parseWorktrees, worktrees, baseRef, changes, parseRanges, mapToBase, overlaps, overlapsForPaths, matcher } from '../src/index.js';

const repos = [];
const mk = (o) => { const r = makeRepo(o); repos.push(r); return r; };
after(() => repos.forEach((r) => r.cleanup()));

test('parseWorktrees: fields, detached, bare skipped', () => {
  const text = 'worktree /x/bare\nbare\n\nworktree /x/main\nHEAD abc\nbranch refs/heads/main\n\nworktree /x/d\nHEAD def\ndetached\n\nworktree /x/gone\nHEAD 111\nbranch refs/heads/gone\nprunable gitdir file points to non-existent location\n';
  assert.deepEqual(parseWorktrees(text), [
    { path: '/x/main', head: 'abc', branch: 'main', bare: false, detached: false },
    { path: '/x/d', head: 'def', branch: null, bare: false, detached: true },
  ]);
});

test('worktrees: lists real worktrees', () => {
  const r = mk();
  const a = r.add('feature-login');
  const list = worktrees(r.dir);
  assert.equal(list.length, 2);
  assert.equal(list[1].path, a);
  assert.equal(list[1].branch, 'feature-login');
});

test('baseRef: main, master, override, origin/HEAD, error', () => {
  assert.equal(baseRef(mk().dir), 'main');
  assert.equal(baseRef(mk({ branch: 'master' }).dir), 'master');
  const r = mk();
  sh(r.dir, 'branch', 'dev');
  assert.equal(baseRef(r.dir, 'dev'), 'dev');
  assert.throws(() => baseRef(r.dir, 'nope'), /does not exist/);
  sh(r.dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  sh(r.dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  assert.equal(baseRef(r.dir), 'origin/main');
  assert.throws(() => baseRef(mk({ branch: 'trunk' }).dir), /--base/);
});

test('parseRanges: omitted count, insertion, deletion', () => {
  const d = '@@ -5 +5,2 @@\n+x\n@@ -10,0 +11,3 @@\n+a\n@@ -20,4 +25 @@\n-a\n@@ -30,2 +30,2 @@ fn()\n';
  assert.deepEqual(parseRanges(d), [[5, 5], [10, 10], [20, 23], [30, 31]]);
});

test('changes: committed, staged, unstaged, untracked, deleted, ranges in base coordinates', () => {
  const r = mk();
  const w = r.add('w');
  editLine(w, 'src/a.js', 5, 'committed', true);
  fs.appendFileSync(path.join(w, 'src/a.js'), 'tail\n'); // unstaged, after line 30
  write(w, 'staged.txt', 'x\n');
  sh(w, 'add', 'staged.txt');
  write(w, 'new/untracked.txt', 'y\n');
  sh(w, 'rm', '-q', 'src/b.js');
  const c = changes(w, 'main');
  assert.deepEqual([...c.keys()].sort(), ['new/untracked.txt', 'src/a.js', 'src/b.js', 'staged.txt']);
  assert.deepEqual(c.get('src/a.js'), { status: 'modified', ranges: [[5, 5], [30, 30]] });
  assert.equal(c.get('staged.txt').status, 'added');
  assert.equal(c.get('new/untracked.txt').status, 'added');
  assert.equal(c.get('src/b.js').status, 'deleted');
  assert.deepEqual([...changes(w, 'main', { files: ['src/a.js'] }).keys()], ['src/a.js']);
});

test('changes: rename is delete plus add; names with spaces work', () => {
  const r = mk({ files: { 'a b.txt': lines(5), 'old.txt': lines(5) } });
  const w = r.add('w');
  sh(w, 'mv', 'old.txt', 'new.txt');
  editLine(w, 'a b.txt', 2, 'changed');
  const c = changes(w, 'main');
  assert.equal(c.get('old.txt').status, 'deleted');
  assert.equal(c.get('new.txt').status, 'added');
  assert.deepEqual(c.get('a b.txt').ranges, [[2, 2]]);
});

test('overlaps: conflict-likely for close ranges, same-file for distant ones', () => {
  const r = mk();
  const a = r.add('feature-login');
  const b = r.add('fix-cache');
  editLine(a, 'src/a.js', 10, 'A', true);
  editLine(b, 'src/a.js', 13, 'B'); // 3 lines away
  editLine(a, 'src/b.js', 2, 'A');
  editLine(b, 'src/b.js', 25, 'B');
  const res = overlaps(r.dir);
  assert.equal(res.length, 2);
  assert.equal(res[0].file, 'src/a.js');
  assert.equal(res[0].level, 'conflict-likely');
  assert.deepEqual(res[0].worktrees.map((w) => w.name), ['feature-login', 'fix-cache']);
  assert.equal(res[1].level, 'same-file');
});

test('overlaps: 4 lines apart is not close; both-added is conflict-likely', () => {
  const r = mk();
  const a = r.add('a');
  const b = r.add('b');
  editLine(a, 'src/a.js', 10, 'A');
  editLine(b, 'src/a.js', 14, 'B');
  write(a, 'same.txt', '1\n');
  write(b, 'same.txt', '2\n');
  const byFile = Object.fromEntries(overlaps(r.dir).map((o) => [o.file, o.level]));
  assert.deepEqual(byFile, { 'same.txt': 'conflict-likely', 'src/a.js': 'same-file' });
});

test('overlaps: hot-file regardless of region, conflict still wins', () => {
  const r = mk({ files: { 'package-lock.json': lines(30), 'db/migrations/001.sql': lines(30), 'x.js': lines(30) } });
  const a = r.add('a');
  const b = r.add('b');
  for (const f of ['package-lock.json', 'db/migrations/001.sql']) { editLine(a, f, 2, 'A'); editLine(b, f, 25, 'B'); }
  editLine(b, 'package-lock.json', 3, 'B2');
  const byFile = Object.fromEntries(overlaps(r.dir).map((o) => [o.file, o.level]));
  assert.deepEqual(byFile, { 'package-lock.json': 'conflict-likely', 'db/migrations/001.sql': 'hot-file' });
});

test('overlaps: three worktrees list only those involved', () => {
  const r = mk();
  const [a, b] = [r.add('a'), r.add('b')];
  r.add('c');
  editLine(a, 'src/a.js', 1, 'A');
  editLine(b, 'src/a.js', 20, 'B');
  const [o] = overlaps(r.dir);
  assert.deepEqual(o.worktrees.map((w) => w.name), ['a', 'b']);
});

test('config: ignore, extra hotFiles, base', () => {
  const r = mk({ files: { 'dist/x.js': lines(30), 'extra/y.txt': lines(30), 'src/a.js': lines(30) } });
  const a = r.add('a');
  const b = r.add('b');
  for (const w of [a, b]) write(w, '.worktree-overlap.json', JSON.stringify({ ignore: ['dist/**', '.worktree-overlap.json'], hotFiles: ['extra/**'] }));
  editLine(a, 'dist/x.js', 1, 'A'); editLine(b, 'dist/x.js', 25, 'B');
  editLine(a, 'extra/y.txt', 1, 'A'); editLine(b, 'extra/y.txt', 25, 'B');
  const byFile = Object.fromEntries(overlaps(a).map((o) => [o.file, o.level]));
  assert.deepEqual(byFile, { 'extra/y.txt': 'hot-file' });
  write(a, '.worktree-overlap.json', '{"base": "nope"}');
  assert.throws(() => overlaps(a), /does not exist/);
  write(a, '.worktree-overlap.json', '{nope');
  assert.throws(() => overlaps(a), /invalid/);
});

test('single worktree: fast path returns nothing and runs one git call', () => {
  const r = mk({ branch: 'trunk' }); // base would fail if we got past the fast path
  assert.deepEqual(overlaps(r.dir), []);
  assert.deepEqual(overlapsForPaths(r.dir, ['src/a.js']), []);
});

test('overlapsForPaths: other worktree changed a file the current one has not touched yet', () => {
  const r = mk();
  const a = r.add('a');
  const b = r.add('b');
  editLine(b, 'src/a.js', 7, 'B');
  const [o] = overlapsForPaths(a, ['src/a.js']);
  assert.equal(o.level, 'same-file');
  assert.deepEqual(o.worktrees.map((w) => [w.name, !!w.self]), [['a', true], ['b', false]]);
  assert.deepEqual(overlapsForPaths(a, ['src/b.js']), []);
  assert.deepEqual(overlapsForPaths(a, [path.join(a, 'src/a.js')]).length, 1);
  assert.deepEqual(overlapsForPaths(a, ['/definitely/outside.js']), []);
});

test('overlapsForPaths: planned ranges are mapped through our own changes', () => {
  const r = mk();
  const a = r.add('a');
  const b = r.add('b');
  editLine(b, 'src/a.js', 20, 'B');
  const call = (n) => overlapsForPaths(a, ['src/a.js'], { planned: new Map([['src/a.js', { status: 'modified', ranges: [[n, n]] }]]) })[0];
  assert.equal(call(20).level, 'conflict-likely');
  assert.equal(call(5).level, 'same-file');
  // we delete 2 lines at the top: new line 18 is base line 20; then insert 4 lines: new line 22 is base 20
  write(a, 'src/a.js', lines(30).split('\n').slice(2).join('\n'));
  assert.equal(call(18).level, 'conflict-likely');
  assert.equal(call(17).level, 'conflict-likely'); // within 3 lines
  assert.equal(call(10).level, 'same-file');
});

test('mapToBase: shifts after hunks, maps lines inside a hunk to its base range', () => {
  const r = mk();
  const a = r.add('a');
  const text = lines(30).split('\n');
  text.splice(4, 0, 'n1', 'n2'); // insert 2 after base line 4
  text.splice(12, 3); // delete 3 lines (base 11-13)
  write(a, 'src/a.js', text.join('\n'));
  // new: 1-4 same, 5-6 inserted, 7.. = base 5.., after the deletion shift is -1
  assert.deepEqual(mapToBase(a, 'main', 'src/a.js', [[2, 2], [5, 6], [7, 7], [20, 22]]), [[2, 2], [4, 4], [5, 5], [21, 23]]);
});

test('glob matcher', () => {
  const m = matcher(['**/migrations/**', '*.sql', 'bun.lock*', 'dist/**', 'a?c.txt', 'src/*.js']);
  for (const f of ['db/migrations/1.sql', 'migrations/x', 'q/schema.sql', 'bun.lockb', 'dist/a/b.js', 'abc.txt', 'src/x.js']) assert.ok(m(f), f);
  for (const f of ['src/deep/x.js', 'distant/x.js', 'ab/c.txt', 'my-migrations/x.txt']) assert.ok(!m(f), f);
});
