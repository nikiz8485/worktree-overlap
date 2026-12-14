import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, sh, write, editLine, lines } from '../testlib/repo.js';

const BIN = fileURLToPath(new URL('../bin/worktree-overlap.js', import.meta.url));
const repos = [];
const extraDirs = [];
after(() => { repos.forEach((r) => r.cleanup()); extraDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })); });

function run(cwd, args, { input, env } = {}) {
  const e = { ...process.env, ...env };
  for (const k of Object.keys(e)) if (k.startsWith('GIT_')) delete e[k];
  const r = spawnSync('node', [BIN, ...args], { cwd, input, env: e, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** repo with worktrees a and b that both changed src/a.js near line 10, and src/b.js far apart */
function scenario() {
  const r = makeRepo();
  repos.push(r);
  const a = r.add('feature-login');
  const b = r.add('fix-cache');
  editLine(a, 'src/a.js', 10, 'A', true);
  editLine(b, 'src/a.js', 12, 'B');
  return { r, a, b };
}

test('--help and --version', () => {
  const h = run(process.cwd(), ['--help']);
  assert.equal(h.code, 0);
  assert.match(h.out, /Usage:/);
  const v = run(process.cwd(), ['--version']);
  assert.equal(v.out.trim(), JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version);
});

test('status: output, JSON, exit codes with and without --strict', () => {
  const { r, a } = scenario();
  const s = run(r.dir, []);
  assert.equal(s.code, 0);
  assert.match(s.out, /conflict-likely \(1\)\n  src\/a\.js\n    feature-login  line 10\n    fix-cache      line 12\n/);
  assert.equal(run(a, ['status', '--strict']).code, 1);
  const j = JSON.parse(run(a, ['--json', '--base', 'main']).out);
  assert.equal(j.overlaps[0].level, 'conflict-likely');
  const clean = makeRepo();
  repos.push(clean);
  clean.add('x'); clean.add('y');
  const c = run(clean.dir, ['--strict']);
  assert.equal(c.code, 0);
  assert.match(c.out, /No overlaps/);
});

test('exit 2 on usage errors, 3 outside a repo or on a bad base', () => {
  assert.equal(run(process.cwd(), ['--bogus']).code, 2);
  assert.equal(run(process.cwd(), ['frobnicate']).code, 2);
  assert.equal(run(process.cwd(), ['check']).code, 2);
  assert.equal(run(process.cwd(), ['--base']).code, 2);
  const { r } = scenario();
  assert.equal(run(r.dir, ['--base', 'nope']).code, 3);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'wo-test-'));
  extraDirs.push(plain);
  assert.equal(run(plain, []).code, 3);
});

test('check: relative and absolute paths, --strict', () => {
  const { a } = scenario();
  const c = run(a, ['check', 'src/a.js', '--strict']);
  assert.equal(c.code, 1);
  assert.match(c.out, /src\/a\.js/);
  assert.equal(run(a, ['check', path.join(a, 'src/a.js'), '--strict']).code, 1);
  assert.equal(run(a, ['check', 'src/b.js', '--strict']).code, 0);
  assert.equal(run(a, ['check', 'src/a.js']).code, 0);
});

test('pre-commit: warns, exits 0; 1 with --strict; works as a real git hook', () => {
  const { r, a } = scenario();
  editLine(a, 'src/a.js', 11, 'A2');
  sh(a, 'add', 'src/a.js');
  const warn = run(a, ['pre-commit']);
  assert.equal(warn.code, 0);
  assert.match(warn.err, /src\/a\.js/);
  assert.equal(run(a, ['pre-commit', '--strict']).code, 1);

  const hook = path.join(r.dir, '.git/hooks/pre-commit');
  fs.writeFileSync(hook, `#!/bin/sh\nexec node "${BIN}" pre-commit --strict\n`, { mode: 0o755 });
  assert.throws(() => sh(a, 'commit', '-q', '-m', 'blocked'), /src\/a\.js/);
  write(a, 'other.txt', 'ok\n');
  sh(a, 'reset', '-q');
  sh(a, 'add', 'other.txt');
  sh(a, 'commit', '-q', '-m', 'fine');
});

const payload = (o) => JSON.stringify(o);

test('hook: warns with additionalContext and never allows', () => {
  const { a } = scenario();
  const r = run(a, ['hook', 'claude'], { input: payload({ tool_name: 'Edit', tool_input: { file_path: path.join(a, 'src/a.js') }, cwd: a }) });
  assert.equal(r.code, 0);
  const out = JSON.parse(r.out);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /fix-cache.*line 12.*conflict-likely.*worktree-overlap status/);
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined);
  assert.doesNotMatch(r.out, /"allow"/);
});

test('hook: ask mode, other tools, NotebookEdit, untouched file', () => {
  const { a } = scenario();
  const edit = { tool_name: 'Write', tool_input: { file_path: 'src/a.js' }, cwd: a };
  const ask = JSON.parse(run(a, ['hook', 'claude'], { input: payload(edit), env: { WORKTREE_OVERLAP_MODE: 'ask' } }).out);
  assert.equal(ask.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(ask.hookSpecificOutput.permissionDecisionReason, /fix-cache/);
  assert.equal(ask.hookSpecificOutput.additionalContext, undefined);

  const bash = run(a, ['hook', 'claude'], { input: payload({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: a }) });
  assert.deepEqual([bash.code, bash.out], [0, '']);
  const nb = run(a, ['hook', 'claude'], { input: payload({ tool_name: 'NotebookEdit', tool_input: { notebook_path: 'src/a.js' }, cwd: a }) });
  assert.match(nb.out, /additionalContext/);
  const other = run(a, ['hook', 'claude'], { input: payload({ ...edit, tool_input: { file_path: 'src/b.js' } }) });
  assert.deepEqual([other.code, other.out], [0, '']);
});

test('hook: broken input exits 0 silently; DEBUG=1 reports to stderr', () => {
  const { a } = scenario();
  for (const input of ['not json', '', '{"tool_name":"Edit","tool_input":{"file_path":"x"},"cwd":"/definitely/not/here"}']) {
    const r = run(a, ['hook', 'claude'], { input });
    assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
  }
  const d = run(a, ['hook', 'claude'], { input: 'not json', env: { DEBUG: '1' } });
  assert.equal(d.code, 0);
  assert.match(d.err, /worktree-overlap hook/);
});

test('hook: single worktree is silent', () => {
  const r = makeRepo();
  repos.push(r);
  const out = run(r.dir, ['hook', 'claude'], { input: payload({ tool_name: 'Edit', tool_input: { file_path: 'src/a.js' }, cwd: r.dir }) });
  assert.deepEqual([out.code, out.out], [0, '']);
});

/** a = current worktree, b changed src/a.js line 14 (committed); returns the hook result for a tool call in a */
function lineScenario() {
  const r = makeRepo();
  repos.push(r);
  const a = r.add('feature-login');
  const b = r.add('fix-cache');
  editLine(b, 'src/a.js', 14, 'B', true);
  const hook = (tool_name, tool_input) => {
    const out = run(a, ['hook', 'claude'], { input: payload({ tool_name, tool_input: { file_path: path.join(a, 'src/a.js'), ...tool_input }, cwd: a }) }).out;
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  return { r, a, b, hook };
}

test('hook: Edit on the lines the other worktree changed is conflict-likely and names the lines', () => {
  const { hook } = lineScenario();
  const w = hook('Edit', { old_string: 'line 13\nline 14\n', new_string: 'x\n' });
  assert.match(w, /about to edit lines 13-14.*fix-cache \(line 14\).*conflict-likely/);
});

test('hook: Edit far away is same-file; unknown old_string falls back silently', () => {
  const { hook } = lineScenario();
  assert.match(hook('Edit', { old_string: 'line 2\n', new_string: 'x' }), /about to edit line 2.*same-file/);
  assert.match(hook('Edit', { old_string: 'not in the file', new_string: 'x' }), /fix-cache \(line 14\)\. Level: same-file/);
  assert.doesNotMatch(hook('Edit', { old_string: 'not in the file', new_string: 'x' }), /about to edit/);
});

test('hook: replace_all uses every occurrence, otherwise only the first', () => {
  const r = makeRepo({ files: { 'src/a.js': lines(30).replace('line 14', 'line 1') } });
  repos.push(r);
  const a = r.add('a');
  const b = r.add('b');
  editLine(b, 'src/a.js', 14, 'B');
  const call = (replace_all) => JSON.parse(run(a, ['hook', 'claude'], { input: payload({ tool_name: 'Edit', tool_input: { file_path: 'src/a.js', old_string: 'line 1\n', new_string: 'x\n', replace_all }, cwd: a }) }).out).hookSpecificOutput.additionalContext;
  assert.match(call(false), /same-file/);
  assert.match(call(true), /about to edit lines? .*14.*conflict-likely/);
});

test('hook: MultiEdit collects all edits', () => {
  const { hook } = lineScenario();
  const w = hook('MultiEdit', { edits: [{ old_string: 'line 2\n', new_string: 'x\n' }, { old_string: 'line 16', new_string: 'y' }] });
  assert.match(w, /about to edit lines 2, 16.*conflict-likely/);
});

test('hook: Write on an existing file covers the whole file; on a new file the added logic applies', () => {
  const { a, b, hook } = lineScenario();
  assert.match(hook('Write', { content: 'x' }), /about to edit lines 1-30.*conflict-likely/);
  write(b, 'new.txt', '1\n');
  const w = run(a, ['hook', 'claude'], { input: payload({ tool_name: 'Write', tool_input: { file_path: path.join(a, 'new.txt'), content: 'x' }, cwd: a }) });
  assert.match(w.out, /new\.txt.*fix-cache \(added\).*conflict-likely/);
  const lone = run(a, ['hook', 'claude'], { input: payload({ tool_name: 'Write', tool_input: { file_path: path.join(a, 'unknown.txt'), content: 'x' }, cwd: a }) });
  assert.equal(lone.out, '');
});

test('hook: our own earlier changes above the target shift the line numbers back to base', () => {
  const { a, hook } = lineScenario();
  // three lines inserted at the top: every base line n is now line n + 3
  write(a, 'src/a.js', 'p\nq\nr\n' + fs.readFileSync(path.join(a, 'src/a.js'), 'utf8'));
  // current line 13 is base line 10, 4 away from base 14; unmapped it would look close (13 vs 14)
  assert.match(hook('Edit', { old_string: 'line 10\n', new_string: 'x\n' }), /about to edit line 13.*same-file/);
  assert.match(hook('Edit', { old_string: 'line 11\n', new_string: 'x\n' }), /about to edit line 14.*conflict-likely/);
});

test('check --lines: planned lines decide the level; bad values are usage errors', () => {
  const { a } = lineScenario();
  assert.match(run(a, ['check', 'src/a.js', '--lines', '13-14,2']).out, /conflict-likely/);
  assert.match(run(a, ['check', 'src/a.js', '--lines=1-2']).out, /same-file/);
  assert.match(run(a, ['check', 'src/a.js', '--lines', '1-2', '--json']).out, /"planned"/);
  for (const bad of ['', 'x', '0-3', '5-2']) assert.equal(run(a, ['check', 'src/a.js', '--lines', bad]).code, 2, bad);
});
