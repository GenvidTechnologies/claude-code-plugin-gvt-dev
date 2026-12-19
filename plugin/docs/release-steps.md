# Release steps

The skills `release-plugin` and `release-npm-package` run one release procedure. This file holds the steps that they share. Each skill reads a step here at the point where the skill cites it, by its number.

> **The step numbers are a citation surface.** Both skills cite the steps as "shared step N", and this file cites them as "step N". Add a new step at the end. To insert or renumber a step, change every citation in the same commit. A test in the plugin's repository fails when a citation names no step. It cannot detect a citation that names an existing step that is no longer the step it meant. Each skill keeps the steps and the invariants that only it has: the marketplace `source.ref` for a plugin, and the registry checks for an npm package.

In this file:

- `<default>` is the default branch of `origin`.
- `<manifest>` is the file that carries the version: `<plugin_root>/.claude-plugin/plugin.json` for a plugin, `package.json` for an npm package.
- `<changelog>` is the `CHANGELOG.md` of the release: `<plugin_root>/CHANGELOG.md` for a plugin, the package's `CHANGELOG.md` for an npm package.

## 1. Fetch before you classify

**Never reason about release state from a local checkout you haven't synced.** The most common false alarm is a local branch that is behind `origin`. It looks like a broken release, but it is only stale. Start every run with:

```bash
git fetch origin --tags --prune
```

## 2. Get onto the default branch, or release from the worktree or a fresh clone

**In a git worktree, choose the case first.** A session isolated in a worktree cannot check out the default branch there when another worktree, usually the main checkout, already has it checked out. Do not switch or reset the worktree to get around this. Read the project's `CLAUDE.md`, and take the case that applies.

**Case A: the project releases through pull requests from the worktree's branch. Release from the worktree.** Case A applies only when the project's `CLAUDE.md` says all three of these things:

- The worktree's branch is an integration branch.
- The release changes reach the integration branch from a side branch, through a pull request.
- The final pull request of the integration branch merges the release commit into the default branch.

The project's process takes precedence over this skill. In case A:

1. Skip the checkout below. Classify the release state from `origin/<default>` after the fetch. The state `local-stale-ff` (step 4) does not apply, because the worktree's branch is not the default branch.
2. Make the release commit of Phase 3 on the branch that the project's process names, usually a side branch cut from the integration branch. Run any extra validation that the process names for that commit.
3. Push that branch, open its pull request, and wait for its merge, as the process says. To wait without polling, run `gh event listen --resource <pull-request-url> --event com.github.pull_request.state.changed.v1` in the background, then read the pull request's state with `gh pr view`. `--timeout` takes seconds, minutes or hours (`30m`, `24h`), not days: `7d` exits 1 at once. A subscription expires after 24 hours, so start the listener again when the pull request is still open.
4. Phase 5 step 1 is the merge of the final pull request into the default branch. Follow the process for who merges it.
5. After that merge, fetch again (`git fetch origin --tags`), so that the squash commit is local.
6. Read the squash commit of the final pull request: `gh pr view <final-pr> --json mergeCommit --jq .mergeCommit.oid`. For a pull request that has not merged, the command prints an empty line and exits 0. Do not tag until it prints a SHA.
7. Run the CI gate (step 7) on that SHA with the check-runs command. The pull-request bullet of step 7 does not apply in case A.
8. Tag that SHA, not `HEAD`: `git tag -a vX.Y.Z <sha> -m "Release vX.Y.Z"`, or `git tag vX.Y.Z <sha>` for a lightweight tag. In the worktree, `HEAD` is the tip of the integration branch.

**Case B: any other worktree. Release from a fresh clone.** Clone the repository over HTTPS into the session's scratch directory (`git clone https://github.com/<org>/<repo>.git <scratch>/<name>`), and run every phase of the skill in that clone. Its default branch is current, and nothing else uses it. Leave the worktree as it is; its branch is the merged feature branch.

**Outside case A, get onto an up-to-date default branch before you classify.** You were probably invoked from the just-merged feature branch. Releasing right after a pull request merges is the common case, so the working checkout is often the feature branch. A squash merge may already have deleted that branch on the remote (`git status` shows `[gone]`). In case B, run this in the fresh clone:

```bash
git checkout <default>
git merge --ff-only origin/<default>
```

Otherwise the skill prepares the release commit on the wrong ref.

## 3. Read the shared facts

Read the remote side, not only the local one:

- The default branch tip: `git rev-parse origin/<default>`.
- The local tip: `git rev-parse HEAD`.
- The working tree: `git status -sb`.
- Whether the newest tag's commit is on the default branch: `git merge-base --is-ancestor <tag> origin/<default>`.

Each skill adds its own facts: the `<manifest>` version at `origin/<default>`, how it finds the newest tag, and the state of its registry or catalog.

> **Windows note.** Under Git Bash (the Bash tool on Windows), a `git show <ref>:<path>` command can get mangled: the `:` becomes `;` and `/` becomes `\`. For example, `git show origin/main:plugin/.claude-plugin/plugin.json` fails with an "ambiguous argument" error. Prefix the command with `MSYS_NO_PATHCONV=1`, or read the file after you check out the branch. PowerShell is not affected.

## 4. The shared states

Each skill classifies the release into exactly one state from its Phase 1 table. These two states mean the same thing in both skills, and both skills use these names:

| State | How to recognize it | Action |
|---|---|---|
| **local-stale-ff** | The working tree is clean, and local is *behind* `origin/<default>` with no divergent commits: `git rev-list --count HEAD..origin/<default>` is more than 0, and `git rev-list --count origin/<default>..HEAD` is 0. | This is **not** a broken release. Offer `git merge --ff-only origin/<default>`, then run Phase 1 again. Never reconcile a fast-forward. |
| **version-already-landed** | The `<manifest>` version at `origin/<default>` is *ahead* of the newest `v*` tag, and that version is not released yet. Each skill's table gives its own test for this state. | This is **not** a broken release: the version bump of this cycle has already landed. Carry that version into Phase 2 as the version being released. Do not bump it again, and never "align" it down to the tag. |

## 5. Move the CHANGELOG section

In `<changelog>`, move the content of `## [Unreleased]` into a new dated section `## [X.Y.Z] - <today>` (Keep a Changelog format). Leave an empty `## [Unreleased]` above it. Use the session's current date. Each skill says what to do when there is no `<changelog>`.

## 6. Check the release commit's subject

After the release commit and before any push, check that this command prints exactly the subject that the skill chose:

```bash
git log -1 --format=%s
```

A stale or reused message file commits with no error. Once a mislabelled release commit is on an unprotected default branch, only a later commit can correct it; it can never be amended.

## 7. CI gate (graceful)

A red default branch is a stop sign; absence of CI is not.

- If `.github/workflows/` has no workflow files, report "no CI configured, skipping the CI gate" and continue.
- If a pull request carried the release commit (the protected-branch path), `gh pr checks <pr>` must be green or neutral before you tag.
- Otherwise, check the release commit directly:

  ```bash
  gh api repos/<org>/<repo>/commits/<sha>/check-runs \
    --jq '.check_runs[] | {name, status, conclusion}'
  ```

  Require every concluded run to be `success`, `neutral` or `skipped`. Treat "no checks reported" as a pass with a warning, not as a failure.

**Tag only after the release commit's checks are green.**

## 8. Record the release metrics (plugin releases only)

A plugin release records the metrics of its tag. The script `skills/release-plugin/scripts/plugin-metrics.mjs` of the gvt-dev plugin measures a Claude Code plugin: its skills, agents, hooks, CHANGELOG, coupling to the other plugins of the catalog, and backlog. An npm package release records no metrics, because a package has no skills, agents or hooks to measure, so `release-npm-package` skips this step.

Run it after the tag is pushed, because it measures the tag:

1. Clone each other plugin of the marketplace catalog shallowly at its pinned `source.ref`, into the session's scratch directory: `git clone --depth 1 --branch <ref> <url> <scratch>/<name>`. Each clone is a `--sibling` of the near-duplicate check.
2. Run the script from the repository root, with each clone as a sibling:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/release-plugin/scripts/plugin-metrics.mjs" vX.Y.Z \
     --sibling <scratch>/<name> --out-dir <scratch>/metrics
   ```

   It compares each headline number with the previous `vX.Y.Z` tag, so the record holds the difference from the previous release. It needs `gh` for the backlog. Read the "Not measured" section of its output, and report each line of it to the user.
3. Record the output as the GitHub release of the tag, with the Markdown as its notes and the JSON attached:

   ```bash
   gh release create vX.Y.Z --verify-tag --title vX.Y.Z \
     --notes-file <scratch>/metrics/vX.Y.Z.md <scratch>/metrics/vX.Y.Z.json
   ```

   The releases of the repository are the history of its metrics. `--verify-tag` stops when the tag is not on `origin`. The release changes nothing that a consumer installs, because the catalog pins the tag.

A failure in this step does not undo the release: report it, and run the step again once its cause is fixed. When the GitHub release of the tag already exists, replace its record with `gh release edit vX.Y.Z --notes-file <file>` and `gh release upload vX.Y.Z <json> --clobber`.
