#!/usr/bin/env node
// CLI of the review-pipeline skill. The checks live in lib/checks/; this file
// parses argv, loads .gvt-agent.json, and prints what the lib returns.
//
// Usage:
//   node review-pipeline.mjs run [--root <dir>] [--only <id,id>] [--json <file>]
//   node review-pipeline.mjs draft --report <json> --finding <Fn>
//   node review-pipeline.mjs file --report <json> --finding <Fn> [--root <dir>]
//        [--title <t>] [--body-file <f>]   (file the user's edited draft)
//   node review-pipeline.mjs check-config [--root <dir>]
//
// `run` prints the Markdown report and, with --json, saves the full review
// for `draft` and `file`. It writes no other file. `file` is the only
// subcommand that changes anything outside the review: it files one issue.
//
// Exit: 0 success (findings do not fail a run), 1 invalid configuration or a
// failed filing, 2 usage error.

import { promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { resolveConfig, validateConfig } from './lib/config.mjs';
import { defaultExec, makeContext } from './lib/context.mjs';
import { draftIssue, renderMarkdown, runReview } from './lib/review.mjs';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const USAGE = `Usage:
  node review-pipeline.mjs run [--root <dir>] [--only <id,id>] [--json <file>]
  node review-pipeline.mjs draft --report <json> --finding <Fn>
  node review-pipeline.mjs file --report <json> --finding <Fn> [--root <dir>] [--title <t>] [--body-file <f>]
  node review-pipeline.mjs check-config [--root <dir>]`;

class UsageError extends Error {}

async function loadRepoConfig(root) {
  try {
    return JSON.parse(await fs.readFile(join(root, '.gvt-agent.json'), 'utf8'));
  } catch {
    return {};
  }
}

function printProblems(problems) {
  for (const p of problems) console.error(`invalid ${p.key}: ${p.detail}`);
}

async function loadReport(path, id) {
  if (!path || !id) throw new UsageError('--report and --finding are required');
  const review = JSON.parse(await fs.readFile(path, 'utf8'));
  const f = review.findings.find((x) => x.id === id);
  if (!f) throw new UsageError(`no finding ${id} in ${path}`);
  return { review, finding: f, draft: draftIssue(f, { repo: review.repo, date: review.date }) };
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: { root: { type: 'string' }, only: { type: 'string' }, json: { type: 'string' }, report: { type: 'string' }, finding: { type: 'string' }, title: { type: 'string' }, 'body-file': { type: 'string' } },
  });
  const root = resolve(values.root ?? process.cwd());
  const repoConfig = await loadRepoConfig(root);

  if (cmd === 'check-config') {
    const problems = validateConfig(repoConfig.pipelineReview);
    printProblems(problems);
    if (!problems.length) console.log(repoConfig.pipelineReview ? 'pipelineReview: valid' : 'pipelineReview: absent (defaults apply)');
    return problems.length ? 1 : 0;
  }

  if (cmd === 'run') {
    const problems = validateConfig(repoConfig.pipelineReview);
    if (problems.length) {
      printProblems(problems);
      return 1;
    }
    const ctx = makeContext({ repoRoot: root, config: resolveConfig(repoConfig.pipelineReview), repoConfig, pluginRoot: PLUGIN_ROOT });
    const only = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
    const review = await runReview(ctx, { only });
    const meta = { repo: repoConfig.project?.name ?? basename(root), date: new Date().toISOString().slice(0, 10) };
    process.stdout.write(renderMarkdown(review, meta));
    if (values.json) await fs.writeFile(values.json, JSON.stringify({ ...meta, ...review }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'draft') {
    const { draft } = await loadReport(values.report, values.finding);
    console.log(`# ${draft.title}\n\n${draft.body}`);
    return 0;
  }

  if (cmd === 'file') {
    const { draft } = await loadReport(values.report, values.finding);
    if (values.title) draft.title = values.title;
    let bodyFile = values['body-file'] && resolve(values['body-file']);
    if (!bodyFile) {
      bodyFile = join(await fs.mkdtemp(join(tmpdir(), 'review-pipeline-')), 'issue.md');
      await fs.writeFile(bodyFile, draft.body);
    }
    const template = repoConfig.pipelineReview?.fileIssue;
    let r;
    if (template) {
      const title = `"${draft.title.replace(/["`$\\]/g, '')}"`;
      const command = template.split('{title}').join(title).split('{bodyFile}').join(`"${bodyFile}"`);
      r = defaultExec(command, [], { cwd: root, shell: true });
    } else if (repoConfig.bugTracker?.kind === 'github') {
      r = defaultExec('gh', ['issue', 'create', '--title', draft.title, '--body-file', bodyFile], { cwd: root });
    } else {
      console.error('No tracker command to file with: set pipelineReview.fileIssue, or use a bugTracker block of kind "github".');
      console.error(`The draft is in ${bodyFile}.`);
      return 1;
    }
    if (!r.ok) {
      console.error(`Filing failed (exit ${r.code}): ${(r.stderr || r.error || '').trim()}`);
      console.error(`The draft is in ${bodyFile}.`);
      return 1;
    }
    process.stdout.write(r.stdout);
    return 0;
  }

  throw new UsageError(cmd ? `unknown subcommand: ${cmd}` : 'a subcommand is required');
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof UsageError || err?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      console.error(`${err.message}\n${USAGE}`);
      process.exit(2);
    }
    console.error(err?.stack ?? String(err));
    process.exit(1);
  },
);
