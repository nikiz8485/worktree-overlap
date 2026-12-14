#!/usr/bin/env node
import fs from 'node:fs';
import { GitError } from '../src/git.js';
import { overlaps, overlapsForPaths, stagedPaths } from '../src/overlaps.js';
import { formatReport } from '../src/format.js';
import { runHook } from '../src/hook.js';

const HELP = `worktree-overlap - warn when git worktrees change the same files

Usage:
  worktree-overlap [status] [--base <ref>] [--json] [--strict]
  worktree-overlap check <file...> [--lines <a-b,...>] [--base <ref>] [--json] [--strict]
  worktree-overlap pre-commit [--base <ref>] [--strict]
  worktree-overlap hook claude

Options:
  --base <ref>  compare against this ref (default: origin/HEAD, main, master)
  --lines <a-b,...>  with check: lines you are about to edit (e.g. 12-14,40), in the current file's numbering
  --json        machine-readable output
  --strict      exit 1 when overlaps are found (otherwise always 0)
  -h, --help    show this help
  -v, --version show the version

Exit codes: 0 ok, 1 overlaps found (--strict), 2 usage error, 3 not a git repo or git failed.
Environment: WORKTREE_OVERLAP_MODE=ask makes the Claude Code hook ask for confirmation.
`;

class UsageError extends Error {}

function parse(argv) {
  const o = { cmd: null, args: [], base: undefined, lines: undefined, json: false, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '--json') o.json = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--base' || a.startsWith('--base=')) {
      const v = a === '--base' ? argv[++i] : a.slice(7);
      if (!v) throw new UsageError('--base needs a value');
      o.base = v;
    } else if (a === '--lines' || a.startsWith('--lines=')) {
      const v = a === '--lines' ? argv[++i] : a.slice(8);
      o.lines = (v ?? '').split(',').map((part) => {
        const m = /^(\d+)(?:-(\d+))?$/.exec(part);
        const range = m && [Number(m[1]), Number(m[2] ?? m[1])];
        if (!range || range[0] < 1 || range[0] > range[1]) throw new UsageError(`--lines needs ranges like 12-14,40, got "${v ?? ''}"`);
        return range;
      });
    } else if (a.startsWith('-') && a !== '-') throw new UsageError(`unknown option ${a}`);
    else if (o.cmd === null) o.cmd = a;
    else o.args.push(a);
  }
  return o;
}

function report(list, o) {
  if (o.json) process.stdout.write(JSON.stringify({ overlaps: list }, null, 2) + '\n');
  else process.stdout.write(formatReport(list));
  return o.strict && list.length ? 1 : 0;
}

function main(argv) {
  const o = parse(argv);
  if (o.help) { process.stdout.write(HELP); return 0; }
  if (o.version) {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(pkg.version + '\n');
    return 0;
  }
  const cwd = process.cwd();
  switch (o.cmd ?? 'status') {
    case 'status':
      if (o.args.length) throw new UsageError('status takes no arguments');
      return report(overlaps(cwd, { base: o.base }), o);
    case 'check':
      if (!o.args.length) throw new UsageError('check needs at least one file');
      return report(overlapsForPaths(cwd, o.args, { base: o.base, planned: o.lines && new Map(o.args.map((f) => [f, { status: 'modified', ranges: o.lines }])) }), o);
    case 'pre-commit': {
      if (o.lines) throw new UsageError('--lines only works with check');
      const list = overlapsForPaths(cwd, stagedPaths(cwd), { base: o.base });
      if (list.length) process.stderr.write('worktree-overlap: staged files also changed in other worktrees\n' + formatReport(list));
      return o.strict && list.length ? 1 : 0;
    }
    case 'hook': {
      if (o.args[0] !== 'claude') throw new UsageError('usage: worktree-overlap hook claude');
      try {
        const out = runHook(fs.readFileSync(0, 'utf8'));
        if (out) process.stdout.write(out + '\n');
      } catch (e) {
        if (process.env.DEBUG === '1') process.stderr.write(`worktree-overlap hook: ${e.stack ?? e}\n`);
      }
      return 0;
    }
    default:
      throw new UsageError(`unknown command ${o.cmd}`);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) {
    process.stderr.write(`worktree-overlap: ${e.message}\n\n${HELP}`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`worktree-overlap: ${e instanceof GitError ? e.message : e.message ?? e}\n`);
    process.exitCode = 3;
  }
}
