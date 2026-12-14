import fs from 'node:fs';
import path from 'node:path';
import { git, GitError } from './git.js';

/**
 * @typedef {{path: string, head: string, branch: string|null, bare: boolean, detached: boolean}} Worktree
 */

/**
 * Parse `git worktree list --porcelain`. Bare and prunable entries are skipped.
 * shortcut: paths containing a newline break the line format, switch to `-z` (git >= 2.36) if that ever matters.
 * @param {string} text
 * @returns {Worktree[]}
 */
export function parseWorktrees(text) {
  const out = [];
  for (const block of text.split(/\n\n+/)) {
    const w = { path: '', head: '', branch: null, bare: false, detached: false };
    let prunable = false;
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) w.path = line.slice(9);
      else if (line.startsWith('HEAD ')) w.head = line.slice(5);
      else if (line.startsWith('branch ')) w.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'bare') w.bare = true;
      else if (line === 'detached') w.detached = true;
      else if (line.startsWith('prunable')) prunable = true;
    }
    if (w.path && !w.bare && !prunable) out.push(w);
  }
  return out;
}

/** @param {string} repoDir @returns {Worktree[]} */
export function worktrees(repoDir) {
  return parseWorktrees(git(repoDir, ['worktree', 'list', '--porcelain'])).filter((w) => fs.existsSync(w.path));
}

const exists = (dir, ref) => {
  try { git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return true; } catch { return false; }
};

/**
 * Pick the ref worktrees are compared against.
 * @param {string} repoDir
 * @param {string} [override]
 * @returns {string}
 */
export function baseRef(repoDir, override) {
  if (override) {
    if (!exists(repoDir, override)) throw new GitError(`base ref '${override}' does not exist`);
    return override;
  }
  try {
    const ref = git(repoDir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).trim().replace(/^refs\/remotes\//, '');
    if (ref && exists(repoDir, ref)) return ref;
  } catch { /* origin/HEAD not set */ }
  for (const name of ['main', 'master']) if (exists(repoDir, `refs/heads/${name}`)) return name;
  throw new GitError("cannot determine the base branch: no origin/HEAD, no 'main' and no 'master'. Pass --base <ref> or set \"base\" in .worktree-overlap.json");
}

const real = (p) => {
  try { return fs.realpathSync(p); } catch { return path.join(real(path.dirname(p)), path.basename(p)); }
};

/** Real path even when the file does not exist yet (nearest existing parent is resolved). */
export const realish = (p) => real(path.resolve(p));

/**
 * The worktree that contains `dir` (longest matching path wins, worktrees may be nested).
 * @param {Worktree[]} wts
 * @param {string} dir
 * @returns {Worktree|null}
 */
export function currentWorktree(wts, dir) {
  const d = realish(dir);
  let best = null;
  let bestLen = -1;
  for (const w of wts) {
    const p = realish(w.path);
    if ((d === p || d.startsWith(p + path.sep)) && p.length > bestLen) { best = w; bestLen = p.length; }
  }
  return best;
}
