// The run context that every review-pipeline check receives.
//
// A check reads the repository only through this object, so a test can give
// it a temporary folder and a stubbed `exec`. `exec` never throws: a missing
// tool or a failing command comes back as `{ ok: false }`, and the check
// reports itself as not run instead of passed.

import { spawnSync } from 'node:child_process';
import { readOrNull } from './util.mjs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** Runs a command, without a shell unless opts.shell is set. Returns { ok, code, stdout, stderr, error }. */
export function defaultExec(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 120000,
    maxBuffer: 64 * 1024 * 1024,
    shell: opts.shell ?? false,
    windowsHide: true,
  });
  if (r.error) return { ok: false, code: null, stdout: '', stderr: '', error: r.error.message };
  return { ok: r.status === 0, code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * Builds a context.
 *   repoRoot  the repository under review
 *   config    the resolved pipelineReview configuration (lib/config.mjs)
 *   exec      the command runner (default: defaultExec)
 *   home      the user's home folder, for ~/.claude reads (default: os.homedir())
 *   pluginRoot the root of the gvt-dev plugin that runs the review
 */
export function makeContext({ repoRoot, config, exec = defaultExec, home = homedir(), pluginRoot, repoConfig = {} }) {
  let trackedCache;
  const ctx = {
    repoRoot,
    config,
    repoConfig,
    exec,
    home,
    pluginRoot,
    /** Runs a command in the repository. */
    run(cmd, args = [], opts = {}) {
      return exec(cmd, args, { cwd: repoRoot, ...opts });
    },
    /** The files git tracks, as forward-slash paths relative to repoRoot. Null when git fails. */
    tracked() {
      if (trackedCache !== undefined) return trackedCache;
      const r = exec('git', ['ls-files', '-z'], { cwd: repoRoot });
      trackedCache = r.ok ? r.stdout.split('\0').filter(Boolean) : null;
      return trackedCache;
    },
    /** Reads a file relative to repoRoot, or null when it cannot be read. */
    async read(rel) {
      return readOrNull(join(repoRoot, rel));
    },
    /** Reads a JSON file relative to repoRoot, or null when it is absent or invalid. */
    async readJson(rel) {
      const text = await ctx.read(rel);
      if (text === null) return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
  };
  return ctx;
}
