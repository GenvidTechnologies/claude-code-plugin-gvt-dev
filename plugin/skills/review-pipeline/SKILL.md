---
name: review-pipeline
description: Runs a read-only review of the project's development pipeline and tools — safety, freshness, efficiency and tooling quality — with kept, tested check scripts, and reports each finding with its evidence and a proposed action. Files an issue for each finding the user accepts. Use on a regular cadence, such as each iteration close, or when the user asks whether the pipeline is safe, up to date or efficient.
metadata:
  expects:
    files:
      - path: .gvt-agent.json
        required: false
        reason: Its pipelineReview block skips areas or checks and sets thresholds, and its bugTracker block says how to file an accepted finding
    config:
      - key: pipelineReview
        in: .gvt-agent.json
        required: false
        reason: Skips areas or checks, sets thresholds, and names the release doc, the metrics command, the refactoring audit command and the issue-filing command of the pipeline review
      - key: bugTracker.kind
        in: .gvt-agent.json
        required: false
        reason: With the value github and no pipelineReview.fileIssue, an accepted finding is filed with gh issue create
    tools:
      - command: git
        required: false
        reason: The checks read the files that git tracks. Outside a git repository, the checks that need it report themselves as not run
      - command: gh
        required: false
        reason: Reads CI runs and the latest release of each CI action; files issues on GitHub. A check that needs it reports itself as not run when it is absent
      - command: npm
        required: false
        reason: Reads outdated dependencies and the latest MCP server versions. A check that needs it reports itself as not run or names the gap when it is absent
---

# Review Pipeline

Reviews the development pipeline and tools of the current repository, not its product. The checks are scripts under `scripts/`; this skill runs them, presents the report, and files an issue for each finding the user accepts. It changes no file of the repository.

The areas, the checks and the configuration are documented in `${CLAUDE_PLUGIN_ROOT}/skills/review-pipeline/checks.md`. Read it when the user asks what a check does or how to configure one.

## 1. Check the configuration

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/review-pipeline/scripts/review-pipeline.mjs" check-config
```

Exit 1 means the `pipelineReview` block of `.gvt-agent.json` is invalid. Show the problems and stop. Do not guess a fix.

## 2. Run the review

Save the review in the session scratchpad, not in the repository:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/review-pipeline/scripts/review-pipeline.mjs" run --json <scratchpad>/pipeline-review.json
```

`--only <area or check id>,…` runs a subset. The run takes up to a few minutes, because some checks call `gh`, `npm` and nodejs.org.

## 3. Present the report

Show the Markdown report as the script prints it. Do not drop the "Checks that could not run" section or the "Limits of the checks that ran" section: a check that did not run is not a pass. Do not add a finding that the script did not report.

## 4. File the accepted findings

Ask the user which findings to file, by id (`F1`, `F2`, …). File nothing without that answer. For each accepted finding:

1. Print the draft and show it to the user:
   `node "${CLAUDE_PLUGIN_ROOT}/skills/review-pipeline/scripts/review-pipeline.mjs" draft --report <scratchpad>/pipeline-review.json --finding <id>`
2. Apply the user's edits, if any, and follow the project's issue conventions (the triage doc found through the documentation index) for labels.
3. File it: `node "${CLAUDE_PLUGIN_ROOT}/skills/review-pipeline/scripts/review-pipeline.mjs" file --report <scratchpad>/pipeline-review.json --finding <id>`. When the user edited the draft, save the edited body in the scratchpad and add `--title <title> --body-file <file>`.

`file` uses `pipelineReview.fileIssue` when it is set, else `gh issue create` when `bugTracker.kind` is `github`. With neither, it prints where the draft is and exits 1: give the user the draft to file by hand.

## 5. Report

List the issues filed, the findings the user declined, and the checks that could not run.

## Writing style

**Write technical text in the gvt-dev writing style.** Use short, direct sentences. Give each component one name and use it every time. Keep what you observed apart from what you infer and from what you checked. Put one action in each procedural step. Keep every condition, warning and statement of uncertainty. Say what each check can establish. Do not invent a measurement or a diagnosis. Text that ships (a doc, a code comment, a test name, a commit, an issue or PR body) is written in its own voice: it carries no instruction to its writer and no plan task id such as "T3". The style is inspired by ASD-STE100 and is not compliance with it. The full rules are in `${CLAUDE_PLUGIN_ROOT}/docs/writing-style.md`.
