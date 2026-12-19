import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AREAS, CHECKS, resolveConfig, validateConfig } from '../lib/config.mjs';
import { RUNNERS } from '../lib/review.mjs';

test('every check has a runner and a known area', () => {
  const areas = new Set(AREAS.map((a) => a.id));
  for (const c of CHECKS) {
    assert.ok(areas.has(c.area), `${c.id} area`);
    assert.equal(typeof RUNNERS[c.id], 'function', `${c.id} runner`);
  }
  assert.deepEqual(Object.keys(RUNNERS).sort(), CHECKS.map((c) => c.id).sort());
});

test('an absent block and a full valid block have no problem', () => {
  assert.deepEqual(validateConfig(undefined), []);
  assert.deepEqual(
    validateConfig({
      skip: ['freshness', 'ci-runs'],
      thresholds: { 'ci-runs': { maxFailureRate: 0.5 }, 'context-cost': { maxDescriptionTokens: 6000 } },
      compareWith: ['../other'],
      releaseDoc: 'docs/release.md',
      metricsCommand: 'node metrics.mjs',
      refactorAuditCommand: 'node refactor.mjs',
      fileIssue: 'tracker new --title {title} --body {bodyFile}',
    }),
    [],
  );
});

test('each kind of invalid value is reported with its key', () => {
  const keys = (block) => validateConfig(block).map((p) => p.key);
  assert.deepEqual(keys([]), ['pipelineReview']);
  assert.deepEqual(keys({ typo: 1 }), ['pipelineReview.typo']);
  assert.deepEqual(keys({ skip: 'safety' }), ['pipelineReview.skip']);
  assert.deepEqual(keys({ skip: ['nope'] }), ['pipelineReview.skip']);
  assert.deepEqual(keys({ thresholds: { nope: {} } }), ['pipelineReview.thresholds.nope']);
  assert.deepEqual(keys({ thresholds: { 'ci-runs': { nope: 1 } } }), ['pipelineReview.thresholds.ci-runs.nope']);
  assert.deepEqual(keys({ thresholds: { 'ci-runs': { limit: -1 } } }), ['pipelineReview.thresholds.ci-runs.limit']);
  assert.deepEqual(keys({ thresholds: { 'ci-runs': { limit: '5' } } }), ['pipelineReview.thresholds.ci-runs.limit']);
  assert.deepEqual(keys({ thresholds: { secrets: { x: 1 } } }), ['pipelineReview.thresholds.secrets.x']);
  assert.deepEqual(keys({ compareWith: '../x' }), ['pipelineReview.compareWith']);
  assert.deepEqual(keys({ releaseDoc: '' }), ['pipelineReview.releaseDoc']);
  assert.deepEqual(keys({ fileIssue: 'gh issue create' }), ['pipelineReview.fileIssue', 'pipelineReview.fileIssue']);
});

test('resolveConfig skips by area or by check, and merges thresholds over the defaults', () => {
  const cfg = resolveConfig({ skip: ['safety', 'ci-runs'], thresholds: { 'ci-runs': { limit: 10 } } });
  const byId = (id) => CHECKS.find((c) => c.id === id);
  assert.match(cfg.skipReason(byId('secrets')), /area "safety"/);
  assert.match(cfg.skipReason(byId('ci-runs')), /check "ci-runs"/);
  assert.equal(cfg.skipReason(byId('runtime')), null);
  assert.equal(cfg.threshold('ci-runs', 'limit'), 10);
  assert.equal(cfg.threshold('ci-runs', 'maxFailureRate'), 0.2);
  assert.deepEqual(resolveConfig().compareWith, []);
});
