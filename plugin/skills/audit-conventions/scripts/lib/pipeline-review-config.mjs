// Validates the optional `pipelineReview` block of .gvt-agent.json, which the
// review-pipeline skill reads. The rules live in that skill's
// scripts/lib/config.mjs, so the audit and the review share one validator.
//
// An invalid block is an `error`: the review refuses to run on it, so the
// project's review is broken until the block is fixed.
//
// The validator is loaded at run time. A plugin tree without the
// review-pipeline skill (a test fixture that copies only this skill) has no
// reader of the block, so the check yields nothing there.

import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const VALIDATOR = new URL('../../../review-pipeline/scripts/lib/config.mjs', import.meta.url);

/** One error finding per problem of the block; [] when it is valid or absent, or when the skill is absent. */
export async function pipelineReviewConfigFindings(repoConfig, validatorUrl = VALIDATOR) {
  if (repoConfig?.pipelineReview === undefined) return [];
  const url = validatorUrl instanceof URL ? validatorUrl : pathToFileURL(validatorUrl);
  if (!existsSync(url)) return [];
  const { validateConfig } = await import(url.href);
  return validateConfig(repoConfig.pipelineReview).map((p) => ({
    kind: 'pipeline-review-config',
    ok: false,
    severity: 'error',
    detail: `\`${p.key}\` in .gvt-agent.json ${p.detail} — the review-pipeline skill refuses to run until it is fixed.`,
  }));
}
