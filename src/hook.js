import fs from 'node:fs';
import path from 'node:path';
import { overlapsForPaths } from './overlaps.js';
import { formatWarning } from './format.js';

const TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

const count = (s) => s.split('\n').length - 1;

/**
 * Lines the pending tool call touches, in the current file's coordinates. Null means unknown
 * (NotebookEdit, unreadable file, old_string not found): the caller then assumes "touched, lines unknown".
 * shortcut: MultiEdit edits are searched in the file as it is now, not after the earlier edits; upgrade if that misleads.
 * @param {string} tool
 * @param {any} input
 * @param {string} file absolute path
 * @returns {import('./overlaps.js').Planned|null}
 */
function plannedEdit(tool, input, file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' && tool === 'Write' ? { status: 'added', ranges: [] } : null; }
  if (tool === 'Write') return { status: 'modified', ranges: text ? [[1, count(text) + (text.endsWith('\n') ? 0 : 1)]] : [] };
  const edits = tool === 'MultiEdit' ? input.edits : tool === 'Edit' ? [input] : [];
  const ranges = [];
  for (const e of Array.isArray(edits) ? edits : []) {
    const old = e?.old_string;
    if (typeof old !== 'string' || !old) continue;
    const span = count(old.endsWith('\n') ? old.slice(0, -1) : old);
    for (let i = text.indexOf(old); i >= 0; i = e.replace_all ? text.indexOf(old, i + old.length) : -1) {
      const start = count(text.slice(0, i)) + 1;
      ranges.push([start, start + span]);
    }
  }
  return ranges.length ? { status: 'modified', ranges } : null;
}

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
  const abs = path.resolve(cwd, target);
  let planned;
  try { planned = plannedEdit(input.tool_name, input.tool_input, abs); } catch { planned = null; }
  const [hit] = overlapsForPaths(cwd, [abs], planned ? { planned: new Map([[abs, planned]]) } : {});
  if (!hit) return null;
  const warning = formatWarning(hit);
  const specific = env.WORKTREE_OVERLAP_MODE === 'ask'
    ? { permissionDecision: 'ask', permissionDecisionReason: warning }
    : { additionalContext: warning };
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...specific } });
}
