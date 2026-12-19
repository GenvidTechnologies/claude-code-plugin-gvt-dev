import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { frontmatterDescription, codeFences, majorOf } from '../lib/util.mjs';
import { draftIssue, renderMarkdown, runReview, RUNNERS } from '../lib/review.mjs';
import { fixture, tempDir, writeTree } from './helpers.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'review-pipeline.mjs');

test('runReview reports skipped checks, keeps not-run reasons, and numbers findings by area', async () => {
  const { ctx } = fixture({
    files: { '.github/workflows/a.yml': 'on: push\n' },
    block: { skip: ['freshness', 'efficiency', 'quality', 'hooks'] },
  });
  const review = await runReview(ctx);
  const byId = Object.fromEntries(review.results.map((r) => [r.id, r]));
  assert.equal(byId.runtime.status, 'skipped');
  assert.equal(byId.hooks.status, 'skipped');
  assert.equal(byId['workflow-permissions'].status, 'findings');
  assert.deepEqual(review.findings.map((f) => f.id), ['F1']);
  assert.equal(review.findings[0].check, 'workflow-permissions');
});

test('a check that throws is reported as not run, never as passed', async () => {
  const saved = RUNNERS.secrets;
  RUNNERS.secrets = async () => {
    throw new Error('boom');
  };
  try {
    const review = await runReview(fixture().ctx, { only: ['secrets'] });
    assert.equal(review.results.length, 1);
    assert.equal(review.results[0].status, 'not-run');
    assert.match(review.results[0].reason, /the check failed: boom/);
  } finally {
    RUNNERS.secrets = saved;
  }
});

test('renderMarkdown has one section per area, the evidence and action of each finding, and the checks that could not run', async () => {
  const { ctx } = fixture({ files: { '.github/workflows/a.yml': 'on: push\n' } });
  const review = await runReview(ctx, { only: ['safety', 'ci-runs'] });
  const md = renderMarkdown(review, { repo: 'demo', date: '2026-01-01' });
  assert.match(md, /^# Pipeline review: demo \(2026-01-01\)/);
  assert.match(md, /\| Safety \| 4 \| 1 \| 0 \| 0 \|/);
  assert.match(md, /\| Efficiency \| 0 \| 0 \| 1 \| 0 \|/);
  assert.match(md, /\*\*F1\*\* \[medium\] \.github\/workflows\/a\.yml sets no top-level permissions/);
  assert.match(md, /- Evidence: /);
  assert.match(md, /- Proposed action: /);
  assert.match(md, /## Checks that could not run\n\n- `ci-runs` \(efficiency\): gh run list failed/);
  assert.match(md, /## Limits of the checks that ran/);
});

test('draftIssue builds a title and a body with the evidence and a check to close it', () => {
  const d = draftIssue({ id: 'F2', check: 'runtime', area: 'freshness', severity: 'low', summary: 'Old node', evidence: ['e1'], action: 'Move to 26.' }, { repo: 'demo', date: '2026-01-01' });
  assert.equal(d.title, 'Old node');
  assert.match(d.body, /## Outcome\n\nMove to 26\./);
  assert.match(d.body, /- e1/);
  assert.match(d.body, /--only runtime/);
});

test('frontmatterDescription reads plain, quoted and folded scalars', () => {
  assert.equal(frontmatterDescription('---\ndescription: a b\n---\n'), 'a b');
  assert.equal(frontmatterDescription("---\ndescription: 'a: b'\n---\n"), 'a: b');
  assert.equal(frontmatterDescription('---\r\ndescription: >-\r\n  a\r\n  b\r\nname: x\r\n---\r\n'), 'a b');
  assert.equal(frontmatterDescription('# no frontmatter'), null);
});

test('codeFences and majorOf', () => {
  const f = codeFences('x\n```bash\na\nb\n```\n~~~\nc\n~~~\n');
  assert.deepEqual(f.map((x) => [x.lang, x.startLine, x.body.length]), [['bash', 2, 2], ['', 6, 1]]);
  assert.equal(majorOf('^1.2.3'), 1);
  assert.equal(majorOf('v20'), 20);
  assert.ok(Number.isNaN(majorOf('latest')));
});

const cli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

test('CLI check-config exits 0 for a valid block and 1 for an invalid one', () => {
  const good = tempDir();
  writeTree(good, { '.gvt-agent.json': { pipelineReview: { skip: ['safety'] } } });
  const r1 = cli(['check-config', '--root', good]);
  assert.equal(r1.status, 0);
  assert.match(r1.stdout, /pipelineReview: valid/);
  const bad = tempDir();
  writeTree(bad, { '.gvt-agent.json': { pipelineReview: { skip: ['nope'] } } });
  const r2 = cli(['check-config', '--root', bad]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /invalid pipelineReview\.skip/);
});

test('CLI run refuses an invalid block, and a usage error exits 2', () => {
  const bad = tempDir();
  writeTree(bad, { '.gvt-agent.json': { pipelineReview: { typo: true } } });
  assert.equal(cli(['run', '--root', bad]).status, 1);
  assert.equal(cli(['nope']).status, 2);
  assert.equal(cli(['draft']).status, 2);
});

test('CLI run writes the JSON review, and draft prints an issue from it', () => {
  const root = tempDir();
  writeTree(root, { '.gvt-agent.json': { project: { name: 'demo' }, pipelineReview: { skip: ['safety', 'freshness', 'efficiency', 'quality'] } } });
  const out = join(tempDir(), 'review.json');
  const r = cli(['run', '--root', root, '--json', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# Pipeline review: demo/);
  // A review with no finding has nothing to draft.
  const d = cli(['draft', '--report', out, '--finding', 'F1']);
  assert.equal(d.status, 2);
  assert.match(d.stderr, /no finding F1/);
});

test('CLI file runs the fileIssue template with the title and the body file', () => {
  const root = tempDir();
  const tool = join(tempDir(), 'tracker.mjs');
  writeTree(dirname(tool), { 'tracker.mjs': "import fs from 'node:fs'; console.log('title=' + process.argv[2]); console.log('body=' + fs.readFileSync(process.argv[3], 'utf8').split('\\n')[0]);\n" });
  writeTree(root, { '.gvt-agent.json': { pipelineReview: { fileIssue: `node "${tool}" {title} {bodyFile}` } } });
  const report = join(tempDir(), 'review.json');
  const f = { id: 'F1', check: 'runtime', area: 'freshness', severity: 'low', summary: 'Old node', evidence: ['e'], action: 'Move.' };
  writeTree(dirname(report), { 'review.json': { repo: 'demo', date: '2026-01-01', results: [], findings: [f] } });
  const r = cli(['file', '--root', root, '--report', report, '--finding', 'F1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /title=Old node/);
  assert.match(r.stdout, /body=## Outcome/);
  const edited = join(tempDir(), 'edited.md');
  writeTree(dirname(edited), { 'edited.md': 'Edited body\n' });
  const r2 = cli(['file', '--root', root, '--report', report, '--finding', 'F1', '--title', 'New title', '--body-file', edited]);
  assert.match(r2.stdout, /title=New title/);
  assert.match(r2.stdout, /body=Edited body/);
});

test('CLI file without a tracker command keeps the draft and exits 1', () => {
  const root = tempDir();
  writeTree(root, { '.gvt-agent.json': {} });
  const report = join(tempDir(), 'review.json');
  writeTree(dirname(report), { 'review.json': { repo: 'demo', date: '2026-01-01', results: [], findings: [{ id: 'F1', check: 'x', area: 'y', severity: 'low', summary: 's', evidence: [], action: 'a' }] } });
  const r = cli(['file', '--root', root, '--report', report, '--finding', 'F1']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No tracker command to file with/);
});
