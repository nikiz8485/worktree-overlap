import { git } from './git.js';

/**
 * @typedef {{status: 'added'|'deleted'|'modified', ranges: [number, number][], planned?: [number, number][]}} FileChange
 */

/**
 * Line ranges from `git diff -U0` hunk headers, in base (old-file) coordinates.
 * A missing count means 1. A pure insertion (`-5,0`) happens between lines 5 and 6;
 * it is recorded as [5, 5] so a neighbouring edit counts as close.
 * @param {string} diff
 * @returns {[number, number][]}
 */
export function parseRanges(diff) {
  const out = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    out.push([start, count === 0 ? start : start + count - 1]);
  }
  return out;
}

/**
 * Map line ranges from the current file (worktree coordinates) back to merge-base coordinates,
 * using this worktree's own `git diff -U0` hunks against the merge-base.
 * A line after a hunk shifts by (oldCount - newCount) of every earlier hunk;
 * a line inside a hunk maps to that hunk's whole base range.
 * @param {string} worktreePath
 * @param {string} base
 * @param {string} file repo-relative path
 * @param {[number, number][]} ranges
 * @returns {[number, number][]}
 */
export function mapToBase(worktreePath, base, file, ranges) {
  const mb = git(worktreePath, ['merge-base', base, 'HEAD']).trim();
  const diff = git(worktreePath, ['diff', '-U0', '--no-renames', mb, '--', file]);
  const hunks = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({
    oldStart: Number(m[1]),
    oldCount: m[2] === undefined ? 1 : Number(m[2]),
    newStart: Number(m[3]),
    newCount: m[4] === undefined ? 1 : Number(m[4]),
  }));
  const at = (n) => {
    let shift = 0;
    for (const h of hunks) {
      // For a pure deletion (newCount 0) newStart is the line before it, so it ends at newStart.
      const newEnd = h.newCount ? h.newStart + h.newCount - 1 : h.newStart;
      if (newEnd < n) shift += h.oldCount - h.newCount;
      else if (h.newCount && h.newStart <= n) return [h.oldStart, h.oldCount ? h.oldStart + h.oldCount - 1 : h.oldStart];
    }
    return [n + shift, n + shift];
  };
  return ranges.map(([a, b]) => [at(a)[0], at(b)[1]]);
}

/**
 * Files changed in a worktree relative to merge-base(base, HEAD): committed, staged, unstaged, untracked.
 * @param {string} worktreePath
 * @param {string} base
 * @param {{files?: string[]}} [opts] restrict to these repo-relative paths (fast path for the hook)
 * @returns {Map<string, FileChange>}
 */
export function changes(worktreePath, base, { files } = {}) {
  const mb = git(worktreePath, ['merge-base', base, 'HEAD']).trim();
  const spec = files?.length ? ['--', ...files] : [];
  /** @type {Map<string, FileChange>} */
  const out = new Map();

  // Diffing the working tree against the merge-base covers committed and uncommitted changes in one go.
  const ns = git(worktreePath, ['diff', '--name-status', '--no-renames', '-z', mb, ...spec]).split('\0');
  for (let i = 0; i + 1 < ns.length; i += 2) {
    const s = ns[i][0];
    out.set(ns[i + 1], { status: s === 'A' ? 'added' : s === 'D' ? 'deleted' : 'modified', ranges: [] });
  }

  const st = git(worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', ...spec]).split('\0');
  for (const e of st) if (e.startsWith('?? ') && !out.has(e.slice(3))) out.set(e.slice(3), { status: 'added', ranges: [] });

  if ([...out.values()].some((c) => c.status === 'modified')) {
    const patch = git(worktreePath, ['diff', '-U0', '--no-renames', mb, ...spec]);
    for (const chunk of patch.split(/^diff --git /m).slice(1)) {
      const nl = chunk.indexOf('\n');
      const head = chunk.slice(0, nl);
      // shortcut: quoted paths (tab, quote, backslash in the name) get no ranges and count as whole-file changes; parse the quoting if that matters.
      if (head.startsWith('"')) continue;
      // With --no-renames the header is "a/P b/P", so P is exactly half of what is left.
      const n = (head.length - 5) / 2;
      const c = out.get(head.slice(2, 2 + n));
      if (c && c.status === 'modified') c.ranges = parseRanges(chunk.slice(nl));
    }
  }
  return out;
}
