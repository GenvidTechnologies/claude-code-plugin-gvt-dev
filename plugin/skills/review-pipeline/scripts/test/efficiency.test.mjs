import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { ciRuns, contextCost, countSteps, releaseSteps } from '../lib/checks/efficiency.mjs';
import { fail, fixture, ok, tempDir, writeTree } from './helpers.mjs';

const run = (conclusion, minutes, workflowName = 'ci') => ({
  status: 'completed',
  conclusion,
  workflowName,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: new Date(Date.parse('2026-01-01T00:00:00Z') + minutes * 60000).toISOString(),
});

test('ci-runs measures the failure rate and median duration, and applies thresholds', async () => {
  const runs = [run('success', 2), run('failure', 30), run('failure', 40), run('cancelled', 1), { status: 'in_progress' }];
  const { ctx } = fixture({ commands: (cmd) => (cmd === 'gh' ? ok(JSON.stringify(runs)) : undefined), block: { thresholds: { 'ci-runs': { maxMedianMinutes: 20 } } } });
  const r = await ciRuns(ctx);
  assert.match(r.measured[0], /3 completed: failure rate 66\.7%, median duration 30\.0 min/);
  const s = r.findings.map((f) => f.summary).join('\n');
  assert.match(s, /failure rate 66\.7% is above 20%/);
  assert.match(s, /median duration 30\.0 min is above 20 min/);
});

test('ci-runs does not run when gh fails or there are no runs', async () => {
  assert.equal((await ciRuns(fixture({ commands: () => fail(1, 'no auth') }).ctx)).status, 'not-run');
  assert.match((await ciRuns(fixture({ commands: () => ok('[]') }).ctx)).reason, /no completed CI run/);
});

test('countSteps counts numbered headings and top-level items outside code fences', () => {
  const text = ['## 1. Fetch', '1. one', '2. two', '   3. nested', '```', '4. in code', '```', '### Step 2: Tag', 'text'].join('\n');
  assert.deepEqual(countSteps(text), { headings: 2, items: 2, total: 4 });
});

test('release-steps reads the configured doc and applies the threshold', async () => {
  const doc = ['1. a', '2. b', '3. c'].join('\n');
  const { ctx } = fixture({ files: { 'ship.md': doc }, block: { releaseDoc: 'ship.md', thresholds: { 'release-steps': { maxSteps: 2 } } } });
  const r = await releaseSteps(ctx);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].summary, /3 documented steps \(threshold 2\)/);
});

test('release-steps finds a conventional doc, and does not run without one', async () => {
  assert.equal((await releaseSteps(fixture({ files: { 'RELEASING.md': '1. a\n' } }).ctx)).status, 'pass');
  const r = await releaseSteps(fixture().ctx);
  assert.equal(r.status, 'not-run');
  assert.match(r.reason, /set pipelineReview\.releaseDoc/);
});

const skill = (desc) => `---\nname: x\ndescription: ${desc}\n---\n# body\n`;

test('context-cost sums descriptions of the own plugin and installed plugins, without double counting', async () => {
  const installed = tempDir('review-pipeline-installed-');
  writeTree(installed, {
    'skills/other/SKILL.md': skill('y'.repeat(400)),
    'agents/helper.md': `---\nname: h\ndescription: >\n  ${'z'.repeat(200)}\n---\n`,
    'hooks/hooks.json': { hooks: { SessionStart: [{ hooks: [{ command: 'node s.mjs' }] }] } },
  });
  const { ctx } = fixture({
    files: {
      'plugin/.claude-plugin/plugin.json': { name: 'mine' },
      'plugin/skills/a/SKILL.md': skill('x'.repeat(800)),
      'CLAUDE.md': 'w'.repeat(400),
    },
    homeFiles: {
      '.claude/plugins/installed_plugins.json': {
        plugins: {
          'mine@m': [{ scope: 'user', installPath: join(installed, 'nope'), version: '1.0.0' }],
          'other@m': [{ scope: 'user', installPath: installed, version: '2.0.0' }],
        },
      },
    },
    block: { thresholds: { 'context-cost': { maxDescriptionTokens: 300, maxClaudeMdTokens: 50 } } },
  });
  const r = await contextCost(ctx);
  const m = r.measured.join('\n');
  assert.match(m, /mine \(source in plugin\): 1 skill and 0 agent descriptions, about 200 tokens/);
  assert.match(m, /other@2\.0\.0: 1 skill and 1 agent descriptions, about 150 tokens/);
  assert.match(m, /all loaded plugins: about 350 tokens/);
  assert.match(m, /CLAUDE\.md: about 100 tokens/);
  const s = r.findings.map((f) => f.summary).join('\n');
  assert.match(s, /about 350 tokens in every session \(threshold 300\)/);
  assert.match(s, /CLAUDE\.md loads about 100 tokens/);
  const g = r.gaps.join('\n');
  assert.match(g, /1 SessionStart hook\(s\) found/);
  assert.match(g, /No per-release history is available/);
});

test('context-cost includes the metrics command output when one is configured', async () => {
  const { ctx } = fixture({ block: { metricsCommand: 'node metrics.mjs' }, commands: (cmd, args, opts) => (opts.shell && cmd === 'node metrics.mjs' ? ok('weight: 100\n') : undefined) });
  const r = await contextCost(ctx);
  assert.ok(r.measured.includes('metrics: weight: 100'));
  assert.doesNotMatch(r.gaps.join('\n'), /No per-release history/);
});
