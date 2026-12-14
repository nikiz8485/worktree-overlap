import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { matcher } from './glob.js';
import { baseRef, currentWorktree, realish, worktrees } from './worktrees.js';
import { changes, mapToBase } from './changes.js';

/** Ranges closer than this many lines are treated as one conflict region. */
export const CLOSE_LINES = 3;

export const HOT_FILES = [
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock*', 'Cargo.lock', 'poetry.lock', 'uv.lock',
  'go.sum', 'Gemfile.lock', 'composer.lock',
  '**/migrations/**', '*.sql', 'openapi.*', 'schema.prisma', '*.proto',
];

const RANK = { 'same-file': 1, 'hot-file': 2, 'conflict-likely': 3 };

/**
 * @typedef {{base?: string, hotFiles: string[], ignore: string[]}} Config
 * @typedef {{status: 'modified'|'added', ranges: [number, number][]}} Planned lines the pending edit touches, in the current file's coordinates
 * @typedef {{path: string, branch: string|null, name: string, status: string, ranges: [number, number][], self?: boolean, planned?: [number, number][]}} OverlapSide
 * @typedef {{file: string, worktrees: OverlapSide[], level: 'conflict-likely'|'hot-file'|'same-file'}} Overlap
 */

/** @param {string} root @returns {Config} */
export function loadConfig(root) {
  const cfg = { hotFiles: [], ignore: [] };
  const file = path.join(root, '.worktree-overlap.json');
  if (!fs.existsSync(file)) return cfg;
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`invalid ${file}: ${e.message}`); }
  const list = (k) => {
    if (raw[k] === undefined) return [];
    if (!Array.isArray(raw[k]) || raw[k].some((s) => typeof s !== 'string')) throw new Error(`invalid ${file}: "${k}" must be an array of strings`);
    return raw[k];
  };
  if (raw.base !== undefined && typeof raw.base !== 'string') throw new Error(`invalid ${file}: "base" must be a string`);
  return { base: raw.base, hotFiles: list('hotFiles'), ignore: list('ignore') };
}

const close = (a, b) => a[0] - b[1] <= CLOSE_LINES && b[0] - a[1] <= CLOSE_LINES;
const rangesClose = (as, bs) => as.some((a) => bs.some((b) => close(a, b)));

/**
 * Compare worktrees pairwise.
 * @param {string} repoDir any directory inside a worktree
 * @param {{base?: string, only?: string, files?: string[], assume?: boolean, planned?: Map<string, Planned>, worktrees?: import('./worktrees.js').Worktree[]}} [opts]
 *   only: report only pairs that involve this worktree path.
 *   files: repo-relative posix paths to limit the comparison to.
 *   assume: with only+files, treat the files as touched by `only` even if it has not changed them yet (the hook case).
 *   planned: with assume, the lines a pending edit touches per file (repo-relative path); mapped to base coordinates.
 * @returns {Overlap[]}
 */
export function overlaps(repoDir, opts = {}) {
  const wts = opts.worktrees ?? worktrees(repoDir);
  if (wts.length < 2) return [];
  const cur = currentWorktree(wts, repoDir);
  const config = loadConfig(cur ? cur.path : repoDir);
  const base = baseRef(repoDir, opts.base ?? config.base);
  const ignored = matcher(config.ignore);
  const isHot = matcher([...HOT_FILES, ...config.hotFiles]);
  const only = opts.only ? realish(opts.only) : null;
  const files = opts.files?.filter((f) => !ignored(f));
  if (opts.files && !files.length) return [];

  const sides = wts.map((w) => {
    const map = changes(w.path, base, { files });
    for (const f of map.keys()) if (ignored(f)) map.delete(f);
    const self = only !== null && realish(w.path) === only;
    if (self && opts.assume && files) {
      for (const f of files) {
        const p = opts.planned?.get(f);
        const had = map.has(f);
        if (!had) map.set(f, { status: p?.status === 'added' ? 'added' : 'modified', ranges: [] });
        const c = map.get(f);
        if (c.status !== 'modified' || !p?.ranges.length) continue;
        c.planned = p.ranges;
        // Our own changes shift line numbers; an untouched file already has base coordinates.
        c.ranges = [...c.ranges, ...(had ? mapToBase(w.path, base, f, p.ranges) : p.ranges)];
      }
    }
    return { w, map, self };
  });

  const level = (file, a, b) => {
    if (a.status !== 'modified' || b.status !== 'modified' || rangesClose(a.ranges, b.ranges)) return 'conflict-likely';
    return isHot(file) ? 'hot-file' : 'same-file';
  };

  const names = new Set(sides.flatMap((s) => [...s.map.keys()]));
  const result = [];
  for (const file of names) {
    const touching = sides.filter((s) => s.map.has(file));
    let best = null;
    const involved = new Set();
    for (let i = 0; i < touching.length; i++) {
      for (let j = i + 1; j < touching.length; j++) {
        if (only !== null && !touching[i].self && !touching[j].self) continue;
        const l = level(file, touching[i].map.get(file), touching[j].map.get(file));
        if (!best || RANK[l] > RANK[best]) best = l;
        involved.add(touching[i]).add(touching[j]);
      }
    }
    if (!best) continue;
    result.push({
      file,
      level: best,
      worktrees: touching.filter((s) => involved.has(s)).map((s) => {
        const c = s.map.get(file);
        const side = { path: s.w.path, branch: s.w.branch, name: s.w.branch ?? path.relative(path.dirname(wts[0].path), s.w.path), status: c.status, ranges: c.ranges };
        if (s.self) side.self = true;
        if (c.planned) side.planned = c.planned;
        return side;
      }),
    });
  }
  return result.sort((a, b) => RANK[b.level] - RANK[a.level] || a.file.localeCompare(b.file));
}

/**
 * Overlaps of specific files (absolute, or relative to cwd) between the current worktree and all others.
 * Used by `check`, `pre-commit` and the hook.
 * @param {string} cwd
 * @param {string[]} paths
 * @param {{base?: string, planned?: Map<string, Planned>}} [opts]
 *   planned: lines each pending edit touches, keyed by path (absolute or relative to cwd, like `paths`).
 * @returns {Overlap[]}
 */
export function overlapsForPaths(cwd, paths, opts = {}) {
  const wts = worktrees(cwd);
  if (wts.length < 2) return [];
  const cur = currentWorktree(wts, cwd);
  if (!cur) return [];
  const root = realish(cur.path);
  const files = [];
  const toRel = (p) => {
    const rel = path.relative(root, realish(path.resolve(cwd, p)));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
  };
  for (const p of paths) {
    const rel = toRel(p);
    if (rel) files.push(rel);
  }
  if (!files.length) return [];
  const planned = new Map();
  for (const [p, v] of opts.planned ?? []) planned.set(toRel(p), v);
  return overlaps(cwd, { ...opts, planned, worktrees: wts, only: cur.path, files, assume: true });
}

/** Staged paths of the current worktree, as absolute paths. Must run with the hook's GIT_* variables intact. */
export function stagedPaths(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel'], { inherit: true }).trim();
  const names = git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z'], { inherit: true }).split('\0').filter(Boolean);
  return names.map((n) => path.join(top, n));
}
