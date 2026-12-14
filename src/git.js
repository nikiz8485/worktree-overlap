import { execFileSync } from 'node:child_process';

export class GitError extends Error {}

// Git exports these to hooks; inherited, they would point every call at the wrong repo.
const REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'];

/**
 * Run git with an argument array (never a shell string) and return stdout.
 * @param {string} cwd
 * @param {string[]} args
 * @param {{inherit?: boolean}} [opts] inherit: keep GIT_* repo variables (needed to read the index of a running commit)
 * @returns {string}
 */
export function git(cwd, args, { inherit = false } = {}) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  if (!inherit) for (const k of REPO_ENV) delete env[k];
  try {
    return execFileSync('git', ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const detail = (e.stderr ? e.stderr.toString() : e.message).trim();
    throw new GitError(`git ${args.join(' ')} failed: ${detail}`);
  }
}
