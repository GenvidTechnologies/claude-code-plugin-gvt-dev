// Test helpers: a temporary repository written from a { path: content } map,
// a temporary home folder, and an exec stub that answers `git ls-files` from
// the map and every other command from a table.

import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { resolveConfig } from '../lib/config.mjs';
import { makeContext } from '../lib/context.mjs';

export function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}

export function tempDir(prefix = 'review-pipeline-test-') {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

/**
 * Builds a context on a temporary repository.
 *   files     tracked files of the repository
 *   untracked files written but not listed by git ls-files
 *   homeFiles files under the temporary home folder
 *   commands  (cmd, args, opts) => result | undefined; undefined means "command not found"
 *   block     the pipelineReview block
 */
export function fixture({ files = {}, untracked = {}, homeFiles = {}, commands = () => undefined, block = {}, repoConfig = {}, pluginRoot, tracked } = {}) {
  const repoRoot = tempDir();
  const home = tempDir('review-pipeline-home-');
  writeTree(repoRoot, files);
  writeTree(repoRoot, untracked);
  writeTree(home, homeFiles);
  const calls = [];
  const exec = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });
    if (cmd === 'git' && args[0] === 'ls-files') {
      if (tracked === null) return { ok: false, code: 128, stdout: '', stderr: 'not a git repository' };
      return { ok: true, code: 0, stdout: Object.keys(files).join('\0'), stderr: '' };
    }
    const r = commands(cmd, args, opts);
    return r ?? { ok: false, code: null, stdout: '', stderr: '', error: `spawn ${cmd} ENOENT` };
  };
  const ctx = makeContext({ repoRoot, config: resolveConfig(block), exec, home, pluginRoot, repoConfig });
  return { ctx, repoRoot, home, calls };
}

export const ok = (stdout) => ({ ok: true, code: 0, stdout, stderr: '' });
export const fail = (code = 1, stderr = 'failed', stdout = '') => ({ ok: false, code, stdout, stderr });
