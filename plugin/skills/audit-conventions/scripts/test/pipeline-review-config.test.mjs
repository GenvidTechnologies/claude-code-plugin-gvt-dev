// The audit validates the review-pipeline skill's optional `pipelineReview`
// block of .gvt-agent.json with that skill's own validator.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { pipelineReviewConfigFindings } from '../lib/pipeline-review-config.mjs';
import { withTempMigratedRepo } from './helpers/temp-repo.mjs';

const AUDIT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'audit.mjs');

test('pipelineReviewConfigFindings: an absent or valid block yields nothing', async () => {
  assert.deepEqual(await pipelineReviewConfigFindings(undefined), []);
  assert.deepEqual(await pipelineReviewConfigFindings({}), []);
  assert.deepEqual(await pipelineReviewConfigFindings({ pipelineReview: { skip: ['safety'], thresholds: { 'ci-runs': { limit: 10 } } } }), []);
});

test('pipelineReviewConfigFindings: one error finding for each problem, naming the key', async () => {
  const findings = await pipelineReviewConfigFindings({ pipelineReview: { skip: ['nope'], typo: 1 } });
  assert.equal(findings.length, 2);
  for (const f of findings) {
    assert.equal(f.kind, 'pipeline-review-config');
    assert.equal(f.severity, 'error');
    assert.equal(f.ok, false);
  }
  assert.match(findings.map((f) => f.detail).join('\n'), /`pipelineReview\.typo`[\s\S]*`pipelineReview\.skip`|`pipelineReview\.skip`[\s\S]*`pipelineReview\.typo`/);
});

test('pipelineReviewConfigFindings: a plugin tree without the review-pipeline skill yields nothing', async () => {
  const missing = join(dirname(fileURLToPath(import.meta.url)), 'no-such-dir', 'config.mjs');
  assert.deepEqual(await pipelineReviewConfigFindings({ pipelineReview: { typo: 1 } }, missing), []);
});

async function auditWith(pipelineReview) {
  const dir = await withTempMigratedRepo(async (d) => {
    await writeFile(join(d, '.gvt-agent.json'), JSON.stringify({ project: { name: 'foo' }, commands: { validate: 'echo ok' }, pipelineReview }, null, 2));
  });
  try {
    return spawnSync(process.execPath, [AUDIT_PATH], { cwd: dir, encoding: 'utf8' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('audit: an invalid pipelineReview block is an error and fails the audit', async () => {
  const r = await auditWith({ thresholds: { 'ci-runs': { nope: 1 } } });
  assert.match(r.stdout, /`pipelineReview\.thresholds\.ci-runs\.nope` in \.gvt-agent\.json unknown threshold/);
  assert.equal(r.status, 1, r.stdout);
});

test('audit: a valid pipelineReview block adds no finding', async () => {
  const r = await auditWith({ skip: ['freshness'] });
  assert.doesNotMatch(r.stdout, /review-pipeline skill refuses to run/);
  assert.equal(r.status, 0, r.stdout);
});
