import { test } from 'node:test';
import assert from 'node:assert/strict';

import { conventionsAudit, duplicates, inlineScripts, refactorAudit, scriptTests, similarity } from '../lib/checks/quality.mjs';
import { fail, fixture, ok, tempDir, writeTree } from './helpers.mjs';

test('script-tests reports scripts that no test names', async () => {
  const { ctx } = fixture({
    files: {
      'scripts/tested.mjs': 'x',
      'scripts/lonely.mjs': 'x',
      'hooks/lib/guard.mjs': 'x',
      'src/app.mjs': 'not a tool folder',
      'scripts/test/tested.test.mjs': "import '../tested.mjs'; import '../../hooks/lib/guard.mjs';",
    },
  });
  const r = await scriptTests(ctx);
  assert.match(r.measured[0], /3 scripts .* 1 test files; 2 scripts named in a test/);
  assert.equal(r.findings.length, 1);
  assert.deepEqual(r.findings[0].evidence, ['scripts/lonely.mjs']);
});

test('inline-scripts reports long script blocks in Markdown, and skips the raw dir and CHANGELOG', async () => {
  const block = (n, lang = 'bash') => ['```' + lang, ...Array.from({ length: n }, (_, i) => `echo ${i}`), '```'].join('\n');
  const { ctx } = fixture({
    files: {
      'docs/a.md': `# A\n\n${block(4)}\n\n${block(6, 'js')}\n\n${block(9, 'json')}\n`,
      'raw/old.md': block(10),
      'CHANGELOG.md': block(10),
    },
    repoConfig: { wiki: { rawDir: 'raw' } },
    block: { thresholds: { 'inline-scripts': { maxLines: 5 } } },
  });
  const r = await inlineScripts(ctx);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].summary, /6-line js block in docs\/a\.md/);
});

test('similarity is the Jaccard index of line sets', () => {
  assert.equal(similarity(['a', 'b'], ['a', 'b']), 1);
  assert.equal(similarity(['a', 'b'], ['b', 'c']), 1 / 3);
  assert.equal(similarity([], []), 0);
});

test('duplicates finds identical and near-identical files in another installed plugin', async () => {
  const body = Array.from({ length: 30 }, (_, i) => `line ${i};`).join('\n');
  const other = tempDir('review-pipeline-other-');
  writeTree(other, { 'hooks/guard.mjs': body, 'lib/near.mjs': body.replace('line 0;', 'changed;'), 'lib/far.mjs': 'unrelated\n'.repeat(30) });
  const { ctx } = fixture({
    files: { 'hooks/guard.mjs': body, 'short.mjs': 'a\nb\n' },
    homeFiles: { '.claude/plugins/installed_plugins.json': { plugins: { 'wiki@m': [{ scope: 'user', installPath: other, version: '0.3.0' }] } } },
  });
  const r = await duplicates(ctx);
  const s = r.findings.map((f) => f.summary).sort();
  assert.equal(s.length, 2);
  assert.match(s[0], /hooks\/guard\.mjs is 94% similar to lib\/near\.mjs in plugin wiki@0\.3\.0/);
  assert.match(s[1], /hooks\/guard\.mjs is identical to hooks\/guard\.mjs in plugin wiki@0\.3\.0/);
});

test('duplicates reads compareWith folders, and does not run with nothing to compare', async () => {
  assert.equal((await duplicates(fixture().ctx)).status, 'not-run');
  const other = tempDir('review-pipeline-cmp-');
  const body = Array.from({ length: 25 }, (_, i) => `x${i}`).join('\n');
  writeTree(other, { 'a.sh': body });
  const r = await duplicates(fixture({ files: { 'b.sh': body }, block: { compareWith: [other] } }).ctx);
  assert.equal(r.findings.length, 1);
});

const auditOutput = ['## Audit Results', '', '### Errors (must fix)', '- missing CLAUDE.md', '### Warnings', '- w1', '- w2', '### Summary', '- required: 1 of 2 satisfied.'].join('\n');

test('conventions-audit runs the audit and reports its errors and warnings', async () => {
  const pluginRoot = tempDir('review-pipeline-plugin-');
  writeTree(pluginRoot, { 'skills/audit-conventions/scripts/audit.mjs': '' });
  const { ctx, calls } = fixture({ files: { '.gvt-agent.json': {} }, pluginRoot, commands: (cmd) => (cmd === process.execPath ? fail(1, '', auditOutput) : undefined) });
  const r = await conventionsAudit(ctx);
  assert.equal(calls.at(-1).opts.cwd, ctx.repoRoot);
  assert.deepEqual(r.findings.map((f) => f.summary), ['audit-conventions reports 1 error(s)', 'audit-conventions reports 2 warning(s)']);
  assert.ok(r.measured.includes('required: 1 of 2 satisfied.'));
});

test('conventions-audit does not run without .gvt-agent.json', async () => {
  const pluginRoot = tempDir('review-pipeline-plugin-');
  writeTree(pluginRoot, { 'skills/audit-conventions/scripts/audit.mjs': '' });
  const r = await conventionsAudit(fixture({ pluginRoot }).ctx);
  assert.equal(r.status, 'not-run');
});

test('refactor-audit runs the configured command, and does not run without one', async () => {
  assert.equal((await refactorAudit(fixture().ctx)).status, 'not-run');
  const { ctx } = fixture({ block: { refactorAuditCommand: 'node r.mjs' }, commands: (cmd) => (cmd === 'node r.mjs' ? fail(1, '', 'dup code in a\n') : undefined) });
  const r = await refactorAudit(ctx);
  assert.equal(r.findings.length, 1);
  assert.deepEqual(r.findings[0].evidence, ['dup code in a']);
  const okRun = await refactorAudit(fixture({ block: { refactorAuditCommand: 'x' }, commands: () => ok('clean\n') }).ctx);
  assert.equal(okRun.status, 'pass');
});
