import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ID = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];

export function sh(cwd, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_OPTIONAL_LOCKS') delete env[k];
  return execFileSync('git', [...ID, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export const lines = (n, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

/**
 * Temp repo with an initial commit of 30-line files. Worktrees live next to it.
 * @param {{branch?: string, files?: Record<string,string>}} [opts]
 */
export function makeRepo({ branch = 'main', files } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wo-test-')));
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', branch);
  const initial = files ?? { 'src/a.js': lines(30), 'src/b.js': lines(30), 'package-lock.json': '{}\n' };
  for (const [f, c] of Object.entries(initial)) write(dir, f, c);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return {
    root,
    dir,
    /** add a worktree on a new branch */
    add(name) {
      const p = path.join(root, name);
      sh(dir, 'worktree', 'add', '-q', '-b', name, p);
      return p;
    },
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

export function write(dir, file, content) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

/** Replace line `n` (1-based) of a file and optionally commit. */
export function editLine(dir, file, n, text, commit = false) {
  const p = path.join(dir, file);
  const l = fs.readFileSync(p, 'utf8').split('\n');
  l[n - 1] = text;
  fs.writeFileSync(p, l.join('\n'));
  if (commit) { sh(dir, 'add', file); sh(dir, 'commit', '-q', '-m', `edit ${file}`); }
}
