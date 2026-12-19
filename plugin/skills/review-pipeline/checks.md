# Pipeline review: areas, checks and configuration

The `review-pipeline` skill runs `scripts/review-pipeline.mjs`. This page lists what each check reads, what it can establish, and what it cannot. The script's tests are in `scripts/test/`.

A check has one of four results:

- **no finding**: the check ran and found nothing over its thresholds.
- **findings**: each finding has a severity (high, medium, low), its evidence (a file path and line, a count, or a command output) and a proposed action.
- **not run**: the check could not run, and the report says why. It is not a pass.
- **skipped**: the project's configuration skips it.

A check that ran can also state limits: things it did not measure. The report lists them under "Limits of the checks that ran".

## Safety

| Check | Reads | Reports |
|---|---|---|
| `secrets` | Every tracked text file. | A match of a well-known credential format (private key block, GitHub, AWS, Slack, npm, API secret keys) or a credential assigned a literal. The value is masked. Git history is not scanned. |
| `workflow-permissions` | `.github/workflows/*.yml`. | A workflow with no top-level `permissions:`, `write-all`, or a `pull_request_target` trigger. It lists the secrets each workflow uses. |
| `hooks` | `.claude/settings.json`, `.claude/settings.local.json`, `~/.claude/settings.json`, the repository's own `hooks/hooks.json`, and git hook configurations (lefthook, husky, pre-commit). | Every hook and what it runs. A hook that pipes a download into a shell, or runs `npx` with no pinned version. |
| `permissions` | The same three settings files. | `defaultMode: bypassPermissions`, and allow rules that allow every shell command, a destructive or network command with any arguments, a publishing command with any arguments, or every write. |

## Freshness

| Check | Reads | Reports |
|---|---|---|
| `dependencies` | Each tracked `package.json` outside test fixtures, through `npm outdated --json`. | A dependency more major versions behind its latest release than `maxMajorBehind` (default 0). Other ecosystems' manifests are named as not checked. |
| `runtime` | `.nvmrc`, `.node-version`, `.tool-versions`, `engines.node`, and `node-version` in the CI workflows; the latest Node LTS from nodejs.org. | Declared versions that disagree, and a declared major older than the latest LTS. |
| `ci-actions` | Each `uses:` in the CI workflows; the latest release of each action through `gh api`. | An action on a moving ref (`main`, `master`, `latest`, or none), and an action whose major version is older than its latest release. A commit-SHA pin is listed, not compared. |
| `mcp-pins` | `mcpServers` in `.mcp.json` and in the repository's `plugin.json` files; `~/.claude/plugins/installed_plugins.json` and the local marketplace catalogs. | An MCP server run with no pinned version or a pin older than the npm latest, and an installed plugin older than its catalog version. The catalogs are the local copies as of their last update. |

## Efficiency

| Check | Reads | Reports |
|---|---|---|
| `ci-runs` | The last `limit` (default 100) runs, through `gh run list`. | A failure rate over `maxFailureRate` (default 0.2) or a median duration over `maxMedianMinutes` (default 15). A duration includes the time in the queue. |
| `release-steps` | `pipelineReview.releaseDoc`, else the first conventional release doc found: `RELEASING.md` or `RELEASE.md` at the repository root, or a `RELEASING.md`, `releasing.md` or `release.md` in the docs folder. | More numbered sections and top-level numbered steps than `maxSteps` (default 25). It counts written steps, not time. |
| `context-cost` | The skill and agent descriptions of the repository's own plugin sources and of the installed plugins that apply to the repository; the root `CLAUDE.md`. | A description total over `maxDescriptionTokens` (default 4000), and a `CLAUDE.md` over `maxClaudeMdTokens` (default 4000). Tokens are estimated as one for each four characters. SessionStart hook output is not measured, because measuring it runs the hook. Per-release history comes from `pipelineReview.metricsCommand`; without it, the report says that no history is available. |

## Quality of the tooling

| Check | Reads | Reports |
|---|---|---|
| `script-tests` | Scripts under a `scripts/`, `hooks/`, `bin/` or `tools/` folder, and the test files. | Scripts that no test file names. It does not run the tests or measure coverage. |
| `inline-scripts` | Tracked Markdown files, except `CHANGELOG.md` and the wiki raw folder. | A shell, JavaScript, Python or PowerShell code block longer than `maxLines` (default 15): a script kept as prose that could be a kept, tested tool. It cannot tell a script that runs from an example. |
| `duplicates` | Tracked script files of `minLines` (default 20) lines or more, against the installed plugins whose source is not this repository and the folders in `pipelineReview.compareWith`. | A file identical, or with a line-set similarity of `minSimilarity` (default 0.8) or more, to a file of the other repository. |
| `conventions-audit` | The output of `audit-conventions` on the repository, when it has a `.gvt-agent.json`. | Its errors and warnings. The review calls the audit and does not restate its checks. |
| `refactor-audit` | The output of `pipelineReview.refactorAuditCommand`. | Its output when it exits non-zero. Without the command, the check does not run. |

## Configuration

The optional `pipelineReview` block of `.gvt-agent.json`:

```json
"pipelineReview": {
  "skip": ["freshness", "ci-runs"],
  "thresholds": { "context-cost": { "maxDescriptionTokens": 6000 } },
  "compareWith": ["../other-repository"],
  "releaseDoc": "RELEASING.md",
  "metricsCommand": "node scripts/metrics.mjs --markdown",
  "refactorAuditCommand": "node scripts/refactor-audit.mjs",
  "fileIssue": "gh issue create --label pipeline --title {title} --body-file {bodyFile}"
}
```

- `skip`: area ids (`safety`, `freshness`, `efficiency`, `quality`) or check ids.
- `thresholds`: per check id, the thresholds named in the tables above.
- `compareWith`: folders of other repositories for `duplicates`, relative to the repository root or absolute.
- `releaseDoc`, `metricsCommand`, `refactorAuditCommand`: as in the tables above. The two commands run through the shell in the repository root.
- `fileIssue`: the command that files one issue. It must contain `{title}` and `{bodyFile}`. The review puts the title in double quotes and removes any double quote, backtick, `$` or backslash from it. Without `fileIssue`, a `bugTracker` block of kind `github` files with `gh issue create`.

`review-pipeline.mjs check-config` validates the block, and `run` refuses an invalid block. An unknown key, area, check or threshold is an error. `audit-conventions` runs the same validator and reports each problem of the block as an error, so an invalid block fails the audit.

## Cadence

Run the review at a fixed point of the project's cycle, for example at each iteration close of a gvt-fleet project, or before each release. Compare the report with the previous one: a finding that comes back after its issue closed is a sign that the fix did not hold.
