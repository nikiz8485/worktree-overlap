# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-14

### Added
- Line-precise hook warnings: for Edit and MultiEdit the hook finds the lines `old_string` occupies (all occurrences with `replace_all`), for Write of an existing file it uses the whole file, so `conflict-likely` fires when the planned lines are close to another worktree's changes. The warning names the lines about to be edited.
- Planned lines are mapped back to merge-base coordinates through the current worktree's own changes (`mapToBase`).
- `overlapsForPaths(cwd, paths, {planned})` and `check --lines <a-b,...>` so other agents' hooks can pass planned line ranges.

## [0.1.1] - 2026-12-14

### Changed
- Plugin manifest declares that the plugin makes no network calls (`network.hosts` is empty).
- Marketplace manifest has a description.

## [0.1.0] - 2026-12-14

### Added
- `status`, `check` and `pre-commit` commands.
- `hook claude`: Claude Code PreToolUse hook that warns before an edit to a file another worktree has changed; `WORKTREE_OVERLAP_MODE=ask` asks for confirmation instead.
- Overlap levels `conflict-likely`, `hot-file` and `same-file`, with line ranges in base coordinates.
- Optional `.worktree-overlap.json` (`base`, `hotFiles`, `ignore`).
- Claude Code plugin and marketplace manifests.
