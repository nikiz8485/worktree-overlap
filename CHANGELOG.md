# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
