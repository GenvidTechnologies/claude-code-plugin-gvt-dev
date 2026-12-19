---
type: practice-note
title: 'Release Metrics'
description: 'The six metrics of the plugin: five per release from the tag (weight, prose versus code, change mix, coupling, backlog) and one per retro (usage), how each is computed, and where its history is kept.'
tags: [maintainer, releasing, metrics]
status: stable
---
# Release Metrics

The plugin records a fixed set of metrics, so that a budget for a skill or an agent can be stated as an expectation and checked release after release (#1196). Metrics 1 to 5 describe the plugin at rest and come from a release tag. Metric 6 describes how the skills were used in one session and comes from the retro. No budget is set yet: budgets come after a few releases of baseline.

## Where the numbers come from

**Metrics 1 to 5: `plugin/skills/release-plugin/scripts/plugin-metrics.mjs`.** It measures a Claude Code plugin at a git tag, and compares each headline number with the previous `vX.Y.Z` tag:

```bash
node plugin/skills/release-plugin/scripts/plugin-metrics.mjs v6.5.0 --sibling <gvt-wiki checkout>
```

- It checks the tag out into a temporary folder through a temporary index, so the checkout is not touched. It finds the plugin root at the tag from `.claude-plugin/plugin.json`, so it also runs on tags from before the move to `plugin/` (v3.0.0).
- It prints Markdown, or JSON with `--json`. `--out-dir <dir>` writes `<tag>.md` and `<tag>.json`.
- The "Not measured" section lists each value it could not compute, for example the backlog without `gh`, or the near-duplicates without a `--sibling` checkout.
- The pure functions are in `scripts/lib/metrics.mjs` and the tests in `scripts/test/`.

**Metric 6: `run-retro`.** §1 of the skill reads the values from the session, and §4 puts them in a "Session usage" table of the retro report.

## Where the history is kept

- **Metrics 1 to 5:** the GitHub release of each tag. Shared step 8 of `plugin/docs/release-steps.md`, which `release-plugin` runs as Phase 5 step 5, creates it after the tag push: the Markdown output is the release notes, and the JSON is attached. List the history with `gh release list`, and read one record with `gh release view vX.Y.Z`. An npm package release records no metrics.
- **Metric 6:** the body of the pull request that lands a retro's approved proposals, which carries a copy of the "Session usage" table. A retro whose proposals are all declined leaves the table only in its session.

## The metrics

**1. Weight.** Words and estimated tokens of each SKILL.md, skill reference file, agent, `CONVENTIONS.md` and `docs/` file, the total per kind, and the ten largest components. Tokens are characters / 4, an estimate: no tokenizer is bundled. The always-loaded cost has two parts:

- The `description` fields of every skill and agent, summed. Claude Code loads them into every session.
- The output of each SessionStart hook in `hooks/hooks.json`, run in the temporary checkout. The hooks run on the platform of the machine that runs the script, so the gvt-dev hook, which adds context only on Windows, measures 0 on Linux and macOS. The output states the platform. A plugin path in the output is measured as `${CLAUDE_PLUGIN_ROOT}`, so the number does not depend on the machine.

**2. Prose versus code.** Words of prose (every shipped `.md` file except the CHANGELOG and test fixtures) against lines of scripts, hooks and tests, and the ratio of the two. The words added and removed since the previous tag come from `git diff --word-diff=porcelain -M` over the prose files of both tags, so a moved file counts as moved and not as removed and added.

**3. Change mix.** The entries of the version's CHANGELOG section, counted per `###` kind heading. An entry is a top-level bullet. An entry under no heading is counted as `Unclassified`, and the output then says that the mix is incomplete. An entry whose bold lead opens with `Guard:` is also counted as a guard. [Release-Cycle Rules](release-cycle-rules.md) says which heading an entry goes under and how a guard or a workaround is filed. The CHANGELOG has had no kind headings from 4.27.0 to 6.5.0, so those releases count as `Unclassified`.

**4. Coupling.** Three counts:

- Mentions of each other gvt plugin name (gvt-dev, gvt-wiki, gvt-fleet, gvt-construct3, less the plugin's own) in shipped text, except the CHANGELOG. A name is matched whole, so `gvt-wikis` and `.gvt-agent.json` do not count.
- Near-duplicates: pairs of a file of this plugin and a file of a sibling checkout (`--sibling`) with the same extension, at least 10 non-blank lines, and a line similarity of 0.8 or more (`--similarity`). The similarity is the Dice coefficient of the multisets of trimmed, non-blank lines. The output records the commit of each sibling. On v6.5.0 against gvt-wiki it reports the three files of the git-state guard: `hooks/git-state-guard.mjs`, `hooks/lib/git-state-guard.mjs` and `hooks/test/git-state-guard.test.mjs`.
- Pins that changed since the previous tag: the dependencies of the plugin's `package.json`, and the MCP server entries of `plugin.json` or `.mcp.json`.

**5. Backlog.** From the GitHub issues of the repository (`--github`, by default the `origin` remote), pull requests excluded. The release window runs from the previous tag's date (excluded) to this tag's date (included).

- Issues opened and closed in the window.
- The share of the opened issues that a retro filed. It is a text match on a line such as "Found in the retro of", "Filed from a /gvt-dev:run-retro" or "a retro filed", in either word order, so it is an estimate.
- The issues open at the start and at the end of the window, and the median age and the age distribution (0-7, 8-30, 31-90, 91-180 and 181+ days) of those open at the tag.
- The idle time of each issue open at the tag, its distribution, and the number of issues idle for more than 90 days (`--idle-days`). Idle time counts from the last activity. The definition of last activity belongs to GenvidTechnologies/claude-code-plugin-gvt-fleet#316, and the script copies it: the last comment, cross-reference or linked pull request counts. A label, project-field or body edit made during triage or grooming does not, and neither does a comment that triage posts (one whose first line opens with `Triage verification note`). So `updatedAt` is not used. The script reads the last 50 comments and events of each issue open at the tag, so for an old tag, an issue with more than 50 later ones can show more idle time than it had.

**6. Usage, per retro.** Which skills ran and how often, which agents a dispatch started, which `plan-task` phases ran and which were skipped (with the reason the session gave), the number of approvals the user typed and of pull request merges the session saw, the number of questions to the user, and the subagent tokens and wall-clock time summed from the agent completion notices that carry a usage block. A value that the session cannot give is written "not available", with the reason, and never estimated.
