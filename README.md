# worktree-overlap

Warns when git worktrees change the same files, ideally before an agent edits a file that another worktree has already changed.

## Why

People run several AI coding agents in parallel, each in its own git worktree. Worktrees keep the agents from overwriting each other's working files, but two agents can still change the same file, or the same lockfile, schema or migration. That normally shows up as a merge conflict or a broken build at the end, after the tokens are spent. worktree-overlap compares what each worktree has changed against a common base and reports the overlaps. It can run as a Claude Code PreToolUse hook (a warning before the edit), as a plain CLI, or as a git pre-commit check, so it also works with Codex, Cursor, Aider and humans.

## Install

Requires Node 20 or newer and git. There are no runtime dependencies.

```sh
# run without installing
npx github:nikiz8485/worktree-overlap status

# or clone and link
git clone https://github.com/nikiz8485/worktree-overlap
cd worktree-overlap && npm link
```

As a Claude Code plugin (registers the hook for Edit, MultiEdit, Write and NotebookEdit):

```
/plugin marketplace add nikiz8485/worktree-overlap
/plugin install worktree-overlap@worktree-overlap
```

## Usage

Run these from inside any worktree of the repository.

```sh
worktree-overlap [status] [--base <ref>] [--json] [--strict]
worktree-overlap check <file...> [--lines <a-b,...>] [--base <ref>] [--json] [--strict]
worktree-overlap pre-commit [--base <ref>] [--strict]
worktree-overlap hook claude
```

- `status`: every overlap between all worktrees, grouped by level.
- `check`: only the given files (relative to the current directory, or absolute), compared from the current worktree against all others. A file the current worktree has not changed yet still counts as touched, so you can ask before you start editing. With `--lines 12-14,40` you also say which lines you are about to edit.
- `pre-commit`: the staged files of the current worktree against the others. Prints a warning to stderr and exits 0; with `--strict` it exits 1.
- `hook claude`: reads a Claude Code PreToolUse payload from stdin. See below.

Exit codes: 0 success (or no overlaps), 1 overlaps found (only with `--strict`; without it the exit code is always 0 on success), 2 usage error, 3 not a git repository or git failed.

The base is `--base`, else `base` from the config file, else `origin/HEAD`, else `main`, else `master`. If none exists the command fails and asks for `--base`.

### Claude Code hook

On Edit, MultiEdit, Write and NotebookEdit the hook checks the target file. For Edit and MultiEdit it finds the lines `old_string` occupies in the current file (every occurrence with `replace_all`, else the first); Write of an existing file counts as the whole file, Write of a new file as an added file. If `old_string` is not found or the file cannot be read, it only knows that the file will be touched. If another worktree has changed the file, the hook prints

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"<warning>"}}
```

so the warning reaches the model before the edit. It never sets `permissionDecision` to `allow`, so your permission prompts stay as they are. Set `WORKTREE_OVERLAP_MODE=ask` to emit `permissionDecision: "ask"` with the warning as the reason, so you confirm each such edit. Other tools produce no output. Any internal error also produces no output and exit 0; set `DEBUG=1` to see the error on stderr. A repository with a single worktree exits immediately.

## Example output

A demo repository with three worktrees (`app` on main, `feature-login`, `fix-cache`), output pasted from a real run:

```
$ worktree-overlap status
conflict-likely (2)
  src/auth.js
    feature-login  line 12
    fix-cache      line 14
  src/session.js
    feature-login  added
    fix-cache      added

hot-file (1)
  package-lock.json
    feature-login  line 3
    fix-cache      line 25

same-file (1)
  src/cache.js
    feature-login  line 5
    fix-cache      line 50

$ worktree-overlap check src/cache.js
same-file (1)
  src/cache.js
    feature-login  line 5
    fix-cache      line 50

$ worktree-overlap check src/auth.js --lines 12-13
conflict-likely (1)
  src/auth.js
    feature-login  lines 12-13
    fix-cache      line 14

$ echo '{"tool_name":"Edit","tool_input":{"file_path":"/tmp/demo/feature-login/src/auth.js","old_string":"line 11\nline 12\n","new_string":"x\n"},"cwd":"/tmp/demo/feature-login"}' | worktree-overlap hook claude
{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"worktree-overlap: src/auth.js: you are about to edit lines 11-12, already changed in another worktree: fix-cache (line 14). Level: conflict-likely. Coordinate with that work or edit different lines; run `worktree-overlap status` for the full picture."}}

$ WORKTREE_OVERLAP_MODE=ask ... (same input)
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"worktree-overlap: src/auth.js: you are about to edit lines 11-12, already changed in another worktree: fix-cache (line 14). Level: conflict-likely. Coordinate with that work or edit different lines; run `worktree-overlap status` for the full picture."}}
```

## How levels are decided

Each worktree is diffed against `merge-base(base, HEAD)`, so committed, staged, unstaged and untracked changes are all included. Modified files carry the changed line ranges in base coordinates. Renames count as a delete plus an add. For each pair of worktrees that touch the same file:

For the hook and `check --lines`, the lines about to be edited count as the current worktree's range. They are mapped back to merge-base coordinates through the worktree's own diff, so earlier changes above the target do not skew the comparison.

- `conflict-likely`: the line ranges overlap or are at most 3 lines apart, or one side added or deleted the file (including both adding the same path, or one deleting while the other edits).
- `hot-file`: the file is on the shared-file list and two worktrees touch it, whatever the regions. Built in: package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock*, Cargo.lock, poetry.lock, uv.lock, go.sum, Gemfile.lock, composer.lock, `**/migrations/**`, `*.sql`, `openapi.*`, `schema.prisma`, `*.proto`.
- `same-file`: both changed it, in different regions (or the edited lines are unknown).

A file gets the strongest level of its pairs, in the order conflict-likely, hot-file, same-file.

## Config file

Optional `.worktree-overlap.json` in the repository root (the worktree you run from):

```json
{ "base": "main", "hotFiles": ["extra/glob/**"], "ignore": ["dist/**"] }
```

- `base`: default base ref; `--base` overrides it.
- `hotFiles`: extra patterns treated like the built-in list.
- `ignore`: patterns that are skipped entirely.

Globs support `**`, `*` and `?`. A pattern without a slash matches the file name at any depth. Commit the file, otherwise it shows up as an untracked change in every worktree.

## Using it with other agents

Pre-commit, plain git hook:

```sh
# .git/hooks/pre-commit (chmod +x); hooks are shared by all worktrees
#!/bin/sh
exec npx --no-install worktree-overlap pre-commit
```

Add `--strict` to block the commit instead of only warning. With husky, put the same line in `.husky/pre-commit`. With lefthook:

```yaml
pre-commit:
  commands:
    worktree-overlap:
      run: worktree-overlap pre-commit
```

For agents with their own hook systems (Codex, Cursor, Aider and others), call `worktree-overlap check <file> --strict` before an edit and treat exit code 1 as "someone else changed this file". Add `--lines 12-14,40` (the lines you are about to edit, in the file's current numbering) to get `conflict-likely` only when those lines are near the other worktree's changes, instead of `same-file`. The `--json` output is stable enough to parse; the current worktree's entry then has a `planned` field with those ranges.

## Limitations

- Text-level only. It compares line ranges, with no symbol or semantic analysis, so two edits to the same function in different regions look like `same-file`, and a renamed function used elsewhere is not detected.
- Only local worktrees of one repository. Remote branches, other clones and unpushed work on other machines are not seen.
- The hook runs a few git calls per edit (one `git worktree list`, then a merge-base, a diff and a status per worktree). On a small repository with three worktrees a hook call takes about 160 ms in total, roughly 95 ms of which is Node.js starting up; large repositories take longer.
- The Claude Code hook format and plugin manifest may change between releases; this was written against the PreToolUse `hookSpecificOutput` format.
- The warning is advisory. It does not stop an edit unless you use `ask` mode or a strict pre-commit.
- Paths with a tab, quote or backslash in the name are reported as whole-file changes without line ranges.

## Comparison

Clash and Grove cover similar ground and focus on merge-time or dashboard views; worktree-overlap focuses on warning at edit time.

## License

MIT. See [LICENSE](LICENSE).
