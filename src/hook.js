import path from 'node:path';
import { overlapsForPaths } from './overlaps.js';
import { formatWarning } from './format.js';

const TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/**
 * Claude Code PreToolUse hook. Returns the stdout JSON, or null for "say nothing".
 * Never emits permissionDecision "allow": that would skip the user's own permission prompts.
 * @param {string} stdin
 * @param {NodeJS.ProcessEnv} env
 * @returns {string|null}
 */
export function runHook(stdin, env = process.env) {
  const input = JSON.parse(stdin);
  if (!TOOLS.has(input.tool_name)) return null;
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof target !== 'string' || !target) return null;
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const [hit] = overlapsForPaths(cwd, [path.resolve(cwd, target)]);
  if (!hit) return null;
  const warning = formatWarning(hit);
  const specific = env.WORKTREE_OVERLAP_MODE === 'ask'
    ? { permissionDecision: 'ask', permissionDecisionReason: warning }
    : { additionalContext: warning };
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...specific } });
}
