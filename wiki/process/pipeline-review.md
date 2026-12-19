---
type: convention
title: 'Pipeline Review'
description: 'The regular review of this repo''s development pipeline and tools with /gvt-dev:review-pipeline: its areas and checks, this repo''s configuration, and the cadence.'
tags: [process, pipeline-review]
status: stable
---
# Pipeline Review

`/gvt-dev:review-pipeline` reviews the development pipeline and tools of a repository, not its product. It is read-only: it prints a report, and it files an issue only for a finding that the user accepts. Each check is a kept, tested script in `plugin/skills/review-pipeline/scripts/`.

## Areas and checks

The review has four areas, each with its checks:

- **Safety**: `secrets`, `workflow-permissions`, `hooks`, `permissions`.
- **Freshness**: `dependencies`, `runtime`, `ci-actions`, `mcp-pins`.
- **Efficiency**: `ci-runs`, `release-steps`, `context-cost`.
- **Quality of the tooling**: `script-tests`, `inline-scripts`, `duplicates`, `conventions-audit`, `refactor-audit`.

What each check reads, what it reports, its thresholds and the `pipelineReview` block that configures it are in [`plugin/skills/review-pipeline/checks.md`](../../plugin/skills/review-pipeline/checks.md). The review calls `audit-conventions` instead of restating its checks. It calls a refactoring audit and a metrics command only when the project configures them (`refactorAuditCommand`, `metricsCommand`).

## This repo's configuration

`.gvt-agent.json` sets `pipelineReview.releaseDoc` to `plugin/docs/release-steps.md`, so `release-steps` counts the shared release steps. It sets no `metricsCommand` and no `refactorAuditCommand`, so the report says that no per-release history is available and that the refactoring audit did not run.

On this repo the `duplicates` check compares the plugin with the other installed gvt plugins. It reports the git-state guard (`plugin/hooks/git-state-guard.mjs`, its library and its test), which gvt-wiki ships in a near-identical copy. The `context-cost` check reports the per-session cost of the skill and agent descriptions of gvt-dev (from source) and of the other installed gvt plugins.

## Cadence

Run the review at each iteration close of the gvt-fleet project that holds this repo, and before a release. File an issue for each accepted finding through the review, then triage it like any other issue. Compare the report with the previous one: a finding that comes back after its issue closed means that the fix did not hold.
